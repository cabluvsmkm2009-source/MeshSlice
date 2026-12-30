import type { Manifold } from 'manifold-3d';
import { edgeTable, indexTriangles, overlappingBoxes } from './meshIndex';
import { rebuildSolid } from './rebuild';
import { manifoldFromTriangles } from './stl';

export interface RepairInfo {
  manifold: Manifold;
  repaired: boolean;
  holesFilled: number;
  flippedTriangles: number;
  removedTriangles: number;
  selfIntersections: number;
  /** Set when the surface had to be built again: details smaller than this many mm are lost. */
  rebuiltDetail?: number;
  /** Check of the mesh, when nothing had to be changed. */
  report?: MeshReport;
}

interface RepairResult {
  positions: Float32Array;
  holesFilled: number;
  flippedTriangles: number;
  removedTriangles: number;
}

export interface MeshReport {
  /** Valid triangles after bad ones are left out. */
  triangles: number;
  vertices: number;
  /** Edges used by only one triangle. */
  boundaryEdges: number;
  /** Open loops made of boundary edges (one loop per hole). */
  holes: number;
  /** Edges shared by more than two triangles. */
  nonManifoldEdges: number;
  /** Pairs of triangles that pass through each other, not counting triangles that share a vertex. */
  selfIntersections: number;
  duplicateTriangles: number;
  degenerateTriangles: number;
  /** Shared edges where two triangles run the same way (one has the wrong direction). */
  inconsistentEdges: number;
  /** Separate connected pieces. */
  shells: number;
  /** The whole surface faces inward (negative volume). */
  insideOut: boolean;
  /** Closed surface: no open or non-manifold edges and no repeated triangles. */
  watertight: boolean;
  /** No inside-out surface and no triangles with the wrong direction. */
  normalsOk: boolean;
  /** True when the mesh is closed and all normals point out. */
  ok: boolean;
}

/** Short problem list for a mesh check, for example "1 hole (3 open edges), 2 bad triangles". */
export function meshProblemParts(r: MeshReport): string[] {
  const parts: string[] = [];
  const n = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
  if (r.holes > 0) parts.push(`${n(r.holes, 'hole')} (${n(r.boundaryEdges, 'open edge')})`);
  else if (r.boundaryEdges > 0) parts.push(n(r.boundaryEdges, 'open edge'));
  if (r.nonManifoldEdges > 0) parts.push(n(r.nonManifoldEdges, 'non-manifold edge'));
  if (r.selfIntersections > 0) parts.push(n(r.selfIntersections, 'self-intersection'));
  if (r.duplicateTriangles > 0) parts.push(n(r.duplicateTriangles, 'duplicate triangle'));
  if (r.degenerateTriangles > 0 && !r.watertight) parts.push(n(r.degenerateTriangles, 'flat triangle'));
  if (r.inconsistentEdges > 0) parts.push('some triangles have the wrong direction');
  if (r.insideOut) parts.push('the surface is inside out');
  return parts;
}

type V3 = [number, number, number];

function sub3(a: V3, b: V3): V3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross3(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot3(a: V3, b: V3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function vertAt(verts: ArrayLike<number>, id: number): V3 {
  return [verts[id * 3], verts[id * 3 + 1], verts[id * 3 + 2]];
}

/** True when segment p-q crosses triangle a-b-c (including its edges and corners). */
function segTri(p: V3, q: V3, a: V3, b: V3, c: V3): boolean {
  const dir = sub3(q, p);
  const e1 = sub3(b, a);
  const e2 = sub3(c, a);
  const h = cross3(dir, e2);
  const det = dot3(e1, h);
  if (Math.abs(det) < 1e-12) return false;
  const inv = 1 / det;
  const s = sub3(p, a);
  const eps = 1e-9;
  const u = inv * dot3(s, h);
  if (u < -eps || u > 1 + eps) return false;
  const qv = cross3(s, e1);
  const v = inv * dot3(dir, qv);
  if (v < -eps || u + v > 1 + eps) return false;
  const t = inv * dot3(e2, qv);
  return t >= -eps && t <= 1 + eps;
}

/** Overlap test for two triangles in the same plane (separating axis test in 2D). */
function coplanarOverlap(A: V3[], B: V3[], n: V3): boolean {
  const ax = Math.abs(n[0]);
  const ay = Math.abs(n[1]);
  const az = Math.abs(n[2]);
  const drop = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
  const proj = (p: V3): [number, number] => (drop === 0 ? [p[1], p[2]] : drop === 1 ? [p[0], p[2]] : [p[0], p[1]]);
  const a2 = A.map(proj);
  const b2 = B.map(proj);
  const eps = 1e-9;
  const axes: [number, number][] = [];
  for (const poly of [a2, b2]) {
    for (let i = 0; i < 3; i++) {
      const p = poly[i];
      const q = poly[(i + 1) % 3];
      axes.push([-(q[1] - p[1]), q[0] - p[0]]);
    }
  }
  for (const [x, y] of axes) {
    if (Math.hypot(x, y) < 1e-12) continue;
    let minA = Infinity,
      maxA = -Infinity,
      minB = Infinity,
      maxB = -Infinity;
    for (const p of a2) {
      const v = p[0] * x + p[1] * y;
      minA = Math.min(minA, v);
      maxA = Math.max(maxA, v);
    }
    for (const p of b2) {
      const v = p[0] * x + p[1] * y;
      minB = Math.min(minB, v);
      maxB = Math.max(maxB, v);
    }
    if (maxA <= minB + eps || maxB <= minA + eps) return false;
  }
  return true;
}

/** True when two triangles pass through each other. Triangles that only touch at a shared vertex are not tested. */
function triTriIntersect(A: V3[], B: V3[]): boolean {
  const nA = cross3(sub3(A[1], A[0]), sub3(A[2], A[0]));
  const nB = cross3(sub3(B[1], B[0]), sub3(B[2], B[0]));
  const lenA = Math.hypot(nA[0], nA[1], nA[2]);
  const lenB = Math.hypot(nB[0], nB[1], nB[2]);
  if (lenA < 1e-15 || lenB < 1e-15) return false;
  const epsA = 1e-9 * lenA;
  const epsB = 1e-9 * lenB;
  const distA = B.map((p) => dot3(nA, sub3(p, A[0])));
  if ((distA[0] > epsA && distA[1] > epsA && distA[2] > epsA) || (distA[0] < -epsA && distA[1] < -epsA && distA[2] < -epsA)) return false;
  const distB = A.map((p) => dot3(nB, sub3(p, B[0])));
  if ((distB[0] > epsB && distB[1] > epsB && distB[2] > epsB) || (distB[0] < -epsB && distB[1] < -epsB && distB[2] < -epsB)) return false;
  if (Math.abs(distA[0]) <= epsA && Math.abs(distA[1]) <= epsA && Math.abs(distA[2]) <= epsA) {
    return coplanarOverlap(A, B, nA);
  }
  for (let i = 0; i < 3; i++) {
    if (segTri(A[i], A[(i + 1) % 3], B[0], B[1], B[2])) return true;
    if (segTri(B[i], B[(i + 1) % 3], A[0], A[1], A[2])) return true;
  }
  return false;
}

/** Pairs kept for the cleanup of a mesh that passes through itself. */
const MAX_PAIRS = 2000;

/** True when all of triangle b lies on one side of the plane of triangle a. Most neighbors do, so this comes first. */
function apart(verts: ArrayLike<number>, tris: ArrayLike<number>, a: number, b: number): boolean {
  const p = tris[a * 3] * 3,
    q = tris[a * 3 + 1] * 3,
    r = tris[a * 3 + 2] * 3;
  const px = verts[p],
    py = verts[p + 1],
    pz = verts[p + 2];
  const ux = verts[q] - px,
    uy = verts[q + 1] - py,
    uz = verts[q + 2] - pz;
  const vx = verts[r] - px,
    vy = verts[r + 1] - py,
    vz = verts[r + 2] - pz;
  const nx = uy * vz - uz * vy,
    ny = uz * vx - ux * vz,
    nz = ux * vy - uy * vx;
  const eps = 1e-9 * Math.sqrt(nx * nx + ny * ny + nz * nz);
  let above = 0;
  let under = 0;
  for (let k = 0; k < 3; k++) {
    const o = tris[b * 3 + k] * 3;
    const d = nx * (verts[o] - px) + ny * (verts[o + 1] - py) + nz * (verts[o + 2] - pz);
    if (d > eps) above++;
    else if (d < -eps) under++;
  }
  return above === 3 || under === 3;
}

/** Count intersecting triangle pairs, and keep up to 2000 pairs for cleanup, in order along X. */
function findSelfIntersections(verts: ArrayLike<number>, tris: ArrayLike<number>): { count: number; pairs: [number, number][] } {
  let count = 0;
  let pairs: [number, number][] = [];
  const low = (t: number) => Math.min(verts[tris[t * 3] * 3], verts[tris[t * 3 + 1] * 3], verts[tris[t * 3 + 2] * 3]);
  const byX = (a: number, b: number) => low(a) - low(b) || a - b;
  const firstPairs = () => pairs.sort((a, b) => byX(a[0], b[0]) || byX(a[1], b[1])).slice(0, MAX_PAIRS);
  overlappingBoxes(verts, tris, (a, b) => {
    const a0 = tris[a * 3],
      a1 = tris[a * 3 + 1],
      a2 = tris[a * 3 + 2];
    const b0 = tris[b * 3],
      b1 = tris[b * 3 + 1],
      b2 = tris[b * 3 + 2];
    if (a0 === b0 || a0 === b1 || a0 === b2 || a1 === b0 || a1 === b1 || a1 === b2 || a2 === b0 || a2 === b1 || a2 === b2) return;
    if (apart(verts, tris, a, b) || apart(verts, tris, b, a)) return;
    const [i, j] = byX(a, b) > 0 ? [a, b] : [b, a];
    const corners = (t: number) => [vertAt(verts, tris[t * 3]), vertAt(verts, tris[t * 3 + 1]), vertAt(verts, tris[t * 3 + 2])];
    if (!triTriIntersect(corners(i), corners(j))) return;
    count++;
    pairs.push([i, j]);
    if (pairs.length >= 100 * MAX_PAIRS) pairs = firstPairs();
  });
  return { count, pairs: firstPairs() };
}

/**
 * Check a triangle soup (9 numbers per triangle): holes, non-manifold edges,
 * bad or duplicate triangles, self-intersections, the winding and separate pieces.
 */
export function analyzeMesh(positions: Float32Array): MeshReport {
  const empty = (): MeshReport => ({
    triangles: 0,
    vertices: 0,
    boundaryEdges: 0,
    holes: 0,
    nonManifoldEdges: 0,
    selfIntersections: 0,
    duplicateTriangles: 0,
    degenerateTriangles: 0,
    inconsistentEdges: 0,
    shells: 0,
    insideOut: false,
    watertight: false,
    normalsOk: false,
    ok: false,
  });
  if (positions.length < 9 || positions.length % 9 !== 0) return empty();
  const { verts, tris, duplicates: duplicateTriangles, degenerate: degenerateTriangles } = indexTriangles(positions);
  const triCount = tris.length / 3;
  if (triCount === 0) return empty();
  let volume6 = 0;
  for (let t = 0; t < triCount; t++) {
    const a = tris[t * 3] * 3,
      b = tris[t * 3 + 1] * 3,
      c = tris[t * 3 + 2] * 3;
    const bx = verts[b],
      by = verts[b + 1],
      bz = verts[b + 2];
    const cx = verts[c],
      cy = verts[c + 1],
      cz = verts[c + 2];
    volume6 += verts[a] * (by * cz - bz * cy) + verts[a + 1] * (bz * cx - bx * cz) + verts[a + 2] * (bx * cy - by * cx);
  }

  const parent = new Int32Array(triCount);
  for (let i = 0; i < triCount; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const edges = edgeTable(tris);
  const sideEnd = (side: number) => tris[side % 3 === 2 ? side - 2 : side + 1];
  let inconsistentEdges = 0;
  for (let side = 0; side < tris.length; side++) {
    const e = edges.sides[side];
    const first = edges.first[e];
    if (first === side) continue;
    if (edges.uses[e] === 2 && tris[first] === tris[side]) inconsistentEdges++;
    const ra = find(Math.floor(first / 3));
    const rb = find(Math.floor(side / 3));
    if (ra !== rb) parent[ra] = rb;
  }
  const boundary: [number, number][] = [];
  let nonManifoldEdges = 0;
  for (let e = 0; e < edges.count; e++) {
    if (edges.uses[e] === 1) boundary.push([tris[edges.first[e]], sideEnd(edges.first[e])]);
    else if (edges.uses[e] > 2) nonManifoldEdges++;
  }
  const boundaryEdges = boundary.length;

  // Boundary edges chained into loops: one loop per hole. A broken chain still counts as one hole.
  const out = new Map<number, number[]>();
  boundary.forEach((e, i) => {
    const list = out.get(e[0]);
    if (list) list.push(i);
    else out.set(e[0], [i]);
  });
  const used = new Uint8Array(boundary.length);
  let holes = 0;
  for (let i = 0; i < boundary.length; i++) {
    if (used[i]) continue;
    holes++;
    used[i] = 1;
    const start = boundary[i][0];
    let next = boundary[i][1];
    for (let guard = 0; next !== start && guard <= boundary.length; guard++) {
      const opts = out.get(next);
      const nxt = opts?.find((j) => !used[j]);
      if (nxt === undefined) break;
      used[nxt] = 1;
      next = boundary[nxt][1];
    }
  }

  let shells = 0;
  for (let i = 0; i < triCount; i++) if (find(i) === i) shells++;

  const selfIntersections = findSelfIntersections(verts, tris).count;
  const insideOut = volume6 < -1e-9;
  // A flat triangle in a closed surface has no area, so nothing is missing without it. Very detailed models have
  // some where corners are closer than the grid.
  const watertight = boundaryEdges === 0 && nonManifoldEdges === 0 && duplicateTriangles === 0;
  const normalsOk = !insideOut && inconsistentEdges === 0;
  return {
    triangles: triCount,
    vertices: verts.length / 3,
    boundaryEdges,
    holes,
    nonManifoldEdges,
    selfIntersections,
    duplicateTriangles,
    degenerateTriangles,
    inconsistentEdges,
    shells,
    insideOut,
    watertight,
    normalsOk,
    ok: watertight && normalsOk && selfIntersections === 0,
  };
}

/** Slice-stopping messages for a mesh report. Empty when the mesh is good. */
export function meshIssueText(name: string, r: MeshReport): string[] {
  if (r.triangles === 0) return [`${name} has no triangles to slice.`];
  const parts = meshProblemParts(r);
  if (parts.length === 0) return [];
  const head = r.watertight ? `${name} has surface problems` : `${name} is not watertight`;
  return [`${head} (${parts.join(', ')}). Use Repair to fix the mesh before slicing.`];
}

/** Slice-stopping messages for a mesh that is not closed or has wrong normals. Empty when the mesh is good. */
export function meshIssues(name: string, positions: Float32Array): string[] {
  return meshIssueText(name, analyzeMesh(positions));
}

type Pt2 = [number, number];

function cross2(a: Pt2, b: Pt2, c: Pt2): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function pointInTri2(p: Pt2, a: Pt2, b: Pt2, c: Pt2, sign: number): boolean {
  return cross2(a, b, p) * sign >= -1e-10 && cross2(b, c, p) * sign >= -1e-10 && cross2(c, a, p) * sign >= -1e-10;
}

/**
 * Close one boundary loop with triangles that follow its outline (ear clipping in the loop plane).
 * Triangles are turned to face opposite to the boundary edges. Returns null if the loop cannot be
 * triangulated; the caller then uses a simple fan to the loop centre.
 */
function triangulateHole(loop: [number, number][], verts: number[]): [number, number, number][] | null {
  const n = loop.length;
  if (n < 3) return null;
  const ids = loop.map(([u]) => u);
  // Newell normal of the loop polygon.
  let nx = 0,
    ny = 0,
    nz = 0;
  for (let i = 0; i < n; i++) {
    const ida = ids[i];
    const idb = ids[(i + 1) % n];
    const ax = verts[ida * 3],
      ay = verts[ida * 3 + 1],
      az = verts[ida * 3 + 2];
    const bx = verts[idb * 3],
      by = verts[idb * 3 + 1],
      bz = verts[idb * 3 + 2];
    nx += (ay - by) * (az + bz);
    ny += (az - bz) * (ax + bx);
    nz += (ax - bx) * (ay + by);
  }
  const nlen = Math.hypot(nx, ny, nz);
  if (nlen < 1e-12) return null;
  nx /= nlen;
  ny /= nlen;
  nz /= nlen;
  // Build in-plane axes e1, e2 with e1 x e2 = normal.
  const hx = Math.abs(nz) < 0.9 ? 0 : 1;
  const hy = 0;
  const hz = Math.abs(nz) < 0.9 ? 1 : 0;
  let e1x = hy * nz - hz * ny;
  let e1y = hz * nx - hx * nz;
  let e1z = hx * ny - hy * nx;
  const e1len = Math.hypot(e1x, e1y, e1z);
  if (e1len < 1e-12) return null;
  e1x /= e1len;
  e1y /= e1len;
  e1z /= e1len;
  const e2x = ny * e1z - nz * e1y;
  const e2y = nz * e1x - nx * e1z;
  const e2z = nx * e1y - ny * e1x;
  const pts: Pt2[] = ids.map((id) => {
    const x = verts[id * 3],
      y = verts[id * 3 + 1],
      z = verts[id * 3 + 2];
    return [x * e1x + y * e1y + z * e1z, x * e2x + y * e2y + z * e2z];
  });
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i],
      b = pts[(i + 1) % n];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  if (Math.abs(area2) < 1e-12) return null;
  const sign = area2 > 0 ? 1 : -1;
  const remaining = ids.map((_, i) => i);
  const raw: [number, number, number][] = [];
  let guard = 0;
  while (remaining.length > 3 && guard++ < n * n) {
    let clipped = false;
    const m = remaining.length;
    for (let i = 0; i < m; i++) {
      const ia = remaining[(i - 1 + m) % m];
      const ib = remaining[i];
      const ic = remaining[(i + 1) % m];
      const a = pts[ia],
        b = pts[ib],
        c = pts[ic];
      if (cross2(a, b, c) * sign <= 1e-12) continue;
      let contains = false;
      for (const j of remaining) {
        if (j === ia || j === ib || j === ic) continue;
        if (pointInTri2(pts[j], a, b, c, sign)) {
          contains = true;
          break;
        }
      }
      if (contains) continue;
      raw.push([ids[ia], ids[ib], ids[ic]]);
      remaining.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) return null;
  }
  if (remaining.length === 3) raw.push([ids[remaining[0]], ids[remaining[1]], ids[remaining[2]]]);
  // Turn each triangle around so its edge runs opposite to the boundary edge.
  return raw.map(([a, b, c]) => [c, b, a] as [number, number, number]);
}

/**
 * Repair a triangle soup so it can become a closed solid:
 * merge equal vertices, drop bad triangles, fix non-manifold edges by keeping the best pair of
 * triangles, make the winding consistent, and close each open boundary loop (ear clipping,
 * with a fan to the loop centre as fallback). Self-intersecting shells are not cleaned.
 * Returns null when the mesh cannot be repaired.
 */
export function repairTriangleSoup(positions: Float32Array): RepairResult | null {
  if (positions.length < 9 || positions.length % 9 !== 0) return null;
  // Triangles with merged vertices, without flat triangles and copies.
  const soup = indexTriangles(positions);
  const verts = Array.from(soup.verts);
  const tris: [number, number, number][] = [];
  for (let t = 0; t < soup.tris.length; t += 3) tris.push([soup.tris[t], soup.tris[t + 1], soup.tris[t + 2]]);
  let removedTriangles = soup.duplicates + soup.degenerate;
  if (tris.length < 4) return null;

  interface EdgeUse {
    u: number; // smaller vertex id
    v: number; // larger vertex id
    tri: number;
    sign: number; // +1 when the base triangle goes u -> v, -1 for v -> u
  }
  const edgeKey = (u: number, v: number) => (u < v ? u * 4294967296 + v : v * 4294967296 + u);
  const buildEdges = () => {
    const map = new Map<number, EdgeUse[]>();
    for (let t = 0; t < tris.length; t++) {
      const [a, b, c] = tris[t];
      for (const [p, q] of [
        [a, b],
        [b, c],
        [c, a],
      ] as const) {
        const key = edgeKey(p, q);
        const list = map.get(key) ?? [];
        list.push({ u: Math.min(p, q), v: Math.max(p, q), tri: t, sign: p < q ? 1 : -1 });
        map.set(key, list);
      }
    }
    return map;
  };
  let edges = buildEdges();

  // Non-manifold edges (more than two triangles): keep the pair with opposite edge directions
  // and the most opposite normals, and drop the other triangles on that edge. The holes this
  // leaves are closed below.
  if ([...edges.values()].some((list) => list.length > 2)) {
    const normals: [number, number, number][] = tris.map(([a, b, c]) => {
      const ax = verts[a * 3],
        ay = verts[a * 3 + 1],
        az = verts[a * 3 + 2];
      const ux = verts[b * 3] - ax,
        uy = verts[b * 3 + 1] - ay,
        uz = verts[b * 3 + 2] - az;
      const vx = verts[c * 3] - ax,
        vy = verts[c * 3 + 1] - ay,
        vz = verts[c * 3 + 2] - az;
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      return [nx / len, ny / len, nz / len];
    });
    const drop = new Set<number>();
    for (const list of edges.values()) {
      if (list.length <= 2) continue;
      let keepA = 0;
      let keepB = 1;
      let best = -Infinity;
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const na = normals[list[i].tri];
          const nb = normals[list[j].tri];
          const dot = na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2];
          const score = (list[i].sign !== list[j].sign ? 2 : 0) - dot;
          if (score > best) {
            best = score;
            keepA = i;
            keepB = j;
          }
        }
      }
      for (let i = 0; i < list.length; i++) {
        if (i !== keepA && i !== keepB) drop.add(list[i].tri);
      }
    }
    if (drop.size === 0) return null;
    // In place: a detailed model has too many triangles to pass to one push call.
    let kept = 0;
    for (let t = 0; t < tris.length; t++) if (!drop.has(t)) tris[kept++] = tris[t];
    removedTriangles += tris.length - kept;
    tris.length = kept;
    if (tris.length < 4) return null;
    edges = buildEdges();
  }

  // Consistent winding: neighbors must use a shared edge in opposite directions.
  const flip: (boolean | undefined)[] = new Array<boolean | undefined>(tris.length).fill(undefined);
  const queue: number[] = [];
  for (let start = 0; start < tris.length; start++) {
    if (flip[start] !== undefined) continue;
    flip[start] = false;
    queue.push(start);
    while (queue.length) {
      const t = queue.pop() as number;
      const ft = flip[t] as boolean;
      const tri = tris[t];
      const ts = ft ? [tri[1], tri[0], tri[2]] : tri;
      const directed: [number, number][] = [
        [ts[0], ts[1]],
        [ts[1], ts[2]],
        [ts[2], ts[0]],
      ];
      for (const [p, q] of directed) {
        const list = edges.get(edgeKey(p, q));
        if (!list || list.length !== 2) continue;
        const other = list[0].tri === t ? list[1] : list[0];
        const signT = p < q ? 1 : -1;
        const needFlip = other.sign !== -signT;
        if (flip[other.tri] === undefined) {
          flip[other.tri] = needFlip;
          queue.push(other.tri);
        } else if (flip[other.tri] !== needFlip) {
          return null; // non-orientable surface: cannot repair
        }
      }
    }
  }
  let flippedTriangles = 0;
  const oriented: [number, number, number][] = tris.map((tri, t) => {
    if (flip[t]) {
      flippedTriangles++;
      return [tri[1], tri[0], tri[2]];
    }
    return tri;
  });

  // Boundary edges: an edge used by only one triangle. Its direction follows the oriented triangle.
  const boundary: [number, number][] = [];
  for (const list of edges.values()) {
    if (list.length !== 1) continue;
    const e = list[0];
    const f = flip[e.tri] === true;
    const baseDir: [number, number] = e.sign > 0 ? [e.u, e.v] : [e.v, e.u];
    boundary.push(f ? [baseDir[1], baseDir[0]] : baseDir);
  }

  // Chain boundary edges into loops. Each loop is closed by ear clipping, or by a fan to its centre.
  const out = new Map<number, number[]>();
  for (let i = 0; i < boundary.length; i++) {
    const list = out.get(boundary[i][0]) ?? [];
    list.push(i);
    out.set(boundary[i][0], list);
  }
  const used = new Array<boolean>(boundary.length).fill(false);
  const holes: [number, number][][] = [];
  for (let i = 0; i < boundary.length; i++) {
    if (used[i]) continue;
    // Walk along open edges. Coming back to a vertex of the walk closes one hole, so holes that touch in one
    // corner are closed separately.
    const walk: [number, number][] = [];
    let cur: number | undefined = i;
    while (cur !== undefined) {
      used[cur] = true;
      walk.push(boundary[cur]);
      const nextVertex: number = boundary[cur][1];
      const start = walk.findIndex((e) => e[0] === nextVertex);
      if (start >= 0) {
        const loop = walk.splice(start);
        if (loop.length < 3) return null;
        holes.push(loop);
        if (walk.length === 0) break;
      }
      cur = out.get(nextVertex)?.find((j) => !used[j]);
    }
    if (walk.length > 0) return null;
  }

  const fixed: [number, number, number][] = [...oriented];
  for (const loop of holes) {
    const ear = triangulateHole(loop, verts);
    if (ear) {
      fixed.push(...ear);
      continue;
    }
    // Fallback for a loop that cannot be triangulated in its plane: fan to the loop centre.
    let cx = 0,
      cy = 0,
      cz = 0;
    for (const [u] of loop) {
      cx += verts[u * 3];
      cy += verts[u * 3 + 1];
      cz += verts[u * 3 + 2];
    }
    cx /= loop.length;
    cy /= loop.length;
    cz /= loop.length;
    const centre = verts.length / 3;
    verts.push(cx, cy, cz);
    for (const [u, v] of loop) fixed.push([v, u, centre]);
  }

  const outPositions = new Float32Array(fixed.length * 9);
  let o = 0;
  for (const [a, b, c] of fixed) {
    for (const v of [a, b, c]) {
      outPositions[o++] = verts[v * 3];
      outPositions[o++] = verts[v * 3 + 1];
      outPositions[o++] = verts[v * 3 + 2];
    }
  }
  return { positions: outPositions, holesFilled: holes.length, flippedTriangles, removedTriangles };
}

/** Reverse the winding of every triangle (turns an inside-out mesh outward). */
export function reverseTriangleSoup(positions: Float32Array): Float32Array {
  const out = new Float32Array(positions.length);
  for (let o = 0; o < positions.length; o += 9) {
    out.set(positions.subarray(o, o + 3), o);
    out.set(positions.subarray(o + 6, o + 9), o + 3);
    out.set(positions.subarray(o + 3, o + 6), o + 6);
  }
  return out;
}

function manifoldSoup(m: Manifold): Float32Array {
  const mesh = m.getMesh();
  const out = new Float32Array(mesh.triVerts.length * 3);
  for (let t = 0; t < mesh.triVerts.length; t++) {
    const v = mesh.triVerts[t];
    out[t * 3] = mesh.vertProperties[v * mesh.numProp];
    out[t * 3 + 1] = mesh.vertProperties[v * mesh.numProp + 1];
    out[t * 3 + 2] = mesh.vertProperties[v * mesh.numProp + 2];
  }
  return out;
}

interface CleanupResult {
  manifold: Manifold;
  holesFilled: number;
  flippedTriangles: number;
  removedTriangles: number;
}

/**
 * Remove self-intersections:
 * 1. Each connected shell is cleaned by itself (dropping the smaller triangle of an intersecting
 *    pair and closing the holes).
 * 2. The shells are then merged with a solid union. This removes overlaps where separate shells
 *    pass through each other.
 * Returns null when a clean closed solid cannot be made.
 */
function cleanupSelfIntersections(positions: Float32Array): CleanupResult | null {
  const { verts, tris: corners, duplicates, degenerate } = indexTriangles(positions);
  const tris: [number, number, number][] = [];
  for (let t = 0; t < corners.length; t += 3) tris.push([corners[t], corners[t + 1], corners[t + 2]]);
  let removedTriangles = duplicates + degenerate;
  let holesFilled = 0;
  let flippedTriangles = 0;
  if (tris.length < 4) return null;

  // Connected shells (triangles joined through shared edges).
  const parent = new Int32Array(tris.length);
  for (let i = 0; i < tris.length; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };
  const edges = edgeTable(corners);
  for (let side = 0; side < corners.length; side++) union(Math.floor(side / 3), Math.floor(edges.first[edges.sides[side]] / 3));
  const comps = new Map<number, number[]>();
  for (let t = 0; t < tris.length; t++) {
    const r = find(t);
    const list = comps.get(r);
    if (list) list.push(t);
    else comps.set(r, [t]);
  }

  const manifolds: Manifold[] = [];
  const dropAll = () => {
    for (const m of manifolds) m.delete();
  };
  const triArea2 = (flat: number[], t: number): number => {
    const A = vertAt(verts, flat[t * 3]);
    const B = vertAt(verts, flat[t * 3 + 1]);
    const C = vertAt(verts, flat[t * 3 + 2]);
    const n = cross3(sub3(B, A), sub3(C, A));
    return dot3(n, n);
  };

  for (const comp of comps.values()) {
    let flat: number[] = [];
    for (const t of comp) flat.push(tris[t][0], tris[t][1], tris[t][2]);
    const { pairs } = findSelfIntersections(verts, flat);
    if (pairs.length) {
      // Drop the smaller triangle of each intersecting pair and close the holes.
      const drop = new Set<number>();
      for (const [i, j] of pairs) drop.add(triArea2(flat, i) <= triArea2(flat, j) ? i : j);
      const kept: number[] = [];
      for (let t = 0; t < flat.length / 3; t++) {
        if (!drop.has(t)) kept.push(flat[t * 3], flat[t * 3 + 1], flat[t * 3 + 2]);
      }
      removedTriangles += flat.length / 3 - kept.length / 3;
      flat = kept;
      if (flat.length < 12) {
        dropAll();
        return null;
      }
    }
    let soup: Float32Array = new Float32Array((flat.length / 3) * 9);
    let o = 0;
    for (const v of flat) {
      soup[o++] = verts[v * 3];
      soup[o++] = verts[v * 3 + 1];
      soup[o++] = verts[v * 3 + 2];
    }
    if (pairs.length) {
      const fixed = repairTriangleSoup(soup);
      if (!fixed) {
        dropAll();
        return null;
      }
      holesFilled += fixed.holesFilled;
      flippedTriangles += fixed.flippedTriangles;
      removedTriangles += fixed.removedTriangles;
      soup = fixed.positions;
    }
    let m = manifoldFromTriangles(soup);
    if (!m) {
      const fixed = repairTriangleSoup(soup);
      if (!fixed) {
        dropAll();
        return null;
      }
      holesFilled += fixed.holesFilled;
      flippedTriangles += fixed.flippedTriangles;
      removedTriangles += fixed.removedTriangles;
      soup = fixed.positions;
      m = manifoldFromTriangles(soup);
    }
    if (m && m.volume() < 0) {
      m.delete();
      m = manifoldFromTriangles(reverseTriangleSoup(soup));
      if (m && m.volume() >= 0) flippedTriangles += Math.floor(soup.length / 9);
      else {
        m?.delete();
        m = null;
      }
    }
    if (!m || m.status() !== 'NoError' || m.isEmpty() || m.volume() < 0) {
      m?.delete();
      dropAll();
      return null;
    }
    manifolds.push(m);
  }

  let acc = manifolds[0];
  for (let k = 1; k < manifolds.length; k++) {
    const next = manifolds[k];
    const merged = acc.add(next);
    acc.delete();
    next.delete();
    acc = merged;
  }
  if (acc.status() !== 'NoError' || acc.isEmpty() || acc.volume() < 0) {
    acc.delete();
    return null;
  }
  // The result must be clean: no self-intersections and no open or bad triangles.
  const check = analyzeMesh(manifoldSoup(acc));
  if (!check.ok || check.selfIntersections > 0) {
    acc.delete();
    return null;
  }
  return { manifold: acc, holesFilled, flippedTriangles, removedTriangles };
}

/**
 * Join corners that almost meet and split sides that have a corner of a neighbor on them. Files from some
 * programs have such fine cracks all over, and they look like hundreds of holes.
 */
export function weldSoup(positions: Float32Array, reach: number): Float32Array {
  const cells = new Map<string, number[]>();
  const verts: V3[] = [];
  const cellOf = (v: number) => Math.floor(v / reach);
  const nearby = (p: V3): number[] => {
    const out: number[] = [];
    const [x, y, z] = p.map(cellOf);
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) out.push(...(cells.get(`${x + i},${y + j},${z + k}`) ?? []));
    return out;
  };
  const distance = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const vertexOf = (p: V3): number => {
    let best = -1;
    let bestDistance = reach;
    for (const id of nearby(p)) {
      const d = distance(verts[id], p);
      if (d <= bestDistance) [best, bestDistance] = [id, d];
    }
    if (best >= 0) return best;
    const key = p.map(cellOf).join();
    cells.set(key, [...(cells.get(key) ?? []), verts.length]);
    return verts.push(p) - 1;
  };
  const tris: [number, number, number][] = [];
  for (let o = 0; o < positions.length; o += 9) {
    const [a, b, c] = [0, 3, 6].map((k) => vertexOf([positions[o + k], positions[o + k + 1], positions[o + k + 2]]));
    if (a !== b && b !== c && c !== a) tris.push([a, b, c]);
  }

  const uses = new Map<string, number>();
  const edge = (a: number, b: number) => (a < b ? `${a}_${b}` : `${b}_${a}`);
  for (const t of tris) for (let k = 0; k < 3; k++) uses.set(edge(t[k], t[(k + 1) % 3]), (uses.get(edge(t[k], t[(k + 1) % 3])) ?? 0) + 1);
  const isOpen = (a: number, b: number) => uses.get(edge(a, b)) === 1;
  const rim = new Set<number>();
  for (const t of tris) for (let k = 0; k < 3; k++) if (isOpen(t[k], t[(k + 1) % 3])) rim.add(t[k]).add(t[(k + 1) % 3]);
  // Sides are compared with every open corner. A mesh with more open corners than this is not just cracked.
  const corners = rim.size <= 5000 ? [...rim] : [];
  /** Open corner on the side from a to b, but not at its ends. */
  const cornerOn = (a: number, b: number): number | undefined => {
    const [p, q] = [verts[a], verts[b]];
    const d = sub3(q, p);
    const l2 = dot3(d, d);
    return corners.find((id) => {
      if (id === a || id === b) return false;
      const t = dot3(sub3(verts[id], p), d) / l2;
      return t > 0 && t < 1 && distance(verts[id], [p[0] + d[0] * t, p[1] + d[1] * t, p[2] + d[2] * t]) <= reach;
    });
  };
  const out: number[] = [];
  const work = tris.map((t) => ({ t, open: [0, 1, 2].map((k) => isOpen(t[k], t[(k + 1) % 3])) }));
  while (work.length) {
    const { t, open } = work.pop()!;
    let split = false;
    for (let k = 0; k < 3 && !split; k++) {
      if (!open[k]) continue;
      const [a, b, c] = [t[k], t[(k + 1) % 3], t[(k + 2) % 3]];
      const m = cornerOn(a, b);
      if (m === undefined || m === c) continue;
      work.push({ t: [a, m, c], open: [true, false, open[(k + 2) % 3]] }, { t: [m, b, c], open: [true, open[(k + 1) % 3], false] });
      split = true;
    }
    if (!split) for (const id of t) out.push(...verts[id]);
  }
  return new Float32Array(out);
}

/**
 * Turn triangle soup into a closed solid. If the mesh is not closed, try to repair it, from the most exact way
 * to the roughest: close holes, then join fine cracks first, then build a new surface.
 * Returns null when the triangles do not enclose anything.
 */
export function solidFromTriangles(positions: Float32Array): RepairInfo | null {
  const direct = closeSolid(positions);
  if (direct) return direct;
  for (const reach of [0.01, 0.05]) {
    const welded = closeSolid(weldSoup(positions, reach));
    if (welded) return { ...welded, repaired: true };
  }
  const rebuilt = rebuildSolid(positions);
  if (!rebuilt) return null;
  return {
    manifold: rebuilt.manifold,
    repaired: true,
    holesFilled: 0,
    flippedTriangles: 0,
    removedTriangles: 0,
    selfIntersections: 0,
    rebuiltDetail: rebuilt.detail,
  };
}

function closeSolid(positions: Float32Array): RepairInfo | null {
  const triCount = Math.floor(positions.length / 9);
  const report = analyzeMesh(positions);
  if (report.triangles === 0) return null;
  if (report.selfIntersections > 0) {
    const cleaned = cleanupSelfIntersections(positions);
    if (!cleaned) return null;
    return {
      manifold: cleaned.manifold,
      repaired: true,
      holesFilled: cleaned.holesFilled,
      flippedTriangles: cleaned.flippedTriangles,
      removedTriangles: cleaned.removedTriangles,
      selfIntersections: report.selfIntersections,
    };
  }
  const direct = manifoldFromTriangles(positions);
  if (direct) {
    if (direct.volume() >= 0) {
      return { manifold: direct, repaired: false, holesFilled: 0, flippedTriangles: 0, removedTriangles: 0, selfIntersections: 0, report };
    }
    // Inside-out mesh: turn all triangles around.
    direct.delete();
    const flipped = manifoldFromTriangles(reverseTriangleSoup(positions));
    if (flipped && flipped.volume() >= 0) {
      return {
        manifold: flipped,
        repaired: true,
        holesFilled: 0,
        flippedTriangles: triCount,
        removedTriangles: 0,
        selfIntersections: 0,
      };
    }
    flipped?.delete();
  }
  const fixed = repairTriangleSoup(positions);
  if (!fixed) return null;
  let manifold = manifoldFromTriangles(fixed.positions);
  let extraFlipped = 0;
  if (manifold && manifold.volume() < 0) {
    manifold.delete();
    manifold = manifoldFromTriangles(reverseTriangleSoup(fixed.positions));
    extraFlipped = Math.floor(fixed.positions.length / 9);
  }
  if (!manifold || manifold.volume() < 0) {
    manifold?.delete();
    return null;
  }
  const flippedTriangles = fixed.flippedTriangles + extraFlipped;
  const repaired = fixed.holesFilled > 0 || flippedTriangles > 0 || fixed.removedTriangles > 0;
  return {
    manifold,
    repaired,
    holesFilled: fixed.holesFilled,
    flippedTriangles,
    removedTriangles: fixed.removedTriangles,
    selfIntersections: 0,
  };
}
