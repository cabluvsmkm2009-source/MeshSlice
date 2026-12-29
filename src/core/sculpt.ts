// Sculpt helpers: turn a solid into a voxel distance grid, build the solid back from the grid,
// and move the grid with brushes. The grid stores a signed distance: positive is inside.
import type { Manifold } from 'manifold-3d';
import { getKernel } from './kernel';
import type { Vec3 } from './types';

export type SculptBrush =
  | 'grab'
  | 'inflate'
  | 'flatten'
  | 'smooth'
  | 'pinch'
  | 'draw'
  | 'clay'
  | 'crease'
  | 'scrape'
  | 'twist'
  | 'texture'
  | 'mask';

export const SCULPT_BRUSHES: { id: SculptBrush; label: string }[] = [
  { id: 'grab', label: 'Grab' },
  { id: 'inflate', label: 'Inflate' },
  { id: 'draw', label: 'Draw' },
  { id: 'clay', label: 'Clay' },
  { id: 'flatten', label: 'Flatten' },
  { id: 'smooth', label: 'Smooth' },
  { id: 'pinch', label: 'Pinch' },
  { id: 'crease', label: 'Crease' },
  { id: 'scrape', label: 'Scrape' },
  { id: 'twist', label: 'Twist' },
  { id: 'texture', label: 'Texture' },
  { id: 'mask', label: 'Mask' },
];

/** Largest grid we keep in memory. Higher sizes are slow, so the tool asks for a larger voxel. */
export const SCULPT_MAX_CELLS = 1_500_000;

export interface SculptGrid {
  /** Number of samples on each axis. */
  dims: [number, number, number];
  /** World position of the first sample (index 0, 0, 0). */
  origin: Vec3;
  /** Distance between samples in mm. */
  voxel: number;
  /** Signed distance at each sample, positive inside. */
  values: Float32Array;
  /** Paint mask per sample: 0 = free, 1 = fully protected from brushes. */
  mask: Float32Array;
}

/** Input for one brush dab. All points and vectors are in plate (world) coordinates. */
export interface BrushDab {
  brush: SculptBrush;
  /** Brush centre, usually the point under the cursor on the surface. */
  center: Vec3;
  /** Outward surface normal at the brush centre. */
  normal: Vec3;
  /** Brush radius in mm. */
  radius: number;
  /** Brush strength, 0 to 1. Negative strength flips inflate and pinch and erases a mask. */
  strength: number;
  /** Drag vector for the grab brush, in mm. */
  delta?: Vec3;
}

export const SCULPT_RADIUS_MIN = 1;
export const SCULPT_RADIUS_MAX = 200;
export const SCULPT_STRENGTH_MIN = -1;
export const SCULPT_STRENGTH_MAX = 1;
export const SCULPT_VOXEL_MIN = 0.5;
export const SCULPT_VOXEL_MAX = 20;

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function normalize(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 1];
}

/** Small deterministic value noise, used by the Texture brush. */
function noise3(x: number, y: number, z: number): number {
  const h = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453;
  return (h - Math.floor(h)) * 2 - 1;
}

/**
 * Sample a solid into a voxel grid at the given voxel size (mm).
 * Slice outlines give the inside/outside test. Ray casts near the surface give the distance.
 */
export function sculptGridFromManifold(manifold: Manifold, voxel: number): SculptGrid {
  if (!Number.isFinite(voxel) || voxel < SCULPT_VOXEL_MIN || voxel > SCULPT_VOXEL_MAX) {
    throw new Error(`Enter a voxel size from ${SCULPT_VOXEL_MIN} to ${SCULPT_VOXEL_MAX} mm.`);
  }
  const bb = manifold.boundingBox();
  const pad = 2 * voxel;
  const origin: Vec3 = [bb.min[0] - pad, bb.min[1] - pad, bb.min[2] - pad];
  const dims: [number, number, number] = [
    Math.ceil((bb.max[0] - bb.min[0] + 2 * pad) / voxel) + 1,
    Math.ceil((bb.max[1] - bb.min[1] + 2 * pad) / voxel) + 1,
    Math.ceil((bb.max[2] - bb.min[2] + 2 * pad) / voxel) + 1,
  ];
  const total = dims[0] * dims[1] * dims[2];
  if (total > SCULPT_MAX_CELLS) {
    throw new Error(
      `The voxel size is too small for this model: it needs ${total.toLocaleString('en-US')} cells and the limit is ${SCULPT_MAX_CELLS.toLocaleString('en-US')}. Use a larger voxel size.`,
    );
  }
  const [nx, ny, nz] = dims;
  const inside = new Uint8Array(total);

  // 1. Inside test from horizontal slice outlines. Even-odd fill handles holes.
  for (let k = 0; k < nz; k++) {
    const z = origin[2] + k * voxel;
    if (z < bb.min[2] - 1e-6 || z > bb.max[2] + 1e-6) continue;
    let polygons: [number, number][][] = [];
    try {
      const cs = manifold.slice(z);
      polygons = cs.toPolygons();
      cs.delete();
    } catch {
      polygons = [];
    }
    if (polygons.length === 0) continue;
    const segs: number[] = [];
    for (const poly of polygons) {
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % poly.length];
        segs.push(a[0], a[1], b[0], b[1]);
      }
    }
    for (let j = 0; j < ny; j++) {
      const y = origin[1] + j * voxel;
      const xs: number[] = [];
      for (let s = 0; s < segs.length; s += 4) {
        const ay = segs[s + 1];
        const by = segs[s + 3];
        if (ay > y !== by > y) {
          const ax = segs[s];
          const bx = segs[s + 2];
          xs.push(ax + ((y - ay) * (bx - ax)) / (by - ay));
        }
      }
      if (xs.length < 2) continue;
      xs.sort((a, b) => a - b);
      const row = (k * ny + j) * nx;
      for (let p = 0; p + 1 < xs.length; p += 2) {
        const x0 = xs[p];
        const x1 = xs[p + 1];
        let i0 = Math.ceil((x0 - origin[0]) / voxel);
        let i1 = Math.floor((x1 - origin[0]) / voxel);
        i0 = Math.max(0, i0);
        i1 = Math.min(nx - 1, i1);
        for (let i = i0; i <= i1; i++) inside[row + i] = 1;
      }
    }
  }

  // 2. Mark a thin band of cells around the surface. Distances are exact only inside this band.
  const band = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  const at = (i: number, j: number, k: number) => (k * ny + j) * nx + i;
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const idx = at(i, j, k);
        const s = inside[idx];
        let edge = false;
        if (i === 0 || i === nx - 1 || j === 0 || j === ny - 1 || k === 0 || k === nz - 1) edge = true;
        else if (
          inside[idx - 1] !== s ||
          inside[idx + 1] !== s ||
          inside[idx - nx] !== s ||
          inside[idx + nx] !== s ||
          inside[idx - nx * ny] !== s ||
          inside[idx + nx * ny] !== s
        ) {
          edge = true;
        }
        if (edge) {
          band[idx] = 1;
          queue[tail++] = idx;
        }
      }
    }
  }
  const cap = 4 * voxel;
  const layers = Math.max(1, Math.ceil(cap / voxel));
  while (head < tail) {
    const idx = queue[head++];
    const d = band[idx];
    if (d >= layers) continue;
    const i = idx % nx;
    const j = Math.floor(idx / nx) % ny;
    const k = Math.floor(idx / (nx * ny));
    const visit = (n: number) => {
      if (band[n] === 0) {
        band[n] = d + 1;
        queue[tail++] = n;
      }
    };
    if (i > 0) visit(idx - 1);
    if (i < nx - 1) visit(idx + 1);
    if (j > 0) visit(idx - nx);
    if (j < ny - 1) visit(idx + nx);
    if (k > 0) visit(idx - nx * ny);
    if (k < nz - 1) visit(idx + nx * ny);
  }

  const far: Vec3 = [origin[0] + nx * voxel + pad * 4, origin[1] + ny * voxel + pad * 4, origin[2] + nz * voxel + pad * 4];
  const near: Vec3 = [origin[0] - pad * 4, origin[1] - pad * 4, origin[2] - pad * 4];
  const span = Math.hypot(far[0] - near[0], far[1] - near[1], far[2] - near[2]);
  const dirs: Vec3[] = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ];
  const rayEnd = (p: Vec3, d: Vec3): Vec3 => [p[0] + d[0] * span, p[1] + d[1] * span, p[2] + d[2] * span];
  const values = new Float32Array(total);
  for (let idx = 0; idx < total; idx++) values[idx] = inside[idx] ? cap : -cap;
  for (let idx = 0; idx < total; idx++) {
    if (band[idx] === 0) continue;
    const i = idx % nx;
    const j = Math.floor(idx / nx) % ny;
    const k = Math.floor(idx / (nx * ny));
    const p: Vec3 = [origin[0] + i * voxel, origin[1] + j * voxel, origin[2] + k * voxel];
    let best = cap;
    for (const dir of dirs) {
      const hits = manifold.rayCast(p, rayEnd(p, dir));
      if (hits.length > 0) {
        const dist = hits[0].distance * span;
        if (dist < best) best = dist;
      }
    }
    values[idx] = inside[idx] ? Math.min(cap, best) : -Math.min(cap, best);
  }
  return { dims, origin, voxel, values, mask: new Float32Array(total) };
}

/** Read the grid at a world point with three-way (trilinear) blending. */
export function sampleSculptGrid(grid: SculptGrid, p: Vec3): number {
  const [nx, ny, nz] = grid.dims;
  const cap = 4 * grid.voxel;
  const gx = (p[0] - grid.origin[0]) / grid.voxel;
  const gy = (p[1] - grid.origin[1]) / grid.voxel;
  const gz = (p[2] - grid.origin[2]) / grid.voxel;
  if (gx < 0 || gy < 0 || gz < 0 || gx > nx - 1 || gy > ny - 1 || gz > nz - 1) return -cap;
  const i0 = Math.min(nx - 2, Math.max(0, Math.floor(gx)));
  const j0 = Math.min(ny - 2, Math.max(0, Math.floor(gy)));
  const k0 = Math.min(nz - 2, Math.max(0, Math.floor(gz)));
  const fx = gx - i0;
  const fy = gy - j0;
  const fz = gz - k0;
  const v = grid.values;
  const at = (i: number, j: number, k: number) => v[(k * ny + j) * nx + i];
  const c00 = at(i0, j0, k0) * (1 - fx) + at(i0 + 1, j0, k0) * fx;
  const c10 = at(i0, j0 + 1, k0) * (1 - fx) + at(i0 + 1, j0 + 1, k0) * fx;
  const c01 = at(i0, j0, k0 + 1) * (1 - fx) + at(i0 + 1, j0, k0 + 1) * fx;
  const c11 = at(i0, j0 + 1, k0 + 1) * (1 - fx) + at(i0 + 1, j0 + 1, k0 + 1) * fx;
  const c0 = c00 * (1 - fy) + c10 * fy;
  const c1 = c01 * (1 - fy) + c11 * fy;
  return c0 * (1 - fz) + c1 * fz;
}

/** Build a watertight solid from the grid with the kernel level-set mesher. */
export function sculptManifoldFromGrid(grid: SculptGrid): Manifold {
  const { Manifold } = getKernel();
  const [nx, ny, nz] = grid.dims;
  const max: Vec3 = [
    grid.origin[0] + (nx - 1) * grid.voxel,
    grid.origin[1] + (ny - 1) * grid.voxel,
    grid.origin[2] + (nz - 1) * grid.voxel,
  ];
  return Manifold.levelSet(
    (p: Vec3) => sampleSculptGrid(grid, [p[0], p[1], p[2]]),
    { min: grid.origin, max },
    grid.voxel,
  );
}

/** Point the gradient of the grid (outward normal guess) at a world point. */
export function sculptSurfaceNormal(grid: SculptGrid, p: Vec3): Vec3 {
  const h = grid.voxel;
  const dx = sampleSculptGrid(grid, [p[0] + h, p[1], p[2]]) - sampleSculptGrid(grid, [p[0] - h, p[1], p[2]]);
  const dy = sampleSculptGrid(grid, [p[0], p[1] + h, p[2]]) - sampleSculptGrid(grid, [p[0], p[1] - h, p[2]]);
  const dz = sampleSculptGrid(grid, [p[0], p[1], p[2] + h]) - sampleSculptGrid(grid, [p[0], p[1], p[2] - h]);
  // The signed distance grows toward the inside, so the outward normal is minus the gradient.
  return normalize([-dx, -dy, -dz]);
}

/** A copy of the grid values inside one index box, so a small brush does not copy the whole grid. */
interface Region {
  lo: [number, number, number];
  hi: [number, number, number];
  w: number;
  d: number;
  data: Float32Array;
}

function copyRegion(grid: SculptGrid, lo: [number, number, number], hi: [number, number, number]): Region {
  const [nx, ny] = grid.dims;
  const w = hi[0] - lo[0] + 1;
  const d = hi[1] - lo[1] + 1;
  const h = hi[2] - lo[2] + 1;
  const data = new Float32Array(w * d * h);
  let out = 0;
  for (let k = lo[2]; k <= hi[2]; k++) {
    for (let j = lo[1]; j <= hi[1]; j++) {
      const row = (k * ny + j) * nx;
      for (let i = lo[0]; i <= hi[0]; i++) data[out++] = grid.values[row + i];
    }
  }
  return { lo, hi, w, d, data };
}

/** Read a grid value from the copied region, or from the unchanged grid outside it. */
function regionValue(grid: SculptGrid, region: Region, i: number, j: number, k: number): number {
  if (i >= region.lo[0] && i <= region.hi[0] && j >= region.lo[1] && j <= region.hi[1] && k >= region.lo[2] && k <= region.hi[2]) {
    return region.data[((k - region.lo[2]) * region.d + (j - region.lo[1])) * region.w + (i - region.lo[0])];
  }
  const [nx, ny] = grid.dims;
  return grid.values[(k * ny + j) * nx + i];
}

/** Free mask factor at an index: 1 = free, 0 = fully masked. */
function freeAt(grid: SculptGrid, idx: number): number {
  return 1 - (grid.mask[idx] ?? 0);
}

/**
 * Apply one brush dab to the grid in place. Returns true when the grid changed.
 * Masked cells keep their shape; the Mask brush changes the mask itself.
 */
export function applyBrushDab(grid: SculptGrid, dab: BrushDab): boolean {
  const brush = dab.brush;
  const [nx, ny, nz] = grid.dims;
  const v = grid.voxel;
  const cap = 4 * v;
  const strength = Math.max(SCULPT_STRENGTH_MIN, Math.min(SCULPT_STRENGTH_MAX, dab.strength));
  const radius = Math.max(v, dab.radius);
  const center = dab.center;
  const normal = normalize(dab.normal);
  const delta: Vec3 = dab.delta ? [dab.delta[0], dab.delta[1], dab.delta[2]] : [0, 0, 0];
  if (brush === 'grab' && Math.hypot(delta[0], delta[1], delta[2]) < 1e-6) return false;
  if (strength === 0) return false;
  if (!grid.mask || grid.mask.length !== grid.values.length) grid.mask = new Float32Array(grid.values.length);
  const reach = radius + (brush === 'grab' ? Math.hypot(delta[0], delta[1], delta[2]) : 0);
  const lo: [number, number, number] = [0, 0, 0];
  const hi: [number, number, number] = [0, 0, 0];
  for (let a = 0; a < 3; a++) {
    const c = (center[a] - grid.origin[a]) / v;
    const r = reach / v;
    lo[a] = Math.max(0, Math.floor(c - r));
    hi[a] = Math.min(grid.dims[a] - 1, Math.ceil(c + r));
  }
  if (lo[0] > hi[0] || lo[1] > hi[1] || lo[2] > hi[2]) return false;
  const idxOf = (i: number, j: number, k: number) => (k * ny + j) * nx + i;
  const falloff = (d: number) => {
    const t = Math.max(0, 1 - d / radius);
    return t * t * (3 - 2 * t);
  };
  let changed = false;

  if (brush === 'mask') {
    for (let k = lo[2]; k <= hi[2]; k++) {
      const pz = grid.origin[2] + k * v;
      for (let j = lo[1]; j <= hi[1]; j++) {
        const py = grid.origin[1] + j * v;
        for (let i = lo[0]; i <= hi[0]; i++) {
          const px = grid.origin[0] + i * v;
          const f = falloff(Math.hypot(px - center[0], py - center[1], pz - center[2]));
          if (f <= 0) continue;
          const idx = idxOf(i, j, k);
          const old = grid.mask[idx];
          const next = Math.max(0, Math.min(1, old + Math.sign(strength) * Math.abs(strength) * 0.9 * f));
          if (Math.abs(next - old) > 1e-4) {
            grid.mask[idx] = next;
            changed = true;
          }
        }
      }
    }
    return changed;
  }

  if (brush === 'grab' || brush === 'pinch' || brush === 'twist') {
    // Warp: move the surface by resampling the old grid at shifted positions.
    const shift = brush === 'grab' ? Math.ceil(Math.hypot(delta[0], delta[1], delta[2]) / v) + 1 : 2;
    const rLo: [number, number, number] = [Math.max(0, lo[0] - shift), Math.max(0, lo[1] - shift), Math.max(0, lo[2] - shift)];
    const rHi: [number, number, number] = [Math.min(nx - 1, hi[0] + shift), Math.min(ny - 1, hi[1] + shift), Math.min(nz - 1, hi[2] + shift)];
    const region = copyRegion(grid, rLo, rHi);
    for (let k = lo[2]; k <= hi[2]; k++) {
      const pz = grid.origin[2] + k * v;
      for (let j = lo[1]; j <= hi[1]; j++) {
        const py = grid.origin[1] + j * v;
        for (let i = lo[0]; i <= hi[0]; i++) {
          const px = grid.origin[0] + i * v;
          const rel: Vec3 = [px - center[0], py - center[1], pz - center[2]];
          const f = falloff(Math.hypot(rel[0], rel[1], rel[2]));
          if (f <= 0) continue;
          const atIdx = idxOf(i, j, k);
          const free = freeAt(grid, atIdx);
          if (free <= 0) continue;
          let disp: Vec3;
          if (brush === 'grab') {
            const pull = f * strength * free;
            disp = [delta[0] * pull, delta[1] * pull, delta[2] * pull];
          } else if (brush === 'twist') {
            const along = dot(rel, normal);
            const tang: Vec3 = [rel[0] - normal[0] * along, rel[1] - normal[1] * along, rel[2] - normal[2] * along];
            const angle = strength * 0.8 * f * free;
            const c = Math.cos(angle);
            const s = Math.sin(angle);
            const nxv: Vec3 = [
              normal[1] * tang[2] - normal[2] * tang[1],
              normal[2] * tang[0] - normal[0] * tang[2],
              normal[0] * tang[1] - normal[1] * tang[0],
            ];
            const nd = dot(normal, tang) * (1 - c);
            const rotated: Vec3 = [
              tang[0] * c + nxv[0] * s + normal[0] * nd,
              tang[1] * c + nxv[1] * s + normal[1] * nd,
              tang[2] * c + nxv[2] * s + normal[2] * nd,
            ];
            disp = [rotated[0] - tang[0], rotated[1] - tang[1], rotated[2] - tang[2]];
          } else {
            const along = dot(rel, normal);
            const tang: Vec3 = [rel[0] - normal[0] * along, rel[1] - normal[1] * along, rel[2] - normal[2] * along];
            const k2 = strength * 0.45 * f * free;
            disp = [-tang[0] * k2, -tang[1] * k2, -tang[2] * k2];
          }
          const sx = i - disp[0] / v;
          const sy = j - disp[1] / v;
          const sz = k - disp[2] / v;
          if (sx < 0 || sy < 0 || sz < 0 || sx > nx - 1 || sy > ny - 1 || sz > nz - 1) continue;
          const si = Math.min(nx - 2, Math.floor(sx));
          const sj = Math.min(ny - 2, Math.floor(sy));
          const sk = Math.min(nz - 2, Math.floor(sz));
          const fx = sx - si;
          const fy = sy - sj;
          const fz = sz - sk;
          const at = (a: number, b: number, c: number) => regionValue(grid, region, a, b, c);
          const c00 = at(si, sj, sk) * (1 - fx) + at(si + 1, sj, sk) * fx;
          const c10 = at(si, sj + 1, sk) * (1 - fx) + at(si + 1, sj + 1, sk) * fx;
          const c01 = at(si, sj, sk + 1) * (1 - fx) + at(si + 1, sj, sk + 1) * fx;
          const c11 = at(si, sj + 1, sk + 1) * (1 - fx) + at(si + 1, sj + 1, sk + 1) * fx;
          const c0 = c00 * (1 - fy) + c10 * fy;
          const c1 = c01 * (1 - fy) + c11 * fy;
          const next = Math.max(-cap, Math.min(cap, c0 * (1 - fz) + c1 * fz));
          if (Math.abs(next - grid.values[atIdx]) > 1e-6) {
            grid.values[atIdx] = next;
            changed = true;
          }
        }
      }
    }
    return changed;
  }

  if (brush === 'smooth') {
    const region = copyRegion(grid, [lo[0], lo[1], lo[2]], [hi[0], hi[1], hi[2]]);
    const at = (i: number, j: number, k: number) =>
      regionValue(
        grid,
        region,
        Math.min(nx - 1, Math.max(0, i)),
        Math.min(ny - 1, Math.max(0, j)),
        Math.min(nz - 1, Math.max(0, k)),
      );
    for (let k = lo[2]; k <= hi[2]; k++) {
      const pz = grid.origin[2] + k * v;
      for (let j = lo[1]; j <= hi[1]; j++) {
        const py = grid.origin[1] + j * v;
        for (let i = lo[0]; i <= hi[0]; i++) {
          const px = grid.origin[0] + i * v;
          const f = falloff(Math.hypot(px - center[0], py - center[1], pz - center[2]));
          if (f <= 0) continue;
          const atIdx = idxOf(i, j, k);
          const free = freeAt(grid, atIdx);
          if (free <= 0) continue;
          const avg =
            (at(i + 1, j, k) + at(i - 1, j, k) + at(i, j + 1, k) + at(i, j - 1, k) + at(i, j, k + 1) + at(i, j, k - 1)) / 6;
          const old = grid.values[atIdx];
          const next = Math.max(-cap, Math.min(cap, old + (avg - old) * Math.abs(strength) * 0.9 * f * free));
          if (Math.abs(next - old) > 1e-6) {
            grid.values[atIdx] = next;
            changed = true;
          }
        }
      }
    }
    return changed;
  }

  for (let k = lo[2]; k <= hi[2]; k++) {
    const pz = grid.origin[2] + k * v;
    for (let j = lo[1]; j <= hi[1]; j++) {
      const py = grid.origin[1] + j * v;
      for (let i = lo[0]; i <= hi[0]; i++) {
        const px = grid.origin[0] + i * v;
        const rel: Vec3 = [px - center[0], py - center[1], pz - center[2]];
        const f = falloff(Math.hypot(rel[0], rel[1], rel[2]));
        if (f <= 0) continue;
        const atIdx = idxOf(i, j, k);
        const free = freeAt(grid, atIdx);
        if (free <= 0) continue;
        const old = grid.values[atIdx];
        const plane = -dot(rel, normal);
        let next: number;
        if (brush === 'inflate') {
          next = old + strength * 0.55 * v * f * free;
        } else if (brush === 'draw') {
          next = old + strength * 0.9 * v * f * free;
        } else if (brush === 'crease') {
          next = old - strength * 0.9 * v * f * f * free;
        } else if (brush === 'clay') {
          // Press toward the brush plane, then build up a small layer.
          const w = Math.min(1, Math.abs(strength) * 0.75 * f * free);
          next = old + (plane - old) * w + strength * 0.3 * v * f * free;
        } else if (brush === 'scrape') {
          // Cut only the parts that stick out past the tangent plane.
          const w = Math.min(1, Math.abs(strength) * 0.85 * f * free);
          next = old > plane ? old + (plane - old) * w : old;
        } else if (brush === 'texture') {
          const n = noise3(px / Math.max(0.5, v * 1.8), py / Math.max(0.5, v * 1.8), pz / Math.max(0.5, v * 1.8));
          next = old + strength * 0.55 * v * f * free * (n * 0.85 + 0.15);
        } else {
          // Flatten: pull the distance field toward the tangent plane at the brush centre.
          const w = Math.min(1, Math.abs(strength) * 0.8 * f * free);
          next = old + (plane - old) * w;
        }
        next = Math.max(-cap, Math.min(cap, next));
        if (Math.abs(next - old) > 1e-6) {
          grid.values[atIdx] = next;
          changed = true;
        }
      }
    }
  }
  return changed;
}

/** Count samples that are inside the solid. Used in tests and to check that a grid is not empty. */
export function sculptGridInsideCount(grid: SculptGrid): number {
  let n = 0;
  for (let i = 0; i < grid.values.length; i++) if (grid.values[i] > 0) n++;
  return n;
}

/** Number of samples with any mask on them. */
export function sculptMaskedCount(grid: SculptGrid): number {
  let n = 0;
  for (let i = 0; i < grid.mask.length; i++) if (grid.mask[i] > 0.01) n++;
  return n;
}

/** Remove all mask paint. */
export function clearSculptMask(grid: SculptGrid): void {
  grid.mask.fill(0);
}

/** Swap masked and unmasked areas. */
export function invertSculptMask(grid: SculptGrid): void {
  for (let i = 0; i < grid.mask.length; i++) grid.mask[i] = Math.max(0, Math.min(1, 1 - grid.mask[i]));
}

/** Copy a mask from one grid to another grid (used after a voxel remesh). */
export function resampleSculptMask(from: SculptGrid, to: SculptGrid): void {
  const [nx, ny, nz] = from.dims;
  const [tx, ty, tz] = to.dims;
  const sample = (p: Vec3): number => {
    const gx = (p[0] - from.origin[0]) / from.voxel;
    const gy = (p[1] - from.origin[1]) / from.voxel;
    const gz = (p[2] - from.origin[2]) / from.voxel;
    if (gx < 0 || gy < 0 || gz < 0 || gx > nx - 1 || gy > ny - 1 || gz > nz - 1) return 0;
    const i0 = Math.min(nx - 2, Math.max(0, Math.floor(gx)));
    const j0 = Math.min(ny - 2, Math.max(0, Math.floor(gy)));
    const k0 = Math.min(nz - 2, Math.max(0, Math.floor(gz)));
    const fx = gx - i0;
    const fy = gy - j0;
    const fz = gz - k0;
    const at = (i: number, j: number, k: number) => from.mask[(k * ny + j) * nx + i];
    const c00 = at(i0, j0, k0) * (1 - fx) + at(i0 + 1, j0, k0) * fx;
    const c10 = at(i0, j0 + 1, k0) * (1 - fx) + at(i0 + 1, j0 + 1, k0) * fx;
    const c01 = at(i0, j0, k0 + 1) * (1 - fx) + at(i0 + 1, j0, k0 + 1) * fx;
    const c11 = at(i0, j0 + 1, k0 + 1) * (1 - fx) + at(i0 + 1, j0 + 1, k0 + 1) * fx;
    const c0 = c00 * (1 - fy) + c10 * fy;
    const c1 = c01 * (1 - fy) + c11 * fy;
    return c0 * (1 - fz) + c1 * fz;
  };
  let idx = 0;
  for (let k = 0; k < tz; k++) {
    const z = to.origin[2] + k * to.voxel;
    for (let j = 0; j < ty; j++) {
      const y = to.origin[1] + j * to.voxel;
      for (let i = 0; i < tx; i++) {
        to.mask[idx++] = sample([to.origin[0] + i * to.voxel, y, z]);
      }
    }
  }
}

/** Mirror a dab across a plane through center, normal to the chosen axis. */
export function mirrorDab(dab: BrushDab, axis: 0 | 1 | 2, center: Vec3): BrushDab {
  const point = (p: Vec3): Vec3 => {
    const q: Vec3 = [p[0], p[1], p[2]];
    q[axis] = 2 * center[axis] - q[axis];
    return q;
  };
  const vector = (v: Vec3): Vec3 => {
    const q: Vec3 = [v[0], v[1], v[2]];
    q[axis] = -q[axis];
    return q;
  };
  return {
    ...dab,
    center: point(dab.center),
    normal: vector(dab.normal),
    ...(dab.delta ? { delta: vector(dab.delta) } : {}),
  };
}
