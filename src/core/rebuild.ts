// Last way to repair a badly damaged mesh: decide for each place of a fine grid if it is inside the model, then
// build a new closed surface there. Holes, crossing shells and mixed directions do not matter, but details
// smaller than the grid get lost.
import type { Manifold } from 'manifold-3d';
import { trianglesOfManifold } from './direct';
import { getKernel } from './kernel';
import { manifoldFromTriangles } from './stl';

/** Upper limit of grid places. More would take too long. */
const MAX_PLACES = 1_500_000;
/** Finest grid in mm. Finer than a nozzle line gives nothing. */
const FINEST = 0.2;
/** Free places around the model, so the new surface closes. */
const PAD = 3;

export interface RebuildResult {
  manifold: Manifold;
  /** Grid size in mm: details smaller than this are lost. */
  detail: number;
}

/** Squared distance from a point to a triangle (Ericson, Real-Time Collision Detection, 5.1.5). */
function triangleDistance2(t: Float64Array, px: number, py: number, pz: number): number {
  const abx = t[3] - t[0],
    aby = t[4] - t[1],
    abz = t[5] - t[2];
  const acx = t[6] - t[0],
    acy = t[7] - t[1],
    acz = t[8] - t[2];
  const apx = px - t[0],
    apy = py - t[1],
    apz = pz - t[2];
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  const at = (v: number, w: number) => {
    const x = apx - abx * v - acx * w,
      y = apy - aby * v - acy * w,
      z = apz - abz * v - acz * w;
    return x * x + y * y + z * z;
  };
  if (d1 <= 0 && d2 <= 0) return at(0, 0);
  const bpx = px - t[3],
    bpy = py - t[4],
    bpz = pz - t[5];
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return at(1, 0);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(d1 / (d1 - d3), 0);
  const cpx = px - t[6],
    cpy = py - t[7],
    cpz = pz - t[8];
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return at(0, 1);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(0, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return at(1 - w, w);
  }
  const k = 1 / (va + vb + vc);
  return at(vb * k, vc * k);
}

/** Build a new closed solid from any triangles. Null when they enclose nothing, for example a single sheet. */
export function rebuildSolid(positions: Float32Array, shift = 0): RebuildResult | null {
  const count = Math.floor(positions.length / 9);
  if (count < 4) return null;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count * 9; i++) {
    const v = positions[i];
    if (!Number.isFinite(v)) return null;
    if (v < min[i % 3]) min[i % 3] = v;
    if (v > max[i % 3]) max[i % 3] = v;
  }
  const size = [0, 1, 2].map((k) => max[k] - min[k]);
  if (Math.min(...size) <= 1e-6) return null;
  const places = (c: number) => size.map((s) => Math.ceil(s / c) + 2 * PAD + 1);
  let cell = Math.max(FINEST, Math.max(...size) / 250);
  while (places(cell).reduce((a, b) => a * b, 1) > MAX_PLACES) cell *= 1.05;
  const n = places(cell);
  const step = [1, n[0], n[0] * n[1]];
  // A small odd shift keeps the rays off the edges and corners of models with round sizes.
  // Another shift retries the same grid when the first surface pinches at a grid edge.
  const origin = min.map((v, k) => v - (PAD - ((0.0137 * (k + 1) + 0.29 * shift) % 0.97)) * cell);

  // 1. Send rays along each axis. Each ray votes inside or outside for its places; a ray that hits a hole
  // leaves an odd number of crossings and does not vote.
  const votes = new Int8Array(n[0] * n[1] * n[2]);
  for (let a = 0; a < 3; a++) {
    const b = (a + 1) % 3;
    const c = (a + 2) % 3;
    const hits = new Map<number, [number, number][]>();
    for (let t = 0; t < count; t++) {
      const o = t * 9;
      const [ub, uc] = [positions[o + b], positions[o + c]];
      const [vb, vc] = [positions[o + 3 + b], positions[o + 3 + c]];
      const [wb, wc] = [positions[o + 6 + b], positions[o + 6 + c]];
      const area = (vb - ub) * (wc - uc) - (vc - uc) * (wb - ub);
      if (Math.abs(area) < 1e-12) continue;
      const from = (k: number, ...v: number[]) => Math.ceil((Math.min(...v) - origin[k]) / cell);
      const to = (k: number, ...v: number[]) => Math.floor((Math.max(...v) - origin[k]) / cell);
      for (let j = from(c, uc, vc, wc); j <= to(c, uc, vc, wc); j++) {
        const y = origin[c] + j * cell;
        for (let i = from(b, ub, vb, wb); i <= to(b, ub, vb, wb); i++) {
          const x = origin[b] + i * cell;
          const p = ((vb - x) * (wc - y) - (vc - y) * (wb - x)) / area;
          const q = ((wb - x) * (uc - y) - (wc - y) * (ub - x)) / area;
          const r = 1 - p - q;
          if (p < 0 || q < 0 || r < 0) continue;
          const depth = p * positions[o + a] + q * positions[o + 3 + a] + r * positions[o + 6 + a];
          const key = i + j * n[b];
          const hit: [number, number] = [depth, area > 0 ? 1 : -1];
          const list = hits.get(key);
          if (list) list.push(hit);
          else hits.set(key, [hit]);
        }
      }
    }
    // A ray without hits is outside everywhere.
    for (let j = 0; j < n[c]; j++) {
      for (let i = 0; i < n[b]; i++) {
        const list = hits.get(i + j * n[b])?.sort((p, q) => p[0] - q[0]) ?? [];
        if (list.length % 2) continue;
        // Count directions when they make sense, so overlapping shells stay solid. If not, take turns.
        let sum = 0;
        let low = 0;
        let high = 0;
        for (const [, s] of list) {
          sum += s;
          low = Math.min(low, sum);
          high = Math.max(high, sum);
        }
        const directed = sum === 0 && (low === 0 || high === 0);
        let next = 0;
        let wind = 0;
        let at = i * step[b] + j * step[c];
        for (let k = 0; k < n[a]; k++, at += step[a]) {
          const z = origin[a] + k * cell;
          while (next < list.length && list[next][0] <= z) wind += list[next++][1];
          votes[at] += (directed ? wind !== 0 : next % 2 === 1) ? 1 : -1;
        }
      }
    }
  }
  if (!votes.some((v) => v > 0)) return null;

  // Places where the rays disagree follow their neighbors.
  for (let round = 0; round < 3; round++) {
    const before = votes.slice();
    for (let z = 1; z < n[2] - 1; z++)
      for (let y = 1; y < n[1] - 1; y++)
        for (let x = 1, at = 1 + y * step[1] + z * step[2]; x < n[0] - 1; x++, at++) {
          if (Math.abs(before[at]) === 3) continue;
          let sum = before[at];
          for (const o of step) sum += before[at - o] + before[at + o];
          votes[at] = sum > 0 ? 1 : -1;
        }
  }

  // 2. True distance to the old surface near it, so flat faces and sizes stay exact.
  const reach = 2 * cell;
  const distance = new Float32Array(votes.length).fill(reach * reach);
  const tri = new Float64Array(9);
  for (let t = 0; t < count; t++) {
    for (let k = 0; k < 9; k++) tri[k] = positions[t * 9 + k];
    const lo = [0, 1, 2].map((k) => Math.max(0, Math.ceil((Math.min(tri[k], tri[k + 3], tri[k + 6]) - reach - origin[k]) / cell)));
    const hi = [0, 1, 2].map((k) => Math.min(n[k] - 1, Math.floor((Math.max(tri[k], tri[k + 3], tri[k + 6]) + reach - origin[k]) / cell)));
    const nx = (tri[4] - tri[1]) * (tri[8] - tri[2]) - (tri[5] - tri[2]) * (tri[7] - tri[1]);
    const ny = (tri[5] - tri[2]) * (tri[6] - tri[0]) - (tri[3] - tri[0]) * (tri[8] - tri[2]);
    const nz = (tri[3] - tri[0]) * (tri[7] - tri[1]) - (tri[4] - tri[1]) * (tri[6] - tri[0]);
    const limit = reach * Math.hypot(nx, ny, nz);
    for (let z = lo[2]; z <= hi[2]; z++) {
      const pz = origin[2] + z * cell;
      for (let y = lo[1]; y <= hi[1]; y++) {
        const py = origin[1] + y * cell;
        for (let x = lo[0]; x <= hi[0]; x++) {
          const px = origin[0] + x * cell;
          // Far from the plane of the triangle: skip the slow distance.
          if (Math.abs((px - tri[0]) * nx + (py - tri[1]) * ny + (pz - tri[2]) * nz) > limit) continue;
          const at = x + y * step[1] + z * step[2];
          const d = triangleDistance2(tri, px, py, pz);
          if (d < distance[at]) distance[at] = d;
        }
      }
    }
  }
  for (let i = 0; i < votes.length; i++) distance[i] = Math.sqrt(distance[i]) * (votes[i] > 0 ? 1 : -1);

  // 3. New surface where the signed distance is zero.
  const field = (p: readonly number[]): number => {
    const g = [0, 1, 2].map((k) => Math.max(0, Math.min(n[k] - 1.001, (p[k] - origin[k]) / cell)));
    const [x, y, z] = g.map(Math.floor);
    const [fx, fy, fz] = [g[0] - x, g[1] - y, g[2] - z];
    const at = x + y * step[1] + z * step[2];
    const line = (o: number) => distance[o] * (1 - fx) + distance[o + 1] * fx;
    const plane = (o: number) => line(o) * (1 - fy) + line(o + step[1]) * fy;
    return plane(at) * (1 - fz) + plane(at + step[2]) * fz;
  };
  const bounds = {
    min: [0, 1, 2].map((k) => origin[k] + cell) as [number, number, number],
    max: [0, 1, 2].map((k) => origin[k] + (n[k] - 2) * cell) as [number, number, number],
  };
  const raw = getKernel().Manifold.levelSet(field, bounds, cell, 0);
  // Flat areas do not need the triangles of the grid.
  const smooth = raw.simplify(cell / 20);
  raw.delete();
  // Crumbs and bubbles of a few grid places come from damaged spots, not from the model.
  const all = smooth.decompose();
  const crumb = Math.max(cell ** 3 * 30, 0.0002 * Math.max(0, ...all.map((m) => m.volume())));
  // Kept surfaces go back together as they are: a union would fill empty spaces inside the model.
  const kept = all.filter((m) => Math.abs(m.volume()) > crumb).map((m) => trianglesOfManifold(m));
  for (const m of [smooth, ...all]) m.delete();
  const soup = new Float32Array(kept.reduce((sum, t) => sum + t.length, 0));
  let end = 0;
  for (const t of kept) {
    soup.set(t, end);
    end += t.length;
  }
  const manifold = manifoldFromTriangles(soup);
  if (!manifold) return null;
  if (manifold.isEmpty() || manifold.status() !== 'NoError' || manifold.volume() < crumb) {
    manifold.delete();
    return null;
  }
  return { manifold, detail: cell };
}
