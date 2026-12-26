// Sculpt helpers: turn a solid into a voxel distance grid, build the solid back from the grid,
// and move the grid with a few brushes. The grid stores a signed distance: positive is inside.
import type { Manifold } from 'manifold-3d';
import { getKernel } from './kernel';
import type { Vec3 } from './types';

export type SculptBrush = 'grab' | 'inflate' | 'flatten' | 'smooth' | 'pinch';

export const SCULPT_BRUSHES: { id: SculptBrush; label: string }[] = [
  { id: 'grab', label: 'Grab' },
  { id: 'inflate', label: 'Inflate' },
  { id: 'flatten', label: 'Flatten' },
  { id: 'smooth', label: 'Smooth' },
  { id: 'pinch', label: 'Pinch' },
];

/** Largest grid we keep in memory: about 500k cells would be too slow for live sculpting. */
export const SCULPT_MAX_CELLS = 140_000;

export interface SculptGrid {
  /** Number of samples on each axis. */
  dims: [number, number, number];
  /** World position of the first sample (index 0, 0, 0). */
  origin: Vec3;
  /** Distance between samples in mm. */
  voxel: number;
  /** Signed distance at each sample, positive inside. */
  values: Float32Array;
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
  /** Brush strength, 0 to 1. Negative strength flips inflate and pinch. */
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

/** Sample a solid into a voxel grid at the given voxel size (mm). */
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
  if (dims[0] * dims[1] * dims[2] > SCULPT_MAX_CELLS) {
    throw new Error('The voxel size is too small for this model. Use a larger voxel size.');
  }
  const far: Vec3 = [
    origin[0] + dims[0] * voxel + pad * 4,
    origin[1] + dims[1] * voxel + pad * 4,
    origin[2] + dims[2] * voxel + pad * 4,
  ];
  const near: Vec3 = [
    origin[0] - pad * 4,
    origin[1] - pad * 4,
    origin[2] - pad * 4,
  ];
  const span = Math.hypot(far[0] - near[0], far[1] - near[1], far[2] - near[2]);
  const dirs: Vec3[] = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ];
  // A slightly tilted ray for the inside test, so rays do not run along box faces or edges.
  const parityDir = normalize([1, 0.0031, 0.0047]);
  const cap = 4 * voxel;
  const values = new Float32Array(dims[0] * dims[1] * dims[2]);
  const [nx, ny, nz] = dims;
  const rayEnd = (p: Vec3, d: Vec3): Vec3 => [p[0] + d[0] * span, p[1] + d[1] * span, p[2] + d[2] * span];
  let idx = 0;
  for (let k = 0; k < nz; k++) {
    const z = origin[2] + k * voxel;
    for (let j = 0; j < ny; j++) {
      const y = origin[1] + j * voxel;
      for (let i = 0; i < nx; i++) {
        const p: Vec3 = [origin[0] + i * voxel, y, z];
        let inside = false;
        let best = Infinity;
        for (let d = 0; d < dirs.length; d++) {
          const dir = dirs[d];
          const hits = manifold.rayCast(p, rayEnd(p, dir));
          // The kernel reports each hit as a fraction of the ray segment, so scale it to mm.
          if (hits.length > 0 && hits[0].distance * span < best) best = hits[0].distance * span;
          if (d === 0) {
            // Count all hits in both ways along X for the inside test.
            inside = hits.length % 2 === 1;
          }
        }
        // A point is inside when a ray from it crosses the surface an odd number of times.
        const parity = manifold.rayCast(p, rayEnd(p, parityDir));
        if (parity.length % 2 === 1) inside = true;
        const dist = Math.min(best, cap);
        values[idx++] = inside ? dist : -dist;
      }
    }
  }
  return { dims, origin, voxel, values };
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

/**
 * Apply one brush dab to the grid in place. Returns true when the grid changed.
 * Values are clamped to a small band around the surface; far samples only keep their sign.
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

  if (brush === 'grab' || brush === 'pinch') {
    // Warp: move the surface by resampling the old grid at shifted positions.
    const shift = brush === 'grab' ? Math.ceil(Math.hypot(delta[0], delta[1], delta[2]) / v) + 1 : 1;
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
          let disp: Vec3;
          if (brush === 'grab') {
            // Strength scales how far the brush pulls: 1 follows the pointer, below 1 moves less.
            const pull = f * strength;
            disp = [delta[0] * pull, delta[1] * pull, delta[2] * pull];
          } else {
            const along = dot(rel, normal);
            const tang: Vec3 = [rel[0] - normal[0] * along, rel[1] - normal[1] * along, rel[2] - normal[2] * along];
            const k2 = strength * 0.45 * f;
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
          const atIdx = idxOf(i, j, k);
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
          const avg =
            (at(i + 1, j, k) + at(i - 1, j, k) + at(i, j + 1, k) + at(i, j - 1, k) + at(i, j, k + 1) + at(i, j, k - 1)) / 6;
          const atIdx = idxOf(i, j, k);
          const old = grid.values[atIdx];
          const next = Math.max(-cap, Math.min(cap, old + (avg - old) * Math.abs(strength) * 0.9 * f));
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
        const old = grid.values[atIdx];
        let next: number;
        if (brush === 'inflate') {
          next = old + strength * 0.55 * v * f;
        } else {
          // Flatten: pull the distance field toward the tangent plane at the brush centre.
          const plane = -dot(rel, normal);
          const w = Math.min(1, Math.abs(strength) * 0.8 * f);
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
