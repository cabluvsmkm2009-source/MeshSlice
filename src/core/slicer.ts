import type { CrossSection, Manifold } from 'manifold-3d';
import { trianglesOfManifold } from './direct';
import { analyzeMesh, meshIssueText, type MeshReport } from './repair';
import { cloneSection, crossSectionPolygons, unionAll } from './crossSection';
import { planSupports, type SupportModifiers } from './supports';
import { getKernel } from './kernel';
import {
  addBrimPaths,
  addModelLayerPaths,
  addRaftPaths,
  addSkirtPaths,
  addSupportPaths,
  emptyBuckets,
  orderPaths,
  pointInPolygons,
  type LayerPaint,
  type ToolPath,
} from './toolpaths';
import { normalizeHex, type PaintTriangles, type SupportPaintGroup } from './paint';
import { PaintSurface, segmentColor } from './slicePaint';
import type { Pt } from './infill';
import { GcodeWriter, endGcodeLines, f3, f5, printAcceleration, startGcodeLines, toolTemplateValues } from './gcode';
import type { Feature, HeightRange, ObjectSettings, PrintSettings } from './types';

export { crossSectionPolygons } from './crossSection';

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

const EPS = 1e-4;

/** Height of the first layer: the First layer height setting, but never above the model top. */
export function firstLayerHeight(maxZ: number, s: PrintSettings): number {
  const first = Math.max(0.02, s.firstLayerHeight);
  return maxZ > 0 ? Math.max(0.02, Math.min(first, maxZ)) : first;
}

export function layerHeights(maxZ: number, s: PrintSettings): number[] {
  const first = firstLayerHeight(maxZ, s);
  const lh = Math.max(0.02, s.layerHeight);
  const tops: number[] = [];
  let z = first;
  let guard = 0;
  while (z < maxZ - EPS && guard++ < 100000) {
    tops.push(z);
    z += lh;
  }
  // Final layer reaches the top of the model.
  if (tops.length === 0 || z - maxZ < lh) tops.push(z);
  return tops;
}

/** Layer plan: the top Z and thickness of every layer (mm). */
export interface LayerPlan {
  tops: number[];
  heights: number[];
}

/** Z bucket size (mm) for the face slope map that guides adaptive layers. */
const SLOPE_BUCKET = 0.05;

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

/**
 * How much a face asks for a thin layer, from 0 to 1.
 * Straight walls (normal mostly sideways) and flat faces (normal mostly up or down)
 * need no thin layers. Sloped faces do: they print as steps, and thinner layers
 * make the steps smaller.
 */
export function faceSlopeStrength(nz: number): number {
  const a = Math.abs(nz);
  const rise = clamp01((a - 0.05) / 0.3); // 0 on straight walls
  const fall = clamp01((1 - a) / 0.05); // 0 on flat faces
  return rise * fall;
}

/**
 * Face slope strength along Z for the given solids (plate coordinates).
 * The result returns the highest slope strength of any face between z0 and z1.
 */
export function slopeProfile(objs: { manifold: Manifold }[], maxZ: number): (z0: number, z1: number) => number {
  const n = Math.max(1, Math.ceil(maxZ / SLOPE_BUCKET) + 2);
  const map = new Float32Array(n);
  for (const o of objs) {
    if (!o.manifold || o.manifold.isEmpty()) continue;
    const mesh = o.manifold.getMesh();
    const np = mesh.numProp;
    const vp = mesh.vertProperties;
    const tv = mesh.triVerts;
    for (let t = 0; t + 2 < tv.length; t += 3) {
      const ia = tv[t] * np;
      const ib = tv[t + 1] * np;
      const ic = tv[t + 2] * np;
      const ax = vp[ia];
      const ay = vp[ia + 1];
      const az = vp[ia + 2];
      const bx = vp[ib];
      const by = vp[ib + 1];
      const bz = vp[ib + 2];
      const cx = vp[ic];
      const cy = vp[ic + 1];
      const cz = vp[ic + 2];
      const ux = bx - ax;
      const uy = by - ay;
      const uz = bz - az;
      const vx = cx - ax;
      const vy = cy - ay;
      const vz = cz - az;
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-12) continue;
      const k = faceSlopeStrength(nz / len);
      if (k <= 0) continue;
      const zmin = Math.min(az, bz, cz);
      const zmax = Math.max(az, bz, cz);
      if (zmax <= zmin) continue;
      const i0 = Math.max(0, Math.floor(zmin / SLOPE_BUCKET));
      const i1 = Math.min(n - 1, Math.floor((zmax - 1e-9) / SLOPE_BUCKET));
      for (let i = i0; i <= i1; i++) if (k > map[i]) map[i] = k;
    }
  }
  return (z0, z1) => {
    if (z1 <= z0) return 0;
    const i0 = Math.max(0, Math.floor(z0 / SLOPE_BUCKET));
    const i1 = Math.min(n - 1, Math.floor((z1 - 1e-9) / SLOPE_BUCKET));
    let k = 0;
    for (let i = i0; i <= i1; i++) if (map[i] > k) k = map[i];
    return k;
  };
}

/**
 * Adaptive layer plan: the layer height goes down to minLayerHeight where the model
 * has a sloped face, and stays at layerHeight on straight walls. The first layer
 * keeps the first layer height (limited to maxZ), and the last layer ends at maxZ.
 */
export function adaptiveLayerPlan(
  maxZ: number,
  s: PrintSettings,
  slopeAt: (z0: number, z1: number) => number,
  heightAt?: (z: number) => number,
): LayerPlan {
  const baseH = Math.max(0.02, s.layerHeight);
  const first = firstLayerHeight(maxZ, s);
  const tops = [first];
  const heights = [first];
  if (maxZ <= first + EPS) return { tops, heights };
  let z = first;
  let guard = 0;
  while (z < maxZ - EPS && guard++ < 100000) {
    // Variable layer height bands and height ranges lower the tallest layer at this height.
    const maxH = heightAt ? Math.max(0.02, Math.min(baseH, heightAt(z))) : baseH;
    const minH = Math.min(maxH, Math.max(0.02, s.minLayerHeight));
    // A sloped face within the next maxH mm makes this layer thinner.
    const k = slopeAt(z, Math.min(maxZ, z + maxH));
    const h = Math.max(minH, Math.min(maxH, maxH - (maxH - minH) * k));
    const rem = maxZ - z;
    // The last layer ends exactly at the model top. A small remainder is added to this
    // layer only when the layer still fits the normal layer height.
    const top = rem <= h + minH * 0.5 && rem <= maxH + EPS ? maxZ : z + h;
    tops.push(top);
    heights.push(top - z);
    z = top;
  }
  return { tops, heights };
}

/**
 * Layer height (mm) asked for at height z by Variable layer height bands and height range
 * modifiers. Each object's height ranges count only inside that object's own height, so a
 * modifier above a short part changes nothing. When rules overlap, the last one wins.
 * The height never goes above the plate layer height or below 0.02 mm.
 */
export function layerHeightAt(s: PrintSettings, objs: { manifold?: Manifold; heightRanges?: HeightRange[] }[]): (z: number) => number {
  const base = Math.max(0.02, s.layerHeight);
  const rules: { fromZ: number; toZ: number; layerHeight: number }[] = [];
  if (s.variableLayerHeight) {
    for (const b of s.layerHeightBands) if (b.toZ > b.fromZ + 1e-6) rules.push(b);
  }
  for (const o of objs) {
    const bb = o.manifold && !o.manifold.isEmpty() ? o.manifold.boundingBox() : null;
    for (const r of o.heightRanges ?? []) {
      if (r.toZ <= r.fromZ + 1e-6) continue;
      const fromZ = bb ? Math.max(r.fromZ, bb.min[2]) : r.fromZ;
      const toZ = bb ? Math.min(r.toZ, bb.max[2]) : r.toZ;
      if (toZ <= fromZ + 1e-6) continue;
      rules.push({ fromZ, toZ, layerHeight: r.layerHeight });
    }
  }
  return (z) => {
    let h = base;
    for (const r of rules) {
      if (z >= r.fromZ - 1e-9 && z < r.toZ - 1e-9) h = r.layerHeight;
    }
    return Math.max(0.02, Math.min(base, h));
  };
}

/** True when Variable layer height bands or height range modifiers change a layer height. */
function layersVary(s: PrintSettings, objs: { manifold?: Manifold; heightRanges?: HeightRange[] }[]): boolean {
  if (s.variableLayerHeight && s.layerHeightBands.some((b) => b.toZ > b.fromZ + 1e-6 && b.layerHeight < s.layerHeight - 1e-9)) return true;
  for (const o of objs) {
    if (!o.heightRanges?.length) continue;
    const bb = o.manifold && !o.manifold.isEmpty() ? o.manifold.boundingBox() : null;
    for (const r of o.heightRanges) {
      if (r.toZ <= r.fromZ + 1e-6 || r.layerHeight >= s.layerHeight - 1e-9) continue;
      const fromZ = bb ? Math.max(r.fromZ, bb.min[2]) : r.fromZ;
      const toZ = bb ? Math.min(r.toZ, bb.max[2]) : r.toZ;
      if (toZ > fromZ + 1e-6) return true;
    }
  }
  return false;
}

/** Variable layer height plan: each layer takes the height asked for at its bottom Z. */
export function variableLayerPlan(maxZ: number, s: PrintSettings, heightAt: (z: number) => number): LayerPlan {
  const maxH = Math.max(0.02, s.layerHeight);
  const first = firstLayerHeight(maxZ, s);
  const tops = [first];
  const heights = [first];
  if (maxZ <= first + EPS) return { tops, heights };
  let z = first;
  let guard = 0;
  while (z < maxZ - EPS && guard++ < 100000) {
    const h = Math.max(0.02, Math.min(maxH, heightAt(z)));
    const rem = maxZ - z;
    // The last layers end exactly at the model top. A remainder below 1.5 layers is split into two even layers.
    if (rem <= h + EPS) {
      tops.push(maxZ);
      heights.push(rem);
      break;
    }
    if (rem < h * 1.5) {
      const half = rem / 2;
      tops.push(z + half);
      heights.push(half);
      tops.push(maxZ);
      heights.push(maxZ - z - half);
      break;
    }
    tops.push(z + h);
    heights.push(h);
    z += h;
  }
  return { tops, heights };
}

/** Height range modifier of one object that holds height z (mm above the bed), or undefined. */
export function heightRangeAt(ranges: HeightRange[] | undefined, z: number): HeightRange | undefined {
  let hit: HeightRange | undefined;
  for (const r of ranges ?? []) {
    if (r.toZ > r.fromZ + 1e-6 && z >= r.fromZ - 1e-9 && z < r.toZ - 1e-9) hit = r;
  }
  return hit;
}

/**
 * The layer plan as OrcaSlicer's per-object list: z, height, z, height, ... from the bottom to the top of an object.
 * Each step has a point at both ends, so the height does not slide from one layer to the next.
 */
export function orcaLayerProfile(plan: LayerPlan, objectHeight: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < plan.tops.length; i++) {
    const from = Math.max(0, plan.tops[i] - plan.heights[i]);
    if (from >= objectHeight - EPS) break;
    const to = Math.min(objectHeight, plan.tops[i]);
    const h = plan.heights[i];
    const n = out.length;
    if (n >= 4 && Math.abs(out[n - 1] - h) < 1e-6) out[n - 2] = to;
    else out.push(from, h, to, h);
  }
  if (out.length) out[out.length - 2] = objectHeight;
  return out;
}

/** Layer plan for the plate: one height per layer, adaptive heights from face slopes, or variable heights. */
export function planLayers(maxZ: number, s: PrintSettings, objs: { manifold: Manifold; heightRanges?: HeightRange[] }[]): LayerPlan {
  if (s.adaptiveLayers) return adaptiveLayerPlan(maxZ, s, slopeProfile(objs, maxZ), layerHeightAt(s, objs));
  if (layersVary(s, objs)) return variableLayerPlan(maxZ, s, layerHeightAt(s, objs));
  const tops = layerHeights(maxZ, s);
  const first = firstLayerHeight(maxZ, s);
  const lh = Math.max(0.02, s.layerHeight);
  return { tops, heights: tops.map((_, li) => (li === 0 ? first : lh)) };
}

/** Size of the prime tower square (mm). Small, so it clears the old color without much waste. */
export const PRIME_TOWER_SIZE = 20;

export interface PrimeTowerPlace {
  x0: number;
  y0: number;
  /** Width and depth of the square tower (mm). */
  size: number;
}

/**
 * Free spot for the prime tower: a small square near the back-right corner of the bed that does
 * not touch an object or its skirt or brim. Returns null when no spot fits on the bed.
 */
export function findPrimeTower(s: PrintSettings, bboxes: { min: number[]; max: number[] }[]): PrimeTowerPlace | null {
  const margin = 2;
  const size = Math.min(PRIME_TOWER_SIZE, s.bedX - 2 * margin, s.bedY - 2 * margin);
  if (size < 4) return null;
  // Keep the same clearance as the skirt or brim around the objects.
  const lw = Math.max(0.08, s.lineWidth);
  const adhesion =
    s.adhesion === 'brim'
      ? Math.max(0, s.brimWidth)
      : s.adhesion === 'skirt'
        ? Math.max(0, s.skirtDistance) + Math.max(0, s.skirtLoops) * lw
        : 0;
  const gap = 2 + adhesion;
  const free = (x0: number, y0: number) =>
    bboxes.every((b) => !(x0 < b.max[0] + gap && x0 + size > b.min[0] - gap && y0 < b.max[1] + gap && y0 + size > b.min[1] - gap));
  // Try positions from the back-right corner toward the front-left, in small steps.
  for (let x0 = s.bedX - margin - size; x0 >= margin - 1e-9; x0 -= 4) {
    for (let y0 = s.bedY - margin - size; y0 >= margin - 1e-9; y0 -= 4) {
      if (free(x0, y0)) return { x0, y0, size };
    }
  }
  return null;
}

/**
 * Prime the nozzle at the tower: print a few square loops inside the tower square at the current
 * layer with the active tool. Returns the last point the nozzle extruded at.
 */
function primeNozzle(
  w: GcodeWriter,
  tower: PrimeTowerPlace,
  zTop: number,
  h: number,
  lw: number,
  flow: number,
  filamentArea: number,
  speed: number,
  s: PrintSettings,
): Pt {
  const { x0, y0, size } = tower;
  const loops = 4;
  w.comment('TYPE:Prime tower');
  w.comment('COLOR:none');
  let end: Pt = [x0 + lw / 2, y0 + lw / 2];
  for (let k = 0; k < loops; k++) {
    const inset = lw * (k + 0.5);
    const x1 = x0 + inset;
    const y1 = y0 + inset;
    const x2 = x0 + size - inset;
    const y2 = y0 + size - inset;
    if (x2 - x1 < lw) break;
    // Start each loop at its front-right corner and go around it.
    w.travelTo(x2, y1, zTop, s);
    for (const [cx, cy] of [
      [x2, y2],
      [x1, y2],
      [x1, y1],
      [x2, y1],
    ] as Pt[]) {
      const len = Math.hypot(cx - w.x, cy - w.y);
      if (len < 1e-5) continue;
      const e = (len * lw * h * flow) / filamentArea;
      w.extrudeTo(cx, cy, e, speed * 60, speed);
      end = [cx, cy];
    }
  }
  return end;
}

/** Extra purge extrusion on the prime tower before a tool prints. */
function purgeAtTower(
  w: GcodeWriter,
  tower: PrimeTowerPlace,
  zTop: number,
  h: number,
  lw: number,
  flow: number,
  filamentArea: number,
  purgeLength: number,
  speed: number,
  s: PrintSettings,
): void {
  const len = Math.min(purgeLength, tower.size - 2 * lw);
  if (len <= 0) return;
  const y = tower.y0 + tower.size / 2;
  const x1 = tower.x0 + lw;
  const x2 = x1 + len;
  w.travelTo(x1, y, zTop, s);
  w.extrudeTo(x2, y, (len * lw * h * flow) / filamentArea, speed * 60, speed);
}

/**
 * Slice solid objects into toolpaths and G-code.
 * All objects are in plate coordinates (origin at front-left plate corner, Z up).
 */
export function slice(objects: SliceObject[], settings: PrintSettings, blockers: Manifold[] = []): SliceResult {
  const s = settings;
  const lw = Math.max(0.08, s.lineWidth);
  const flow = Math.max(0.1, s.flow / 100);
  const filamentArea = Math.PI * Math.pow(Math.max(0.5, s.filamentDiameter) / 2, 2);
  const alignedSeam = s.seamPosition === 'aligned';

  const all = objects.filter((o) => o.manifold && !o.manifold.isEmpty());
  const negatives = all.filter((o) => o.negative);
  const modifiers = all.filter((o) => o.modifier);
  const baseObjs = all.filter((o) => !o.negative && !o.modifier);
  // Apply negative volumes (cut away) and modifier parts (settings regions) to the models.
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
  if (objs.length === 0) throw new Error('Nothing to slice: the plate is empty.');

  // Watertight check for every mesh. This runs inside slice(), so the worker path does it off
  // the main thread. The report is cached per solid and shared across slices.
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

  // Each color on the plate gets one tool number, in plate order: the object base color first,
  // then its paint colors. Tool 0 is the first color, so a plate with no paint uses no tool changes.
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
  const seamSurfaces = objs.map(
    (o) => new PaintSurface(o.seamPaint && o.seamPaint.length ? [{ color: '#000000', positions: o.seamPaint }] : undefined),
  );
  const fuzzySurfaces = objs.map(
    (o) => new PaintSurface(o.fuzzyPaint && o.fuzzyPaint.length ? [{ color: '#000000', positions: o.fuzzyPaint }] : undefined),
  );
  const toolCount = Math.max(1, toolColors.length);

  // Raft: dense layers under the whole plate. The model then starts at raftZ;
  // all model slices and modifiers stay in bed-relative coordinates.
  const raftOn = s.raft;
  const raftLayers = raftOn ? Math.max(2, Math.round(s.raftLayers)) : 0;
  const raftFirst = Math.max(0.02, s.firstLayerHeight);
  const raftStep = Math.max(0.02, s.layerHeight);
  const raftZ = raftOn ? raftFirst + (raftLayers - 1) * raftStep : 0;

  const bboxes = objs.map((o) => o.manifold.boundingBox());
  // Prime tower: a small square in a free corner, used after each tool change.
  const wantTower = toolCount > 1 && (s.primeTower || s.purgeLength > 0);
  const tower = wantTower ? findPrimeTower(s, bboxes) : null;
  const maxZ = Math.max(...bboxes.map((b) => b.max[2]));
  // Raft needs fixed layer heights so raftZ matches the layer grid.
  const plan = planLayers(maxZ + raftZ, raftOn ? { ...s, adaptiveLayers: false, variableLayerHeight: false } : s, raftOn ? [] : objs);
  const tops = plan.tops;
  const heights = plan.heights;
  const totalLayers = tops.length;

  // -------------------------------------------------------------------------
  // Pass 1: slice every object at every layer.
  // Each object has its own layer range: it ends at its own top, not the plate's.
  // -------------------------------------------------------------------------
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

  // Raft footprint: union of the first model layer, expanded by raftExpansion.
  // It acts as the base below the first model layer so supports can stand on it.
  let raftFoot: CrossSection | null = null;
  if (raftOn && totalLayers > raftLayers) {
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
  }

  // -------------------------------------------------------------------------
  // Pass 2: plan supports, top-down from overhang regions to the bed.
  // -------------------------------------------------------------------------
  const varyingLayers = heights.some((h, li) => li > 0 && Math.abs(h - Math.max(0.02, s.layerHeight)) > 1e-6);
  const supportMods = s.support ? buildSupportModifiers(objs, tops, totalLayers) : null;
  const { supportRegions, interfaceFlags } = planSupports(modelCs, totalLayers, s, heights, varyingLayers, supportMods ?? undefined);
  if (supportMods) {
    for (const list of [supportMods.enforce, supportMods.block]) {
      for (const cs of list) if (cs) cs.delete();
    }
  }
  const supportOn = s.support;
  if (raftOn) {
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

  // -------------------------------------------------------------------------
  // Pass 3: build toolpaths per layer and write G-code.
  // -------------------------------------------------------------------------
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
  // Supports, raft and prime tower need plate-wide layers, so those keep by-layer order.
  const seqRequested = s.printSequence === 'by-object' && objs.length > 1;
  const seq = seqRequested && !s.support && !raftOn && toolCount <= 1;
  const steps: { li: number; oi: number | null }[] = [];
  if (seq) {
    for (let oi = 0; oi < objs.length; oi++) {
      if (firstPrinted[oi] < 0 || lastPrinted[oi] < 0) continue;
      for (let li = firstPrinted[oi]; li <= lastPrinted[oi]; li++) steps.push({ li, oi });
    }
  } else {
    for (let li = 0; li < totalLayers; li++) steps.push({ li, oi: null });
  }

  const w = new GcodeWriter();
  w.maxFlow = Math.max(0, s.maxVolumetricSpeed);
  w.filamentArea = filamentArea;
  if (seqRequested && !seq) {
    const reasons: string[] = [];
    if (s.support) reasons.push('support');
    if (raftOn) reasons.push('raft');
    if (toolCount > 1) reasons.push('tool changes');
    const verb = reasons.length === 1 && reasons[0] !== 'tool changes' ? 'needs' : 'need';
    w.comment(`print_sequence_fallback=by-layer (${reasons.join(', ')} ${verb} by-layer)`);
  }
  w.comment('generated by MeshSlice (built-in engine)');
  w.comment(`layer_height=${s.layerHeight} first_layer_height=${s.firstLayerHeight} line_width=${s.lineWidth}`);
  if (s.adaptiveLayers) w.comment(`adaptive_layers=1 min_layer_height=${s.minLayerHeight}`);
  if (s.variableLayerHeight && s.layerHeightBands.length > 0) {
    w.comment(`variable_layer_height=1 bands=${s.layerHeightBands.length}`);
  }
  const rangeCount = objs.reduce((n, o) => n + (o.heightRanges?.length ?? 0), 0);
  if (rangeCount > 0) w.comment(`height_ranges=${rangeCount}`);
  w.comment(`perimeters=${s.perimeters} top_layers=${s.topLayers} bottom_layers=${s.bottomLayers} wall_order=${s.wallOrder}`);
  w.comment(`infill_density=${s.infillDensity}% infill_pattern=${s.infillPattern} gap_fill=${s.gapFill}`);
  w.comment(`support=${s.support} adhesion=${s.adhesion}`);
  if (s.support)
    w.comment(`support_style=${s.supportStyle} interface_pattern=${s.supportInterfacePattern} placement=${s.supportPlacement}`);
  w.comment(
    `wall_generator=${s.wallGenerator} precise_walls=${s.preciseWalls} scarf_seam=${s.scarfSeam}${s.scarfSeam ? ` scarf_length=${s.scarfLength}` : ''}`,
  );
  if (raftOn) w.comment(`raft=1 layers=${raftLayers} expansion=${s.raftExpansion}`);
  if (seq) w.comment(`print_sequence=by-object objects=${objs.length}`);
  if (s.layerTempStep && s.layerTempStepHeight > 0) {
    w.comment(`layer_temperature_step=${s.layerTempStep} every ${s.layerTempStepHeight} mm`);
  }
  if (s.fuzzySkin && s.fuzzySkinThickness > 0) {
    w.comment(`fuzzy_skin=1 thickness=${s.fuzzySkinThickness} point_dist=${s.fuzzySkinPointDist}`);
  }
  if (objs.some((o) => (o.seamPaint?.length ?? 0) > 0)) w.comment('seam_paint=1');
  if (objs.some((o) => (o.fuzzyPaint?.length ?? 0) > 0)) w.comment('fuzzy_paint=1');
  if (toolCount > 1) {
    w.comment(`tools=${toolCount} (one per color)`);
    for (let ti = 0; ti < toolColors.length; ti++) {
      w.comment(
        `tool T${ti} color=${toolColors[ti]} temp=${Math.round(s.extruderTemps[ti] ?? s.nozzleTemp)} flow=${s.extruderFlows[ti] ?? s.flow} retract=${s.extruderRetractions[ti] ?? s.retractLength}`,
      );
    }
    if (s.purgeLength > 0 || s.oozeControl) w.comment(`tool_change purge=${s.purgeLength} ooze_control=${s.oozeControl ? 1 : 0}`);
  }
  if (wantTower) {
    if (tower) w.comment(`prime_tower=1 size=${tower.size} at=${f3(tower.x0)},${f3(tower.y0)}`);
    else w.comment('prime_tower=0 (no free spot on the plate)');
  }
  // Tool values for multi-tool start/end templates (which tools the plate uses, temps and nozzles).
  const toolValues = toolTemplateValues(s, toolCount);
  const startLines = startGcodeLines(s, toolValues);
  for (const line of startLines) w.cmd(line);
  w.accel = printAcceleration(startLines, s.acceleration);
  // The engine writes absolute XYZ, relative extrusion, in millimeters. These
  // lines come after the start G-code, so a custom template cannot change them.
  w.cmd('G21 ; millimeters');
  w.cmd('G90 ; absolute coordinates');
  w.cmd('M83 ; relative extrusion');
  if (s.pressureAdvance > 0) {
    if (s.flavor === 'klipper') w.cmd(`SET_PRESSURE_ADVANCE ADVANCE=${f5(s.pressureAdvance)}`);
    else if (s.flavor === 'marlin') w.cmd(`M900 K${f5(s.pressureAdvance)}`);
  }
  // Klipper shows the layer number on its screen and in Moonraker when the G-code sends it.
  if (s.flavor === 'klipper') w.cmd(`SET_PRINT_STATS_INFO TOTAL_LAYER=${steps.length}`);

  // Per-tool temperature, flow and retraction. Empty lists use the plate settings.
  const toolTemp = (tool: number) => Math.round(s.extruderTemps[tool] ?? s.nozzleTemp);
  const toolFlow = (tool: number) => Math.max(0.05, (s.extruderFlows[tool] ?? s.flow) / 100);
  const toolRetract = (tool: number) => Math.max(0, s.extruderRetractions[tool] ?? s.retractLength);
  const baseFlow = Math.max(0.1, s.flow / 100);

  let pos: Pt = [s.bedX / 2, s.bedY / 2];
  let fanPct = 0;
  let activeTool = 0;
  let activePaint: string | null = null;
  let layerTemp = toolTemp(0);
  w.toolRetract = toolRetract(0);

  for (let stepIdx = 0; stepIdx < steps.length; stepIdx++) {
    const { li, oi: only } = steps[stepIdx];
    const newObject = seq && only !== null && stepIdx > 0 && steps[stepIdx - 1].oi !== only;
    const zTop = tops[li];
    const h = heights[li];
    const wallSpeed = li === 0 ? Math.min(s.firstLayerSpeed, s.wallSpeed) : s.wallSpeed;
    const solidSpeed = li === 0 ? Math.min(s.firstLayerSpeed, s.solidSpeed) : s.solidSpeed;
    const infillSpeed = li === 0 ? Math.min(s.firstLayerSpeed, s.infillSpeed) : s.infillSpeed;

    const buckets = emptyBuckets();

    // ---- Raft layers (dense pad under the model). ----
    if (raftOn && li < raftLayers) {
      if (raftFoot) addRaftPaths(buckets, raftFoot, li, raftLayers, s, lw, alignedSeam);
    } else {
      // ---- Adhesion: skirt (first layer only), around the whole plate or one sequential object. ----
      const firstAdhesion = seq ? only !== null && li === firstPrinted[only] : li === 0;
      if (firstAdhesion && s.adhesion === 'skirt' && s.skirtLoops > 0) {
        const base =
          seq && only !== null
            ? slices[only][li]
              ? cloneSection(slices[only][li] as CrossSection)
              : null
            : unionAll(slices.map((arr) => arr[0]));
        if (base) {
          addSkirtPaths(buckets, base, s, lw, alignedSeam);
          base.delete();
        }
      }

      // ---- Adhesion: brim (first layer only), around the print footprint. ----
      if (firstAdhesion && s.adhesion === 'brim' && s.brimWidth > 0) {
        // Merge all parts and bed supports into one footprint. Nearby or
        // overlapping parts then share one set of loops: no brim inside a part
        // and no doubled loops where two brims meet.
        const footprint =
          seq && only !== null
            ? slices[only][li]
              ? cloneSection(slices[only][li] as CrossSection)
              : null
            : unionAll([...slices.map((arr) => arr[0]), supportRegions[0] ?? null]);
        if (footprint) {
          addBrimPaths(buckets, footprint, s, lw, alignedSeam);
          footprint.delete();
        }
      }

      // ---- Supports (touching the build plate; dense top interface layers). ----
      if (supportOn) {
        const region = supportRegions[li];
        if (region && !region.isEmpty()) {
          const speed = li === 0 ? Math.min(s.firstLayerSpeed, s.supportSpeed) : s.supportSpeed;
          addSupportPaths(buckets, region, interfaceFlags[li], s, lw, speed, li);
        }
      }

      // ---- Model: walls, gap fill and infill for each object. ----
      for (let oi = 0; oi < slices.length; oi++) {
        if (only !== null && oi !== only) continue;
        const cs = slices[oi][li];
        if (!cs) continue;
        // Per-object settings; fields without an override use the plate settings.
        const ov = objs[oi].settings ?? {};
        // Model-relative Z (raft layers are below the model).
        const modelZ = zTop - h / 2 - raftZ;
        // A height range modifier beats the object settings; they beat the plate settings.
        const hr = heightRangeAt(objs[oi].heightRanges, modelZ);
        const oPerimeters = Math.max(0, Math.round(hr?.perimeters ?? ov.perimeters ?? s.perimeters));
        const oDensity = Math.min(1, Math.max(0, (hr?.infillDensity ?? ov.infillDensity ?? s.infillDensity) / 100));
        const oPattern = hr?.infillPattern ?? ov.infillPattern ?? s.infillPattern;
        const band = solidBands[oi][li];
        const bottomBand = (band & 1) !== 0;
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
        // Paint colors: side walls take the color of the painted side face at this layer; solid
        // layers take the color of the painted top or bottom face above or below them.
        const surface = surfaces[oi];
        const sliceZ = Math.min(modelZ, bboxes[oi].max[2] - 0.01);
        let paint: LayerPaint | undefined;
        if (!surface.isEmpty || toolCount > 1) {
          const baseColor = normalizeHex(objs[oi].color);
          const segs = surface.sideSegments(sliceZ);
          const topPolys = topSkin && !surface.isEmpty ? crossSectionPolygons(topSkin) : null;
          const bottomPolys = bottomSkin && !surface.isEmpty ? crossSectionPolygons(bottomSkin) : null;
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
          paint = {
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
          alignedSeam,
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
                        painted: (x1: number, y1: number, x2: number, y2: number) =>
                          segmentColor(fuzzySegs, x1, y1, x2, y2, lw * 1.5) !== null,
                      }),
                }
              : undefined,
        });
        for (const part of [skin, topSkin, bottomSkin]) part?.delete();
      }
    }

    // Print order within the layer.
    const order: Feature[] = ['Skirt', 'Brim', 'Raft', 'Support'];
    if (s.wallOrder === 'outer-first') order.push('Wall-Outer', 'Wall-Inner');
    else order.push('Wall-Inner', 'Wall-Outer');
    order.push('Gap-Fill', 'Solid', 'Ironing', 'Infill');

    const ordered: ToolPath[] = [];
    let seed = li * 7919;
    // Group by tool so each color prints in one block in the layer. A plate with one tool
    // keeps the plain feature order.
    for (let tool = 0; tool < toolCount; tool++) {
      for (const feature of order) {
        const all = buckets[feature];
        if (all.length === 0) continue;
        const list = toolCount === 1 ? all : all.filter((p) => (p.tool ?? 0) === tool);
        if (list.length === 0) continue;
        seed += 17;
        for (const p of orderPaths(list, pos, s.seamPosition, seed)) ordered.push(p);
      }
    }
    if (ordered.length === 0) continue;

    // Fan control: only on layers that print something. Bridge layers get full fan.
    const bridging = ordered.some((p) => p.bridge);
    const wantFan = bridging ? 100 : s.fanPercent > 0 && li >= s.fanFromLayer ? Math.min(100, s.fanPercent) : 0;
    if (wantFan !== fanPct) {
      if (wantFan > 0) w.cmd(`M106 S${Math.round((wantFan * 255) / 100)} ; fan on`);
      else w.cmd('M107 ; fan off');
      fanPct = wantFan;
    }

    w.comment('LAYER_CHANGE');
    w.comment(`LAYER:${seq ? stepIdx : li}`);
    w.comment(`Z:${f3(zTop)}`);
    if (s.flavor === 'klipper') w.cmd(`SET_PRINT_STATS_INFO CURRENT_LAYER=${stepIdx + 1}`);
    if (newObject) {
      // Move to the next object at a height that clears every finished object, then lower.
      let finishedTop = 0;
      for (let pj = 0; pj < (only ?? 0); pj++) {
        if (firstPrinted[pj] >= 0 && lastPrinted[pj] >= 0) finishedTop = Math.max(finishedTop, tops[lastPrinted[pj]]);
      }
      const clearZ = Math.max(finishedTop, zTop) + Math.max(1, s.zHop) + 2;
      const start = ordered[0].points[0];
      w.safeTravelTo(start[0], start[1], zTop, clearZ, s, toolRetract(activeTool));
      pos = [start[0], start[1]];
    } else {
      w.setZ(zTop, s.travelSpeed * 60);
    }
    // Per-layer temperature (temperature tower): change the nozzle temperature by one step
    // at the start of each height step, measured up from the bed.
    if (s.layerTempStep && s.layerTempStepHeight > 0 && li > 0) {
      const tempSteps = Math.floor((tops[li - 1] + 1e-6) / s.layerTempStepHeight);
      const temp = Math.max(0, Math.min(400, Math.round(toolTemp(activeTool) + tempSteps * s.layerTempStep)));
      if (temp !== layerTemp) {
        w.cmd(`M109 S${temp} ; layer temperature`);
        layerTemp = temp;
      }
    }

    let lastFeature: Feature | null = null;
    for (const path of ordered) {
      const tool = path.tool ?? 0;
      if (tool !== activeTool) {
        // Ooze control: retract and wipe the old tool before the change, then unretract the new one.
        if (s.oozeControl) w.retract({ ...s, wipeOnRetract: true }, toolRetract(activeTool), true);
        w.cmd(`T${tool} ; tool change`);
        activeTool = tool;
        w.toolRetract = toolRetract(tool);
        const nextTemp = toolTemp(tool);
        if (nextTemp !== layerTemp) {
          w.cmd(`M109 S${nextTemp} ; tool temperature`);
          layerTemp = nextTemp;
        }
        if (s.oozeControl) w.unretract(s, toolRetract(tool), true);
        // Prime tower: clear the old color at the tower before this tool prints model lines.
        if (tower) {
          pos = primeNozzle(w, tower, zTop, h, lw, toolFlow(tool), filamentArea, wallSpeed, s);
          if (s.purgeLength > 0) {
            purgeAtTower(w, tower, zTop, h, lw, toolFlow(tool), filamentArea, s.purgeLength, wallSpeed, s);
            pos = [tower.x0 + lw + Math.min(s.purgeLength, tower.size - 2 * lw), tower.y0 + tower.size / 2];
          }
          activePaint = null;
          lastFeature = null;
        }
      }
      const pathPaint = path.paint ?? null;
      if (pathPaint !== activePaint) {
        w.comment(`COLOR:${pathPaint ?? 'none'}`);
        activePaint = pathPaint;
      }
      if (path.feature !== lastFeature) {
        w.comment(`TYPE:${path.feature}`);
        lastFeature = path.feature;
      }
      const pts = path.points;
      const first = pts[0];
      w.travelTo(first[0], first[1], zTop, s);
      pos = [first[0], first[1]];
      const feedRate = path.speed * 60;
      const count = path.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < count; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < 1e-5) continue;
        const width = path.width ?? lw;
        const segMul = path.segFlow?.[i] ?? 1;
        const e = (len * width * h * toolFlow(tool) * (path.flow ?? 1) * segMul) / filamentArea;
        w.extrudeTo(b[0], b[1], e, feedRate, path.speed);
        pos = [b[0], b[1]];
      }
    }
    w.timeSec += 0.15; // per-layer overhead
  }

  // ---- End G-code. ----
  w.comment('end of print');
  if (s.retract) w.retract(s);
  for (const line of endGcodeLines(s, toolValues)) w.cmd(line);

  const filamentMm = w.filamentMm;

  // Free WASM cross-sections.
  const toFree = new Set<CrossSection>();
  for (const arr of slices) for (const cs of arr) if (cs) toFree.add(cs);
  for (let li = 0; li < totalLayers; li++) {
    if (modelCsOwned[li] && modelCs[li]) toFree.add(modelCs[li] as CrossSection);
    if (supportRegions[li]) toFree.add(supportRegions[li] as CrossSection);
  }
  if (raftFoot) toFree.add(raftFoot);
  for (const cs of joined.values()) if (cs) toFree.add(cs);
  for (const cs of toFree) cs.delete();

  return {
    gcode: w.toString(),
    stats: {
      layers: totalLayers,
      filamentMm,
      filamentCm3: (filamentMm * filamentArea) / 1000,
      timeSec: w.timeSec,
      extrudedMm: w.extrudedMm,
      travelMm: w.travelMm,
    },
  };
}
