// Layer heights: fixed, adaptive to slopes, in height bands and for object height ranges.
import type { Manifold } from 'manifold-3d';
import type { HeightRange, PrintSettings } from './types';

/** Heights closer than this count as equal. */
export const EPS = 1e-4;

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
  return v <= 0 ? 0 : Math.min(v, 1);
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
