// Works out what every layer of the plate holds: the models with their cuts and settings regions, the tools for
// their colors, their sections, the supports, and where a layer needs a solid surface.
import type { CrossSection, Manifold } from 'manifold-3d';
import { cloneSection, unionAll } from './crossSection';
import { trianglesOfManifold } from './direct';
import { getKernel } from './kernel';
import { EPS, planLayers } from './layerPlan';
import { normalizeHex, type PaintTriangles, type SupportPaintGroup } from './paint';
import { analyzeMesh, meshIssueText } from './repair-analysis';
import type { MeshReport } from './repair-types';
import { PaintSurface } from './slicePaint';
import { planSupports, type SupportModifiers } from './supports';
import type { HeightRange, ObjectSettings, PrintSettings } from './types';

/** Watertight reports, cached per solid so a new slice does not analyze the same mesh again. */
const meshReportCache = new WeakMap<Manifold, MeshReport>();

export interface SliceObject {
  id: string;
  name: string;
  /** Object geometry already transformed into plate coordinates (mm, Z up). */
  manifold: Manifold;
  /** Per-object settings; missing fields use the plate settings. */
  settings?: Partial<ObjectSettings>;
  /** Height range modifiers (heights above the bed in mm). */
  heightRanges?: HeightRange[];
  /** Object base color (#rrggbb). Missing means the default tool color. */
  color?: string;
  /** Painted faces in plate coordinates, each group with its own color. */
  paint?: PaintTriangles[];
  /** Support enforcer and blocker paint in plate coordinates. */
  supportPaint?: SupportPaintGroup[];
  /** Seam paint triangles in plate coordinates (9 floats per triangle). */
  seamPaint?: Float32Array;
  /** Fuzzy skin paint triangles in plate coordinates (9 floats per triangle). */
  fuzzyPaint?: Float32Array;
  /** Negative volume: subtract this object from the models instead of printing it. */
  negative?: boolean;
  /** Modifier part: apply this object's settings to the region of a model it overlaps. */
  modifier?: boolean;
  /** Printed model that owns this negative or modifier part. Missing applies it to every printed model. */
  hostId?: string;
}

export interface SliceStats {
  layers: number;
  filamentMm: number;
  filamentCm3: number;
  timeSec: number;
  extrudedMm: number;
  travelMm: number;
}

export interface SliceResult {
  gcode: string;
  stats: SliceStats;
}

/**
 * Map support paint to layer regions. A painted triangle forces (or blocks) support below the
 * layer that holds its highest point: the projected XY area needs support on the layers under it.
 */
function buildSupportModifiers(objs: SliceObject[], tops: number[], totalLayers: number): SupportModifiers | null {
  if (totalLayers <= 0) return null;
  const enforcePolys: [number, number][][][] = Array.from({ length: totalLayers }, () => []);
  const blockPolys: [number, number][][][] = Array.from({ length: totalLayers }, () => []);
  let any = false;
  const layerOf = (z: number): number => {
    let lo = 0;
    let hi = totalLayers - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tops[mid] >= z - 1e-6) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  };
  for (const o of objs) {
    for (const g of o.supportPaint ?? []) {
      if (g.mode !== 'enforce' && g.mode !== 'block') continue;
      const p = g.positions;
      for (let i = 0; i + 8 < p.length; i += 9) {
        const ax = p[i];
        const ay = p[i + 1];
        const az = p[i + 2];
        const bx = p[i + 3];
        const by = p[i + 4];
        const bz = p[i + 5];
        const cx = p[i + 6];
        const cy = p[i + 7];
        const cz = p[i + 8];
        // A vertical face projects to a line and cannot hold support from below.
        const area2 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        if (!Number.isFinite(area2) || Math.abs(area2) < 1e-6) continue;
        // A face that spans several layers counts on every layer it covers, so sloped faces
        // get support wherever there is air beside or under them.
        const poly: [number, number][] =
          area2 > 0
            ? [
                [ax, ay],
                [bx, by],
                [cx, cy],
              ]
            : [
                [ax, ay],
                [cx, cy],
                [bx, by],
              ];
        const lo = layerOf(Math.min(az, bz, cz));
        const hi = layerOf(Math.max(az, bz, cz));
        for (let li = lo; li <= hi; li++) {
          if (g.mode === 'enforce') enforcePolys[li].push(poly);
          else blockPolys[li].push(poly);
        }
        any = true;
      }
    }
  }
  if (!any) return null;
  const { CrossSection } = getKernel();
  const toSections = (polys: [number, number][][][]): (CrossSection | null)[] =>
    polys.map((list) => {
      if (list.length === 0) return null;
      try {
        // All contours are turned counter-clockwise, so overlapping faces fill as a union.
        const cs = new CrossSection(list, 'Positive');
        if (cs.isEmpty() || cs.area() <= 1e-4) {
          cs.delete();
          return null;
        }
        return cs;
      } catch {
        return null;
      }
    });
  return { enforce: toSections(enforcePolys), block: toSections(blockPolys) };
}

type Section = CrossSection | null;

/** Apply negative volumes (cut away) and modifier parts (settings regions) to the models. */
function splitVolumes(objects: SliceObject[]) {
  const all = objects.filter((o) => o.manifold && !o.manifold.isEmpty());
  const negatives = all.filter((o) => o.negative);
  const modifiers = all.filter((o) => o.modifier);
  const baseObjs = all.filter((o) => !o.negative && !o.modifier);
  const objs: SliceObject[] = [];
  // Model each part belongs to: a modifier cuts one model into parts that touch inside it.
  const modelOf: number[] = [];
  for (const [bi, base] of baseObjs.entries()) {
    let shape = base.manifold;
    let owned = false;
    for (const neg of negatives) {
      if (shape.isEmpty()) break;
      if (neg.hostId && neg.hostId !== base.id) continue;
      const cut = shape.subtract(neg.manifold);
      if (owned) shape.delete();
      shape = cut;
      owned = true;
    }
    if (shape.isEmpty()) continue;
    const regions: SliceObject[] = [];
    for (const mod of modifiers) {
      if (shape.isEmpty()) break;
      if (mod.hostId && mod.hostId !== base.id) continue;
      const inter = shape.intersect(mod.manifold);
      if (inter.isEmpty()) {
        inter.delete();
        continue;
      }
      regions.push({
        ...base,
        manifold: inter,
        settings: { ...(base.settings ?? {}), ...(mod.settings ?? {}) },
        ...(mod.heightRanges?.length ? { heightRanges: mod.heightRanges } : {}),
        color: base.color,
      });
      const rest = shape.subtract(inter);
      if (owned) shape.delete();
      shape = rest;
      owned = true;
    }
    if (!shape.isEmpty()) objs.push(owned ? { ...base, manifold: shape } : base);
    for (const r of regions) objs.push(r);
    while (modelOf.length < objs.length) modelOf.push(bi);
  }
  return { objs, modelOf };
}

/** Watertight check for every mesh. The report is cached per solid and shared across slices. */
function checkMeshes(objs: SliceObject[]): void {
  const meshErrors: string[] = [];
  for (const o of objs) {
    let report = meshReportCache.get(o.manifold);
    if (!report) {
      report = analyzeMesh(trianglesOfManifold(o.manifold));
      meshReportCache.set(o.manifold, report);
    }
    meshErrors.push(...meshIssueText(o.name, report));
  }
  if (meshErrors.length) throw new Error(meshErrors.join(' '));
}

/**
 * Each color on the plate gets one tool number, in plate order: the object base color first,
 * then its paint colors. Tool 0 is the first color, so a plate with no paint uses no tool changes.
 */
function planTools(objs: SliceObject[]) {
  const toolColors: string[] = [];
  const toolByHex = new Map<string, number>();
  const toolFor = (color: string | null): number => {
    const hex = normalizeHex(color);
    if (!hex) return 0;
    const have = toolByHex.get(hex);
    if (have !== undefined) return have;
    const tool = toolColors.length;
    toolByHex.set(hex, tool);
    toolColors.push(hex);
    return tool;
  };
  const surfaces = objs.map((o) => {
    const base = normalizeHex(o.color);
    if (base) toolFor(base);
    for (const g of o.paint ?? []) {
      const c = normalizeHex(g.color);
      if (c) toolFor(c);
    }
    return new PaintSurface(o.paint);
  });
  const seamSurfaces = objs.map((o) => new PaintSurface(o.seamPaint?.length ? [{ color: '#000000', positions: o.seamPaint }] : undefined));
  const fuzzySurfaces = objs.map(
    (o) => new PaintSurface(o.fuzzyPaint?.length ? [{ color: '#000000', positions: o.fuzzyPaint }] : undefined),
  );
  const toolCount = Math.max(1, toolColors.length);
  return { toolColors, toolFor, toolCount, surfaces, seamSurfaces, fuzzySurfaces };
}

interface Layers {
  tops: number[];
  heights: number[];
  totalLayers: number;
  raftZ: number;
}

/** Slice every object at every layer. Each object has its own layer range: it ends at its own top, not the plate's. */
function cutSections(objs: SliceObject[], bboxes: ReturnType<Manifold['boundingBox']>[], { tops, heights, totalLayers, raftZ }: Layers) {
  const objLast = bboxes.map((b) => {
    let last = -1;
    for (let li = 0; li < totalLayers; li++) {
      const bottom = (li === 0 ? 0 : tops[li - 1]) - raftZ;
      if (bottom >= b.max[2] - EPS) break;
      last = li;
    }
    return last;
  });
  const slices: (CrossSection | null)[][] = objs.map(() => new Array<CrossSection | null>(totalLayers).fill(null));
  const firstPrinted: number[] = new Array<number>(objs.length).fill(-1);
  const lastPrinted: number[] = new Array<number>(objs.length).fill(-1);
  const modelCs: (CrossSection | null)[] = new Array<CrossSection | null>(totalLayers).fill(null);
  const modelCsOwned: boolean[] = new Array<boolean>(totalLayers).fill(false);
  for (let li = 0; li < totalLayers; li++) {
    const zTop = tops[li];
    const h = heights[li];
    let merged: CrossSection | null = null;
    let mergedOwned = false;
    for (let oi = 0; oi < objs.length; oi++) {
      if (li > objLast[oi]) continue;
      // Do not slice exactly on the object's top face: that section is empty.
      const zRel = zTop - h / 2 - raftZ;
      if (zRel < -1e-6) continue;
      const sliceZ = Math.min(zRel, bboxes[oi].max[2] - 0.01);
      const cs = objs[oi].manifold.slice(sliceZ);
      if (cs.isEmpty()) {
        cs.delete();
        continue;
      }
      slices[oi][li] = cs;
      if (firstPrinted[oi] < 0) firstPrinted[oi] = li;
      lastPrinted[oi] = li;
      if (!merged) {
        merged = cs;
      } else {
        const sum: CrossSection = merged.add(cs);
        if (mergedOwned) merged.delete();
        merged = sum;
        mergedOwned = true;
      }
    }
    modelCs[li] = merged;
    modelCsOwned[li] = mergedOwned;
  }
  return { slices, firstPrinted, lastPrinted, modelCs, modelCsOwned };
}

/**
 * Raft footprint: union of the first model layer, expanded by raftExpansion.
 * It acts as the base below the first model layer so supports can stand on it.
 */
function layRaft(
  s: PrintSettings,
  raftLayers: number,
  totalLayers: number,
  { slices, modelCs, modelCsOwned }: ReturnType<typeof cutSections>,
): Section {
  if (!s.raft || totalLayers <= raftLayers) return null;
  let raftFoot: Section = null;
  const base = unionAll(slices.map((arr) => arr[raftLayers] ?? null));
  if (base) {
    if (s.raftExpansion > 0) {
      raftFoot = base.offset(s.raftExpansion, 'Round');
      base.delete();
    } else {
      raftFoot = base;
    }
  }
  const baseLayer = raftLayers - 1;
  if (raftFoot && baseLayer >= 0 && baseLayer < totalLayers) {
    if (modelCsOwned[baseLayer] && modelCs[baseLayer]) (modelCs[baseLayer] as CrossSection).delete();
    modelCs[baseLayer] = cloneSection(raftFoot);
    modelCsOwned[baseLayer] = true;
  }
  return raftFoot;
}

/** Plan supports, top-down from overhang regions to the bed. Blocker solids keep them out. */
function placeSupports(
  s: PrintSettings,
  objs: SliceObject[],
  blockers: Manifold[],
  raftLayers: number,
  modelCs: Section[],
  { tops, heights, totalLayers }: Layers,
) {
  const varyingLayers = heights.some((h, li) => li > 0 && Math.abs(h - Math.max(0.02, s.layerHeight)) > 1e-6);
  const supportMods = s.support ? buildSupportModifiers(objs, tops, totalLayers) : null;
  const { supportRegions, interfaceFlags } = planSupports(modelCs, totalLayers, s, heights, varyingLayers, supportMods ?? undefined);
  if (supportMods) {
    for (const list of [supportMods.enforce, supportMods.block]) {
      for (const cs of list) if (cs) cs.delete();
    }
  }
  if (s.raft) {
    for (let li = 0; li < Math.min(raftLayers, totalLayers); li++) {
      if (supportRegions[li]) {
        supportRegions[li]!.delete();
        supportRegions[li] = null;
      }
    }
  }

  // Support blockers: remove support where a blocker solid sits.
  for (const blocker of blockers) {
    if (!blocker || blocker.isEmpty()) continue;
    const bb = blocker.boundingBox();
    for (let li = 0; li < totalLayers; li++) {
      const region = supportRegions[li];
      if (!region) continue;
      const h = heights[li];
      const sliceZ = Math.min(tops[li] - h / 2, bb.max[2] - 0.01);
      if (sliceZ <= bb.min[2]) continue;
      const bcs = blocker.slice(sliceZ);
      if (bcs.isEmpty()) {
        bcs.delete();
        continue;
      }
      const kept = region.subtract(bcs);
      bcs.delete();
      region.delete();
      if (kept.isEmpty() || kept.area() <= 1e-3) {
        kept.delete();
        supportRegions[li] = null;
      } else {
        supportRegions[li] = kept;
      }
    }
  }
  return { supportRegions, interfaceFlags };
}

/** Where each object needs solid layers: its top and bottom shells, and surfaces that open up in between. */
function planSkins(
  s: PrintSettings,
  objs: SliceObject[],
  modelOf: number[],
  { heights, totalLayers }: Layers,
  { slices, firstPrinted, lastPrinted }: ReturnType<typeof cutSections>,
) {
  const nominalFirst = Math.max(0.02, s.firstLayerHeight);
  const nominalLayer = Math.max(0.02, s.layerHeight);
  // Solid top and bottom shells of each object, from its own first and last printed layer.
  // Shells keep their thickness in mm (layer count at the plate layer height), so a region
  // with thin adaptive layers gets more solid layers. Bit 1 = bottom, bit 2 = top.
  const shells = objs.map((o) => {
    const nBottom = Math.max(0, Math.round(o.settings?.bottomLayers ?? s.bottomLayers));
    const nTop = Math.max(0, Math.round(o.settings?.topLayers ?? s.topLayers));
    return {
      /** Bottom shell thickness of a surface that starts on the first printed layer, or higher up. */
      bed: nBottom > 0 ? nominalFirst + (nBottom - 1) * nominalLayer : 0,
      bottom: nBottom * nominalLayer,
      top: nTop * nominalLayer,
    };
  });
  const solidBands: number[][] = objs.map((_, oi) => {
    const mask = new Array<number>(totalLayers).fill(0);
    const first = firstPrinted[oi];
    const last = lastPrinted[oi];
    if (first < 0 || last < 0) return mask;
    const { bed: bottomTarget, top: topTarget } = shells[oi];
    let cum = 0;
    for (let li = first; li <= last; li++) {
      cum += heights[li];
      if (cum > bottomTarget + 1e-6) break;
      mask[li] |= 1;
    }
    cum = 0;
    for (let li = last; li >= first; li--) {
      cum += heights[li];
      if (cum > topTarget + 1e-6) break;
      mask[li] |= 2;
    }
    return mask;
  });
  // Section of the whole model a part belongs to, so faces between a model and its modifier
  // parts do not count as open surfaces.
  const partsOf = objs.map((_, oi) => objs.map((__, i) => i).filter((i) => modelOf[i] === modelOf[oi]));
  const joined = new Map<string, CrossSection | null>();
  const modelSection = (oi: number, li: number): CrossSection | null => {
    if (li < 0 || li >= totalLayers) return null;
    if (partsOf[oi].length === 1) return slices[oi][li];
    const key = `${modelOf[oi]}:${li}`;
    let cs = joined.get(key);
    if (cs === undefined) {
      cs = unionAll(partsOf[oi].map((i) => slices[i][li]));
      joined.set(key, cs);
    }
    return cs;
  };
  /**
   * Part of a layer that the given layers above or below leave open, as a new section.
   * 'all' when one of them has no model at all, null when nothing is open.
   */
  const openPart = (cs: CrossSection, neighbors: (CrossSection | null)[]): CrossSection | 'all' | null => {
    if (neighbors.length === 0) return null;
    if (neighbors.some((n) => !n)) return 'all';
    const covered = getKernel().CrossSection.intersection(neighbors as CrossSection[]);
    const open = cs.subtract(covered);
    covered.delete();
    // Drop rounding slivers between equal outlines.
    const clean = open.offset(-0.01, 'Miter', 2);
    open.delete();
    if (clean.isEmpty()) {
      clean.delete();
      return null;
    }
    return clean;
  };
  /** Top and bottom skin of one part on one layer: where a layer within the shell thickness is missing. */
  const skinAt = (oi: number, li: number, cs: CrossSection) => {
    const shell = shells[oi];
    const above: (CrossSection | null)[] = [];
    let cum = heights[li];
    for (let k = li + 1; cum <= shell.top + 1e-6; k++) {
      const n = modelSection(oi, k);
      above.push(n);
      if (!n) break;
      cum += heights[k];
    }
    const below: (CrossSection | null)[] = [];
    cum = heights[li];
    for (let j = li; cum <= Math.max(shell.bed, shell.bottom) + 1e-6; j--) {
      const n = modelSection(oi, j - 1);
      if (cum <= (n ? shell.bottom : shell.bed) + 1e-6) below.push(n);
      if (!n) break;
      cum += heights[j - 1];
    }
    return { top: openPart(cs, above), bottom: openPart(cs, below) };
  };
  // Sequential object printing: print all layers of one object before the next.
  const free = () => {
    for (const cs of joined.values()) cs?.delete();
  };
  return { shells, solidBands, skinAt, free };
}

export type SliceModel = ReturnType<typeof prepareModel>;

/** Everything the toolpaths need to know about the plate. Call free() when the G-code is ready. */
export function prepareModel(objects: SliceObject[], s: PrintSettings, blockers: Manifold[]) {
  const { objs, modelOf } = splitVolumes(objects);
  if (objs.length === 0) throw new Error('Nothing to slice: the plate is empty.');
  checkMeshes(objs);
  const tools = planTools(objs);

  // Raft: dense layers under the whole plate. The model then starts at raftZ;
  // all model slices and modifiers stay in bed-relative coordinates.
  const raftOn = s.raft;
  const raftLayers = raftOn ? Math.max(2, Math.round(s.raftLayers)) : 0;
  const raftFirst = Math.max(0.02, s.firstLayerHeight);
  const raftStep = Math.max(0.02, s.layerHeight);
  const raftZ = raftOn ? raftFirst + (raftLayers - 1) * raftStep : 0;

  const bboxes = objs.map((o) => o.manifold.boundingBox());
  const maxZ = Math.max(...bboxes.map((b) => b.max[2]));
  // Raft needs fixed layer heights so raftZ matches the layer grid.
  const plan = planLayers(maxZ + raftZ, raftOn ? { ...s, adaptiveLayers: false, variableLayerHeight: false } : s, raftOn ? [] : objs);
  const tops = plan.tops;
  const heights = plan.heights;
  const totalLayers = tops.length;
  const layers = { tops, heights, totalLayers, raftZ };

  const sections = cutSections(objs, bboxes, layers);
  const raftFoot = layRaft(s, raftLayers, totalLayers, sections);
  const supports = placeSupports(s, objs, blockers, raftLayers, sections.modelCs, layers);
  const skins = planSkins(s, objs, modelOf, layers, sections);

  /** Free the WASM cross-sections. */
  const free = () => {
    const toFree = new Set<Section>([raftFoot, ...sections.slices.flat(), ...supports.supportRegions]);
    sections.modelCs.forEach((cs, li) => {
      if (sections.modelCsOwned[li]) toFree.add(cs);
    });
    for (const cs of toFree) cs?.delete();
    skins.free();
  };
  return { objs, bboxes, ...tools, ...layers, raftOn, raftLayers, raftFoot, ...sections, ...supports, ...skins, free };
}
