// Direct modeling on meshes: find flat faces and sharp edges, extrude a face,
// and chamfer or round one straight edge with Manifold booleans.
import type { Manifold } from 'manifold-3d';
import type { Vec3 } from './types';

/** One straight sharp edge of a mesh, in world coordinates. */
export interface SharpEdge {
  /** End points of the merged straight edge. */
  a: Vec3;
  b: Vec3;
  length: number;
  /** Outward normals of the two flat faces that meet at the edge. */
  n1: Vec3;
  n2: Vec3;
  /** Directions in each face, from the edge into the face. */
  e1: Vec3;
  e2: Vec3;
  /** True for an outer edge (the two faces form an angle under 180 degrees). */
  convex: boolean;
}

export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: Vec3): Vec3 => {
  const l = norm(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};

/** All triangles of a Manifold as a flat list (9 numbers per triangle), in mesh order. */
export function trianglesOfManifold(m: Manifold): Float32Array {
  const mesh = m.getMesh();
  const np = mesh.numProp;
  const vp = mesh.vertProperties;
  const tv = mesh.triVerts;
  const out = new Float32Array(tv.length * 3);
  for (let i = 0; i < tv.length; i++) {
    const v = tv[i] * np;
    out[i * 3] = vp[v];
    out[i * 3 + 1] = vp[v + 1];
    out[i * 3 + 2] = vp[v + 2];
  }
  return out;
}

/** Unit normal and total area of a flat triangle face (9 numbers per triangle). */
export function faceSummary(tris: ArrayLike<number>): { normal: Vec3; area: number } | null {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  let area = 0;
  let first: Vec3 | null = null;
  for (let o = 0; o + 8 < tris.length; o += 9) {
    const a: Vec3 = [tris[o], tris[o + 1], tris[o + 2]];
    const b: Vec3 = [tris[o + 3], tris[o + 4], tris[o + 5]];
    const c: Vec3 = [tris[o + 6], tris[o + 7], tris[o + 8]];
    const cr = cross(sub(b, a), sub(c, a));
    const l = norm(cr);
    if (l < 1e-12) continue;
    if (!first) first = scale(cr, 1 / l);
    nx += cr[0] / 2;
    ny += cr[1] / 2;
    nz += cr[2] / 2;
    area += l / 2;
  }
  if (!first || area <= 0) return null;
  const nl = Math.hypot(nx, ny, nz);
  let normal: Vec3 = nl > 1e-12 ? [nx / nl, ny / nl, nz / nl] : first;
  if (dot(normal, first) < 0) normal = scale(normal, -1);
  return { normal, area };
}

const Q = 1000; // Vertex keys at 0.001 mm.
export const vkey = (p: Vec3): string => `${Math.round(p[0] * Q)},${Math.round(p[1] * Q)},${Math.round(p[2] * Q)}`;

function canonDir(u: Vec3): Vec3 {
  const near0 = 1e-9;
  if (u[0] < -near0 || (Math.abs(u[0]) <= near0 && (u[1] < -near0 || (Math.abs(u[1]) <= near0 && u[2] < 0)))) {
    return [-u[0], -u[1], -u[2]];
  }
  return u;
}

/** Round a vector to a key for grouping parallel lines (dir at 0.01, offset at 0.02 mm). */
function lineKey(dir: Vec3, off: Vec3): string {
  const d = dir.map((v) => Math.round(v * 100)).join(',');
  const o = off.map((v) => Math.round(v * 50)).join(',');
  return `${d}|${o}`;
}

/** Distance from a point to a line segment. */
export function distancePointToSegment(p: Vec3, a: Vec3, b: Vec3): number {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  if (l2 < 1e-18) return norm(sub(p, a));
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2));
  return norm(sub(p, add(a, scale(ab, t))));
}

/** The sharp edge closest to a point. */
export function nearestSharpEdge(edges: SharpEdge[], point: Vec3): SharpEdge | null {
  let best: SharpEdge | null = null;
  let bestDist = Infinity;
  for (const e of edges) {
    const d = distancePointToSegment(point, e.a, e.b);
    if (d < bestDist) {
      bestDist = d;
      best = e;
    }
  }
  return best;
}

/**
 * All sharp edges of a triangle mesh (world coordinates): edges between two faces
 * that meet at more than minAngleDeg. The default matches the 3D view crease angle
 * (36 degrees), so smooth facets of a round shape are not edges.
 * Collinear touching pieces become one edge.
 */
export function findSharpEdges(tris: ArrayLike<number>, minAngleDeg = 36): SharpEdge[] {
  const count = Math.floor(tris.length / 9);
  const normals: (Vec3 | null)[] = new Array(count).fill(null);
  const centroids: Vec3[] = new Array(count).fill([0, 0, 0]);
  const edgeMap = new Map<string, { tri: number; a: Vec3; b: Vec3 }[]>();
  for (let t = 0; t < count; t++) {
    const o = t * 9;
    const a: Vec3 = [tris[o], tris[o + 1], tris[o + 2]];
    const b: Vec3 = [tris[o + 3], tris[o + 4], tris[o + 5]];
    const c: Vec3 = [tris[o + 6], tris[o + 7], tris[o + 8]];
    centroids[t] = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    const cr = cross(sub(b, a), sub(c, a));
    const l = norm(cr);
    if (l < 1e-12) continue;
    normals[t] = scale(cr, 1 / l);
    const vs = [a, b, c];
    for (let i = 0; i < 3; i++) {
      const p = vs[i];
      const q = vs[(i + 1) % 3];
      const kp = vkey(p);
      const kq = vkey(q);
      const key = kp < kq ? `${kp}|${kq}` : `${kq}|${kp}`;
      let list = edgeMap.get(key);
      if (!list) {
        list = [];
        edgeMap.set(key, list);
      }
      list.push({ tri: t, a: p, b: q });
    }
  }
  const cosLimit = Math.cos((minAngleDeg * Math.PI) / 180);
  interface Seg {
    a: Vec3;
    b: Vec3;
    n1: Vec3;
    n2: Vec3;
    c1: Vec3;
    c2: Vec3;
  }
  const groups = new Map<string, Seg[]>();
  for (const list of edgeMap.values()) {
    if (list.length !== 2) continue;
    const t1 = list[0].tri;
    const t2 = list[1].tri;
    const n1 = normals[t1];
    const n2 = normals[t2];
    if (!n1 || !n2) continue;
    if (dot(n1, n2) >= cosLimit) continue;
    const a = list[0].a;
    const b = list[0].b;
    const d = sub(b, a);
    if (norm(d) < 1e-9) continue;
    const dir = canonDir(unit(d));
    const off = sub(a, scale(dir, dot(a, dir)));
    const key = lineKey(dir, off);
    const seg: Seg = { a, b, n1, n2, c1: centroids[t1], c2: centroids[t2] };
    const g = groups.get(key);
    if (g) g.push(seg);
    else groups.set(key, [seg]);
  }

  const out: SharpEdge[] = [];
  for (const g of groups.values()) {
    // Join pieces that touch at a vertex.
    const parent = g.map((_, i) => i);
    const find = (i: number): number => {
      let x = i;
      while (parent[x] !== x) {
        parent[x] = parent[parent[x]];
        x = parent[x];
      }
      return x;
    };
    const join = (i: number, j: number) => {
      const ri = find(i);
      const rj = find(j);
      if (ri !== rj) parent[ri] = rj;
    };
    const byVertex = new Map<string, number>();
    g.forEach((s, i) => {
      for (const p of [s.a, s.b]) {
        const k = vkey(p);
        const j = byVertex.get(k);
        if (j === undefined) byVertex.set(k, i);
        else join(i, j);
      }
    });
    const comps = new Map<number, number[]>();
    g.forEach((_, i) => {
      const r = find(i);
      const list = comps.get(r);
      if (list) list.push(i);
      else comps.set(r, [i]);
    });
    for (const list of comps.values()) {
      const first = g[list[0]];
      const cu = canonDir(unit(sub(first.b, first.a)));
      let minP = first.a;
      let maxP = first.a;
      let minT = dot(first.a, cu);
      let maxT = minT;
      for (const i of list) {
        for (const p of [g[i].a, g[i].b]) {
          const tt = dot(p, cu);
          if (tt < minT) {
            minT = tt;
            minP = p;
          }
          if (tt > maxT) {
            maxT = tt;
            maxP = p;
          }
        }
      }
      const length = maxT - minT;
      if (length < 1e-4) continue;
      const u = unit(sub(maxP, minP));
      const perpIn = (c: Vec3): Vec3 => {
        const v = sub(c, minP);
        return unit(sub(v, scale(u, dot(v, u))));
      };
      const e1 = perpIn(first.c1);
      const e2 = perpIn(first.c2);
      if (norm(e1) < 0.5 || norm(e2) < 0.5) continue;
      out.push({
        a: minP,
        b: maxP,
        length,
        n1: first.n1,
        n2: first.n2,
        e1,
        e2,
        convex: dot(first.n2, e1) < 0,
      });
    }
  }
  return out;
}

export function checkAmount(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${label} must be greater than zero.`);
}

/** True when one triangle is a facet of a smooth curved surface, not a flat face. */
export function curvedFacet(tris: ArrayLike<number>, faceIndex: number, minAngleDeg = 36): boolean {
  const count = Math.floor(tris.length / 9);
  if (faceIndex < 0 || faceIndex >= count) return false;
  const normalAt = (t: number): Vec3 | null => {
    const o = t * 9;
    const a: Vec3 = [tris[o], tris[o + 1], tris[o + 2]];
    const b: Vec3 = [tris[o + 3], tris[o + 4], tris[o + 5]];
    const c: Vec3 = [tris[o + 6], tris[o + 7], tris[o + 8]];
    const cr = cross(sub(b, a), sub(c, a));
    const l = norm(cr);
    return l < 1e-12 ? null : scale(cr, 1 / l);
  };
  const n = normalAt(faceIndex);
  if (!n) return false;
  const edgeKey = (p: Vec3, q: Vec3): string => {
    const kp = vkey(p);
    const kq = vkey(q);
    return kp < kq ? `${kp}|${kq}` : `${kq}|${kp}`;
  };
  const o = faceIndex * 9;
  const vs: Vec3[] = [
    [tris[o], tris[o + 1], tris[o + 2]],
    [tris[o + 3], tris[o + 4], tris[o + 5]],
    [tris[o + 6], tris[o + 7], tris[o + 8]],
  ];
  const hitKeys = new Set<string>();
  for (let i = 0; i < 3; i++) hitKeys.add(edgeKey(vs[i], vs[(i + 1) % 3]));
  const cosLimit = Math.cos((minAngleDeg * Math.PI) / 180);
  for (let t = 0; t < count; t++) {
    if (t === faceIndex) continue;
    const p = t * 9;
    const tv: Vec3[] = [
      [tris[p], tris[p + 1], tris[p + 2]],
      [tris[p + 3], tris[p + 4], tris[p + 5]],
      [tris[p + 6], tris[p + 7], tris[p + 8]],
    ];
    let touches = false;
    for (let i = 0; i < 3; i++) {
      if (hitKeys.has(edgeKey(tv[i], tv[(i + 1) % 3]))) {
        touches = true;
        break;
      }
    }
    if (!touches) continue;
    const n2 = normalAt(t);
    if (!n2) continue;
    const c = dot(n, n2);
    // A coplanar neighbour belongs to the same flat face; a smooth neighbour means a curved surface.
    if (c > cosLimit && c < 0.9999) return true;
  }
  return false;
}

const samePoint = (a: Vec3, b: Vec3): boolean =>
  Math.abs(a[0] - b[0]) <= 1e-3 && Math.abs(a[1] - b[1]) <= 1e-3 && Math.abs(a[2] - b[2]) <= 1e-3;

/** Edges that continue each other turn between 1 and 25 degrees at the shared point. */
const MIN_CHAIN_TURN = Math.PI / 180;
const MAX_CHAIN_TURN = (Math.PI / 180) * 25;

/**
 * The chain of sharp edges that continues the seed edge at both ends: a curved rim
 * (round chords with a small turn at each joint) or a gently bent edge. Returns the
 * seed alone when no edge continues it.
 */
export function edgeChain(edges: SharpEdge[], seed: SharpEdge): SharpEdge[] {
  const chain: SharpEdge[] = [seed];
  const used = new Set<SharpEdge>([seed]);
  for (const firstJoint of [seed.a, seed.b]) {
    let joint = firstJoint;
    let inDir = unit(sub(joint, samePoint(seed.a, joint) ? seed.b : seed.a));
    while (chain.length < edges.length) {
      let best: SharpEdge | null = null;
      let bestFar: Vec3 | null = null;
      let bestTurn = Infinity;
      for (const other of edges) {
        if (used.has(other)) continue;
        if (!samePoint(other.a, joint) && !samePoint(other.b, joint)) continue;
        const far = samePoint(other.a, joint) ? other.b : other.a;
        const outDir = unit(sub(far, joint));
        const d = dot(inDir, outDir);
        if (d <= 0) continue;
        const turn = Math.acos(Math.min(1, d));
        if (turn < MIN_CHAIN_TURN || turn > MAX_CHAIN_TURN) continue;
        if (turn < bestTurn) {
          best = other;
          bestFar = far;
          bestTurn = turn;
        }
      }
      if (!best || !bestFar) break;
      used.add(best);
      chain.push(best);
      inDir = unit(sub(bestFar, joint));
      joint = bestFar;
    }
  }
  return chain;
}

/** Size of the solid's bounding box measured along a unit direction. */
export function extentAlong(bb: { min: ArrayLike<number>; max: ArrayLike<number> }, dir: Vec3): number {
  return (
    Math.abs(dir[0]) * (bb.max[0] - bb.min[0]) + Math.abs(dir[1]) * (bb.max[1] - bb.min[1]) + Math.abs(dir[2]) * (bb.max[2] - bb.min[2])
  );
}

/** Rotate v around a unit axis by angle (radians). */
export function rotateAround(v: Vec3, axis: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const kxv = cross(axis, v);
  const kd = dot(axis, v) * (1 - c);
  return [v[0] * c + kxv[0] * s + axis[0] * kd, v[1] * c + kxv[1] * s + axis[1] * kd, v[2] * c + kxv[2] * s + axis[2] * kd];
}
