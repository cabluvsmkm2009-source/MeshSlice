// The built-in slicer: turns the solids on a plate into toolpaths and G-code.
import type { CrossSection, Manifold } from 'manifold-3d';
import { cloneSection, crossSectionPolygons, unionAll } from './crossSection';
import { heightRangeAt } from './layerPlan';
import { normalizeHex } from './paint';
import { prepareModel, type SliceModel, type SliceObject, type SliceResult } from './sliceModel';
import { segmentColor } from './slicePaint';
import { PlateWriter, planSteps } from './sliceWrite';
import { emptyBuckets, pointInPolygons, type PathBuckets, type LayerPaint } from './toolpaths-core';
import { addModelLayerPaths } from './toolpaths-model';
import { addBrimPaths, addRaftPaths, addSkirtPaths, addSupportPaths } from './toolpaths-support';
import type { PrintSettings } from './types';

export { crossSectionPolygons } from './crossSection';
export * from './layerPlan';
export type { SliceObject, SliceResult, SliceStats } from './sliceModel';
export { findPrimeTower, PRIME_TOWER_SIZE, type PrimeTowerPlace } from './sliceWrite';

/** Skirt or brim around the first layer, of the whole plate or of one object. */
function addAdhesion(buckets: PathBuckets, m: SliceModel, s: PrintSettings, lw: number, li: number, only: number | null): void {
  const { slices, supportRegions } = m;
  const alignedSeam = s.seamPosition === 'aligned';
  if (s.adhesion === 'skirt' && s.skirtLoops > 0) {
    const base =
      only !== null ? (slices[only][li] ? cloneSection(slices[only][li] as CrossSection) : null) : unionAll(slices.map((arr) => arr[0]));
    if (base) {
      addSkirtPaths(buckets, base, s, lw, alignedSeam);
      base.delete();
    }
  }

  // ---- Adhesion: brim (first layer only), around the print footprint. ----
  if (s.adhesion === 'brim' && s.brimWidth > 0) {
    // Merge all parts and bed supports into one footprint. Nearby or
    // overlapping parts then share one set of loops: no brim inside a part
    // and no doubled loops where two brims meet.
    const footprint =
      only !== null
        ? slices[only][li]
          ? cloneSection(slices[only][li] as CrossSection)
          : null
        : unionAll([...slices.map((arr) => arr[0]), supportRegions[0] ?? null]);
    if (footprint) {
      addBrimPaths(buckets, footprint, s, lw, alignedSeam);
      footprint.delete();
    }
  }
}

type Skins = ReturnType<SliceModel['skinAt']>;

/**
 * Paint colors: side walls take the color of the painted side face at this layer; solid
 * layers take the color of the painted top or bottom face above or below them.
 */
function layerPaint(
  m: SliceModel,
  s: PrintSettings,
  lw: number,
  li: number,
  oi: number,
  sliceZ: number,
  open: Skins,
): LayerPaint | undefined {
  const { objs, surfaces, shells, solidBands, firstPrinted, lastPrinted, toolCount, toolFor } = m;
  const surface = surfaces[oi];
  if (surface.isEmpty && toolCount <= 1) return undefined;
  const topBand = (solidBands[oi][li] & 2) !== 0;
  const bottomBand = (solidBands[oi][li] & 1) !== 0;
  const nominalLayer = Math.max(0.02, s.layerHeight);
  const baseColor = normalizeHex(objs[oi].color);
  const segs = surface.sideSegments(sliceZ);
  const topPolys = open.top && open.top !== 'all' && !surface.isEmpty ? crossSectionPolygons(open.top) : null;
  const bottomPolys = open.bottom && open.bottom !== 'all' && !surface.isEmpty ? crossSectionPolygons(open.bottom) : null;
  const upTo = sliceZ + shells[oi].top + nominalLayer;
  const downTo = sliceZ - shells[oi].bottom - nominalLayer;
  // A thin object can sit in both bands: its lowest layer takes the bottom color.
  const face: 'top' | 'bottom' | null =
    topBand && bottomBand
      ? li === firstPrinted[oi] && li !== lastPrinted[oi]
        ? 'bottom'
        : 'top'
      : topBand
        ? 'top'
        : bottomBand
          ? 'bottom'
          : null;
  return {
    tool: (color) => toolFor(color ?? baseColor),
    side: (x1, y1, x2, y2) => segmentColor(segs, x1, y1, x2, y2, lw * 1.5),
    solid: (x, y) => {
      if (!face) {
        // Ledges and overhang undersides take the color of the face they belong to.
        if (open.top === 'all' || (topPolys && pointInPolygons(topPolys, x, y))) {
          return surface.topColor(x, y, sliceZ, upTo);
        }
        if (open.bottom === 'all' || (bottomPolys && pointInPolygons(bottomPolys, x, y))) {
          return surface.bottomColor(x, y, sliceZ, downTo);
        }
        return null;
      }
      if (face === 'top') {
        // A part in both bands (one or two layers) falls back to the other face when this one is plain.
        return surface.topColor(x, y, sliceZ) ?? (bottomBand ? surface.bottomColor(x, y, sliceZ) : null);
      }
      return surface.bottomColor(x, y, sliceZ) ?? (topBand ? surface.topColor(x, y, sliceZ) : null);
    },
  };
}

/** Walls, gap fill and infill of one object on one layer. */
function addObject(buckets: PathBuckets, m: SliceModel, s: PrintSettings, lw: number, li: number, oi: number): void {
  const { objs, slices, bboxes, solidBands, skinAt, seamSurfaces, fuzzySurfaces, lastPrinted, raftZ } = m;
  const cs = slices[oi][li];
  if (!cs) return;
  const wallSpeed = li === 0 ? Math.min(s.firstLayerSpeed, s.wallSpeed) : s.wallSpeed;
  const solidSpeed = li === 0 ? Math.min(s.firstLayerSpeed, s.solidSpeed) : s.solidSpeed;
  const infillSpeed = li === 0 ? Math.min(s.firstLayerSpeed, s.infillSpeed) : s.infillSpeed;
  // Per-object settings; fields without an override use the plate settings.
  const ov = objs[oi].settings ?? {};
  // Model-relative Z (raft layers are below the model).
  const modelZ = m.tops[li] - m.heights[li] / 2 - raftZ;
  // A height range modifier beats the object settings; they beat the plate settings.
  const hr = heightRangeAt(objs[oi].heightRanges, modelZ);
  const oPerimeters = Math.max(0, Math.round(hr?.perimeters ?? ov.perimeters ?? s.perimeters));
  const oDensity = Math.min(1, Math.max(0, (hr?.infillDensity ?? ov.infillDensity ?? s.infillDensity) / 100));
  const oPattern = hr?.infillPattern ?? ov.infillPattern ?? s.infillPattern;
  const band = solidBands[oi][li];
  const topBand = (band & 2) !== 0;
  const open = band !== 0 ? { top: null, bottom: null } : skinAt(oi, li, cs);
  const isSolid = band !== 0 || open.top === 'all' || open.bottom === 'all';
  const topSkin = open.top === 'all' ? null : open.top;
  const bottomSkin = open.bottom === 'all' ? null : open.bottom;
  let skin: CrossSection | null = null;
  if (!isSolid && (topSkin || bottomSkin)) {
    // Reach one line under the walls and infill next to the surface, so the skin is anchored.
    const both = unionAll([topSkin, bottomSkin]) as CrossSection;
    skin = both.offset(lw, 'Miter', 2);
    both.delete();
  }
  // Bridges: the part of this layer that has no model below it (not on the first layer).
  let overAir: [number, number][][] | undefined;
  if (li > 0 && slices[oi][li - 1]) {
    const region: CrossSection = cs.subtract(slices[oi][li - 1] as CrossSection);
    if (!region.isEmpty() && region.area() > lw * lw) overAir = crossSectionPolygons(region);
    region.delete();
  }
  const sliceZ = Math.min(modelZ, bboxes[oi].max[2] - 0.01);
  const paint = layerPaint(m, s, lw, li, oi, sliceZ, open);
  const seamSegs = seamSurfaces[oi].isEmpty ? [] : seamSurfaces[oi].sideSegments(sliceZ);
  const seamAnchors: [number, number][] = seamSegs.map((seg) => [(seg.ax + seg.bx) / 2, (seg.ay + seg.by) / 2]);
  const fuzzySegs = fuzzySurfaces[oi].isEmpty ? [] : fuzzySurfaces[oi].sideSegments(sliceZ);
  const globalFuzzy = s.fuzzySkin && s.fuzzySkinThickness > 0;
  const paintedFuzzy = fuzzySegs.length > 0;
  addModelLayerPaths(buckets, cs, {
    lineIndex: li,
    isSolid,
    skin: skin ?? undefined,
    lw,
    perimeters: oPerimeters,
    wallGenerator: s.wallGenerator,
    preciseWalls: s.preciseWalls,
    outerWidth: s.preciseWalls ? Math.max(0.5 * lw, Math.min(1.5 * lw, s.nozzle)) : undefined,
    polyhole: s.polyholeCorrection ? { compensation: Math.max(0, s.polyholeCompensation) } : undefined,
    scarf: s.scarfSeam && s.scarfLength > 0 ? { length: s.scarfLength } : undefined,
    gapFill: s.gapFill,
    density: oDensity,
    infillPattern: oPattern,
    wallSpeed,
    outerWallSpeed: overAir ? Math.min(wallSpeed, s.overhangSpeed) : wallSpeed,
    solidSpeed,
    gapFillSpeed: li === 0 ? Math.min(s.firstLayerSpeed, s.gapFillSpeed) : s.gapFillSpeed,
    infillSpeed,
    alignedSeam: s.seamPosition === 'aligned',
    paint,
    overAir,
    bridgeSpeed: s.bridgeSpeed,
    // Ironing runs only on the topmost layer of the part, not on every top-shell layer.
    topSurface: topBand && li === lastPrinted[oi],
    monotonicTop: s.monotonicTop,
    ironing: s.ironing ? { flow: Math.max(0, s.ironingFlow) / 100, speed: s.ironingSpeed, spacing: s.ironingSpacing } : undefined,
    seamAnchors: seamAnchors.length ? seamAnchors : undefined,
    fuzzy:
      globalFuzzy || paintedFuzzy
        ? {
            thickness: Math.max(0.01, s.fuzzySkinThickness),
            pointDist: Math.max(0.2, s.fuzzySkinPointDist),
            seed: li * 131 + oi * 17,
            ...(globalFuzzy
              ? {}
              : {
                  painted: (x1: number, y1: number, x2: number, y2: number) => segmentColor(fuzzySegs, x1, y1, x2, y2, lw * 1.5) !== null,
                }),
          }
        : undefined,
  });
  for (const part of [skin, topSkin, bottomSkin]) part?.delete();
}

/** All toolpaths of one layer: of every object, or only of one. */
function layerPaths(m: SliceModel, s: PrintSettings, lw: number, li: number, only: number | null): PathBuckets {
  const { raftOn, raftLayers, raftFoot, firstPrinted, supportRegions, interfaceFlags } = m;
  const buckets = emptyBuckets();
  // Raft layers: a dense pad under the model.
  if (raftOn && li < raftLayers) {
    if (raftFoot) addRaftPaths(buckets, raftFoot, li, raftLayers, s, lw, s.seamPosition === 'aligned');
    return buckets;
  }
  if (li === (only === null ? 0 : firstPrinted[only])) addAdhesion(buckets, m, s, lw, li, only);
  // Supports touch the build plate and have dense top interface layers.
  const region = s.support ? supportRegions[li] : null;
  if (region && !region.isEmpty()) {
    const speed = li === 0 ? Math.min(s.firstLayerSpeed, s.supportSpeed) : s.supportSpeed;
    addSupportPaths(buckets, region, interfaceFlags[li], s, lw, speed, li);
  }
  for (let oi = 0; oi < m.objs.length; oi++) if (only === null || oi === only) addObject(buckets, m, s, lw, li, oi);
  return buckets;
}

/** Reports how far a slice has got: fraction 0 to 1, and what it does now. */
export type SliceProgress = (fraction: number, label: string) => void;

/**
 * Slice solid objects into toolpaths and G-code.
 * All objects are in plate coordinates (origin at front-left plate corner, Z up).
 */
export function slice(objects: SliceObject[], settings: PrintSettings, blockers: Manifold[] = [], onProgress?: SliceProgress): SliceResult {
  const s = settings;
  const lw = Math.max(0.08, s.lineWidth);
  const filamentArea = Math.PI * (Math.max(0.5, s.filamentDiameter) / 2) ** 2;
  onProgress?.(0, 'Preparing the plate…');
  const model = prepareModel(objects, s, blockers);
  const { steps, seq, fallback } = planSteps(model, s);

  const out = new PlateWriter(model, s, lw, filamentArea);
  out.start(seq, fallback, steps.length);
  steps.forEach((step, i) => {
    const newObject = seq && i > 0 && steps[i - 1].oi !== step.oi;
    out.layer(layerPaths(model, s, lw, step.li, step.oi), step, i, seq, newObject);
    onProgress?.((i + 1) / steps.length, `Slicing layer ${step.li + 1} of ${model.totalLayers}`);
  });
  onProgress?.(1, 'Writing the G-code…');
  out.end();
  model.free();

  const { w } = out;
  return {
    gcode: w.toString(),
    stats: {
      layers: model.totalLayers,
      filamentMm: w.filamentMm,
      filamentCm3: (w.filamentMm * filamentArea) / 1000,
      timeSec: w.timeSec,
      extrudedMm: w.extrudedMm,
      travelMm: w.travelMm,
    },
  };
}
