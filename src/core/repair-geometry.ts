import { overlappingBoxes } from './meshIndex';
import type { Pt2, V3 } from './repair-types';

export function sub3(a: V3, b: V3): V3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function cross3(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function dot3(a: V3, b: V3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function vertAt(verts: ArrayLike<number>, id: number): V3 {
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
export function findSelfIntersections(verts: ArrayLike<number>, tris: ArrayLike<number>): { count: number; pairs: [number, number][] } {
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
export function triangulateHole(loop: [number, number][], verts: number[]): [number, number, number][] | null {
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
