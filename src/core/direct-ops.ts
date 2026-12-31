// Direct modeling operations on meshes: extrude a face, chamfer or round an edge.
import type { Manifold } from 'manifold-3d';
import { add, checkAmount, cross, dot, extentAlong, norm, rotateAround, scale, type SharpEdge, sub, unit, vkey } from './direct-edges';
import { getKernel } from './kernel';
import { manifoldFromTriangles } from './stl';
import type { Vec3 } from './types';

/**
 * Extrude (push or pull) a flat face along its normal. Positive distance adds
 * material; negative distance pushes the face into the solid and makes a pocket.
 * faceTris are the face triangles in world space; normal is the outward unit normal.
 */
export function extrudeFace(solid: Manifold, faceTris: ArrayLike<number>, normal: Vec3, distance: number): Manifold {
  if (!Number.isFinite(distance) || Math.abs(distance) < 1e-6) {
    throw new Error('Enter an extrude distance that is not zero.');
  }
  const n = unit(normal);
  if (norm(n) < 0.5) throw new Error('Could not read the face normal. Pick another face.');
  const out = distance > 0;
  const step = scale(n, distance);
  const tris: number[] = [];
  const put = (p: Vec3) => tris.push(p[0], p[1], p[2]);
  const tri = (a: Vec3, b: Vec3, c: Vec3, flip: boolean) => {
    if (flip) {
      put(a);
      put(c);
      put(b);
    } else {
      put(a);
      put(b);
      put(c);
    }
  };
  interface FaceTri {
    a: Vec3;
    b: Vec3;
    c: Vec3;
  }
  const faces: FaceTri[] = [];
  // Boundary edges of the face (edges that belong to one triangle only).
  // Shared inner edges stay out, so the prism has no walls inside it.
  const edgeUse = new Map<string, { count: number; a: Vec3; b: Vec3 }>();
  for (let o = 0; o + 8 < faceTris.length; o += 9) {
    const a: Vec3 = [faceTris[o], faceTris[o + 1], faceTris[o + 2]];
    const b: Vec3 = [faceTris[o + 3], faceTris[o + 4], faceTris[o + 5]];
    const c: Vec3 = [faceTris[o + 6], faceTris[o + 7], faceTris[o + 8]];
    if (norm(cross(sub(b, a), sub(c, a))) < 1e-12) continue;
    faces.push({ a, b, c });
    const vs = [a, b, c];
    for (let i = 0; i < 3; i++) {
      const p = vs[i];
      const q = vs[(i + 1) % 3];
      const kp = vkey(p);
      const kq = vkey(q);
      const key = kp < kq ? `${kp}|${kq}` : `${kq}|${kp}`;
      const use = edgeUse.get(key);
      if (use) use.count++;
      else edgeUse.set(key, { count: 1, a: p, b: q });
    }
  }
  if (faces.length === 0) throw new Error('Could not build the extrude from this face. Pick another face.');
  for (const f of faces) {
    const a2 = add(f.a, step);
    const b2 = add(f.b, step);
    const c2 = add(f.c, step);
    tri(f.a, f.b, f.c, out); // Base at the face plane
    tri(a2, b2, c2, !out); // Moved end
  }
  for (const use of edgeUse.values()) {
    if (use.count !== 1) continue;
    const a = use.a;
    const b = use.b;
    const a2 = add(a, step);
    const b2 = add(b, step);
    tri(a, b, b2, !out);
    tri(a, b2, a2, !out);
  }
  const prism = manifoldFromTriangles(new Float32Array(tris));
  if (!prism) throw new Error('Could not build the extrude from this face. Pick another face.');
  const before = solid.volume();
  const res = out ? solid.add(prism) : solid.subtract(prism);
  if (res.isEmpty() || res.volume() <= 0) {
    throw new Error('The result is empty. Use a smaller distance.');
  }
  if (Math.abs(res.volume() - before) < 1e-7) {
    throw new Error('The extrude did not change the model. Pick a face on the outside of the model.');
  }
  return res;
}

/**
 * A box-like piece on the outer side of a plane through P (normal m), along the edge A-B.
 * ext extends the piece past both ends of the edge, so cutters of a chain meet at the joints.
 */
function outerCutter(solid: Manifold, a: Vec3, b: Vec3, p: Vec3, m: Vec3, ext = 0): Manifold {
  const { Manifold } = getKernel();
  const u = unit(sub(b, a));
  let w = cross(m, u);
  const wl = norm(w);
  if (wl < 1e-9) throw new Error('Could not read that edge. Pick another edge.');
  w = scale(w, 1 / wl);
  const bb = solid.boundingBox();
  const diag = Math.hypot(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]);
  const W = Math.max(diag * 2 + 50, 100);
  const a2 = ext ? sub(a, scale(u, ext)) : a;
  const b2 = ext ? add(b, scale(u, ext)) : b;
  const pts: Vec3[] = [];
  for (const e of [a2, b2]) {
    const pe = add(p, sub(e, a));
    for (const s of [-1, 1]) {
      const base = add(pe, scale(w, s * W));
      pts.push(base);
      pts.push(add(base, scale(m, W)));
    }
  }
  return Manifold.hull(pts);
}

/** Subtract the cutters from the solid one by one. Frees each cutter. */
function subtractCutters(solid: Manifold, cutters: Manifold[], failText: string): Manifold {
  let res = solid;
  try {
    for (const cutter of cutters) {
      const next = res.subtract(cutter);
      if (res !== solid) res.delete();
      res = next;
      if (res.isEmpty()) break;
    }
  } catch {
    throw new Error(failText);
  } finally {
    for (const c of cutters) c.delete();
  }
  return res;
}

/**
 * Chamfer one or more outer edges: cut each corner flat, size mm back on both faces.
 * A chain of edges (a curved rim, or edges that continue each other with a small turn)
 * uses cutters that extend past the edge ends, so the chamfers meet cleanly at the joints.
 */
export function chamferEdges(solid: Manifold, edges: SharpEdge[], size: number): Manifold {
  checkAmount(size, 'Chamfer size');
  if (edges.length === 0) throw new Error('Pick an edge to chamfer or round.');
  const bb = solid.boundingBox();
  const cutters: Manifold[] = [];
  try {
    for (const edge of edges) {
      if (!edge.convex) throw new Error('Only outer edges can be chamfered or rounded. Pick an outer edge.');
      const limit = Math.min(extentAlong(bb, edge.e1), extentAlong(bb, edge.e2));
      if (size >= limit) throw new Error('The chamfer is too large for this edge. Use a smaller size.');
      const u = unit(sub(edge.b, edge.a));
      const p1 = add(edge.a, scale(edge.e1, size));
      const p2 = add(edge.a, scale(edge.e2, size));
      let m = cross(u, sub(p2, p1));
      const ml = norm(m);
      if (ml < 1e-12) throw new Error('Could not read that edge. Pick another edge.');
      m = scale(m, 1 / ml);
      if (dot(m, add(edge.n1, edge.n2)) < 0) m = scale(m, -1);
      const ext = edges.length > 1 ? size * 3 + 0.5 : 0;
      cutters.push(outerCutter(solid, edge.a, edge.b, p1, m, ext));
    }
  } catch (err) {
    for (const c of cutters) c.delete();
    throw err;
  }
  const before = solid.volume();
  const res = subtractCutters(solid, cutters, 'Chamfer failed on this edge. Try a smaller size.');
  if (res.isEmpty() || res.volume() <= 1e-9 || res.volume() >= before - 1e-7) {
    if (res !== solid) res.delete();
    throw new Error('The chamfer did not change the model. Pick another edge or a smaller size.');
  }
  return res;
}

/** Chamfer one straight outer edge: cut the corner flat, size mm back on both faces. */
export function chamferEdge(solid: Manifold, edge: SharpEdge, size: number): Manifold {
  return chamferEdges(solid, [edge], size);
}

/**
 * Round one or more outer edges with a radius. The round is built from tangent
 * cuts, so it is a polygon with `segments` facets (1 to 32). A chain of edges gets a denser arc.
 */
export function roundEdges(solid: Manifold, edges: SharpEdge[], radius: number, segments?: number): Manifold {
  checkAmount(radius, 'Radius');
  if (edges.length === 0) throw new Error('Pick an edge to chamfer or round.');
  const k = Math.max(1, Math.min(32, Math.floor(segments ?? (edges.length > 1 ? 12 : 6))));
  const bb = solid.boundingBox();
  const cutters: Manifold[] = [];
  try {
    for (const edge of edges) {
      if (!edge.convex) throw new Error('Only outer edges can be chamfered or rounded. Pick an outer edge.');
      const u = unit(sub(edge.b, edge.a));
      const perp = (v: Vec3): Vec3 => unit(sub(v, scale(u, dot(v, u))));
      const e1 = perp(edge.e1);
      const e2 = perp(edge.e2);
      if (norm(e1) < 0.5 || norm(e2) < 0.5) throw new Error('Could not read that edge. Pick another edge.');
      const theta = Math.acos(Math.max(-1, Math.min(1, dot(e1, e2))));
      if (theta < 1e-3 || theta > Math.PI - 1e-3) throw new Error('This edge is too flat to round.');
      const dist = radius / Math.tan(theta / 2);
      if (dist >= Math.min(extentAlong(bb, e1), extentAlong(bb, e2))) {
        throw new Error('The radius is too large for this edge. Use a smaller radius.');
      }
      const n1 = unit(edge.n1);
      const n2 = unit(edge.n2);
      const c1 = add(edge.a, sub(scale(e1, dist), scale(n1, radius)));
      const c2 = add(edge.a, sub(scale(e2, dist), scale(n2, radius)));
      const center = scale(add(c1, c2), 0.5);
      const alpha = Math.atan2(dot(u, cross(n1, n2)), dot(n1, n2));
      const ext = edges.length > 1 ? radius * 3 + 0.5 : 0;
      for (let i = 1; i <= k; i++) {
        const t = i / (k + 1);
        const m = unit(rotateAround(n1, u, alpha * t));
        const p = add(center, scale(m, radius));
        cutters.push(outerCutter(solid, edge.a, edge.b, p, m, ext));
      }
    }
  } catch (err) {
    for (const c of cutters) c.delete();
    throw err;
  }
  const before = solid.volume();
  const res = subtractCutters(solid, cutters, 'Round edge failed on this edge. Try a smaller radius.');
  if (res.isEmpty() || res.volume() <= 1e-9 || res.volume() >= before - 1e-7) {
    if (res !== solid) res.delete();
    throw new Error('The round did not change the model. Pick another edge or a smaller radius.');
  }
  return res;
}

/** Round one straight outer edge with a radius. */
export function roundEdge(solid: Manifold, edge: SharpEdge, radius: number, segments = 6): Manifold {
  return roundEdges(solid, [edge], radius, segments);
}

/** Radius at a point along a variable fillet, where t runs from 0 to 1. */
function varRadius(r1: number, r2: number, t: number): number {
  return Math.max(0.05, r1 + (r2 - r1) * Math.max(0, Math.min(1, t)));
}

/** Order a chain of connected edges and give the parameter t at each end. */
function orderEdgeChain(edges: SharpEdge[]): { edge: SharpEdge; t0: number; t1: number }[] {
  const total = edges.reduce((s, e) => s + e.length, 0);
  if (edges.length <= 1 || total <= 1e-9) return [{ edge: edges[0], t0: 0, t1: 1 }];
  const used = new Set<number>();
  const out: { edge: SharpEdge; t0: number; t1: number }[] = [];
  const degree = new Map<string, number>();
  const key = (p: Vec3) => vkey(p);
  for (const e of edges) {
    degree.set(key(e.a), (degree.get(key(e.a)) ?? 0) + 1);
    degree.set(key(e.b), (degree.get(key(e.b)) ?? 0) + 1);
  }
  let startIdx = 0;
  let startAtA = true;
  const open = edges.findIndex((e) => (degree.get(key(e.a)) ?? 0) === 1 || (degree.get(key(e.b)) ?? 0) === 1);
  if (open >= 0) {
    startIdx = open;
    startAtA = (degree.get(key(edges[open].a)) ?? 0) === 1;
  }
  let current = startAtA ? edges[startIdx].a : edges[startIdx].b;
  let cursor = startIdx;
  let cum = 0;
  while (cursor >= 0 && !used.has(cursor)) {
    used.add(cursor);
    const e = edges[cursor];
    const atA = key(e.a) === key(current);
    const oriented: SharpEdge = atA ? e : { ...e, a: e.b, b: e.a };
    out.push({ edge: oriented, t0: cum / total, t1: (cum + e.length) / total });
    cum += e.length;
    current = oriented.b;
    let next = -1;
    for (let i = 0; i < edges.length; i++) {
      if (used.has(i)) continue;
      if (key(edges[i].a) === key(current) || key(edges[i].b) === key(current)) {
        next = i;
        break;
      }
    }
    cursor = next;
  }
  return out.length ? out : [{ edge: edges[0], t0: 0, t1: 1 }];
}

/**
 * Round edges with a radius that changes along the chain: r1 at one end and r2 at the other.
 * A single edge is cut in short pieces with a radius that steps from r1 to r2, so it is a
 * close stepped approximation of a true variable-radius fillet.
 */
export function roundEdgesVariable(solid: Manifold, edges: SharpEdge[], r1: number, r2: number, segments?: number): Manifold {
  checkAmount(r1, 'Start radius');
  checkAmount(r2, 'End radius');
  if (edges.length === 0) throw new Error('Pick an edge to chamfer or round.');
  if (Math.abs(r1 - r2) < 1e-6) return roundEdges(solid, edges, r1, segments);
  const k = Math.max(1, Math.min(32, Math.floor(segments ?? (edges.length > 1 ? 8 : 6))));
  const bb = solid.boundingBox();
  const ordered = orderEdgeChain(edges);
  const cutters: Manifold[] = [];
  const pushCutter = (edge: SharpEdge, radius: number, ext: number) => {
    if (!edge.convex) throw new Error('Only outer edges can be chamfered or rounded. Pick an outer edge.');
    const u = unit(sub(edge.b, edge.a));
    const perp = (v: Vec3): Vec3 => unit(sub(v, scale(u, dot(v, u))));
    const e1 = perp(edge.e1);
    const e2 = perp(edge.e2);
    if (norm(e1) < 0.5 || norm(e2) < 0.5) throw new Error('Could not read that edge. Pick another edge.');
    const theta = Math.acos(Math.max(-1, Math.min(1, dot(e1, e2))));
    if (theta < 1e-3 || theta > Math.PI - 1e-3) throw new Error('This edge is too flat to round.');
    const dist = radius / Math.tan(theta / 2);
    if (dist >= Math.min(extentAlong(bb, e1), extentAlong(bb, e2))) {
      throw new Error('The radius is too large for this edge. Use a smaller radius.');
    }
    const n1 = unit(edge.n1);
    const n2 = unit(edge.n2);
    const c1 = add(edge.a, sub(scale(e1, dist), scale(n1, radius)));
    const c2 = add(edge.a, sub(scale(e2, dist), scale(n2, radius)));
    const center = scale(add(c1, c2), 0.5);
    const alpha = Math.atan2(dot(u, cross(n1, n2)), dot(n1, n2));
    for (let i = 1; i <= k; i++) {
      const t = i / (k + 1);
      const m = unit(rotateAround(n1, u, alpha * t));
      const p = add(center, scale(m, radius));
      cutters.push(outerCutter(solid, edge.a, edge.b, p, m, ext));
    }
  };
  try {
    const single = edges.length === 1;
    for (const item of ordered) {
      const edge = item.edge;
      const pieces = single ? 10 : 1;
      const dir = sub(edge.b, edge.a);
      for (let s = 0; s < pieces; s++) {
        const a = add(edge.a, scale(dir, s / pieces));
        const b = add(edge.a, scale(dir, (s + 1) / pieces));
        const tm = item.t0 + (item.t1 - item.t0) * ((s + 0.5) / pieces);
        const r = varRadius(r1, r2, tm);
        const ext = pieces > 1 ? Math.max(r * 0.25, 0.1) : r * 2 + 0.5;
        pushCutter({ ...edge, a, b, length: norm(sub(b, a)) }, r, ext);
      }
    }
  } catch (err) {
    for (const c of cutters) c.delete();
    throw err;
  }
  const before = solid.volume();
  const res = subtractCutters(solid, cutters, 'Variable round failed on this edge. Try smaller radius values.');
  if (res.isEmpty() || res.volume() <= 1e-9 || res.volume() >= before - 1e-7) {
    if (res !== solid) res.delete();
    throw new Error('The variable round did not change the model. Pick another edge or smaller radii.');
  }
  return res;
}

/**
 * Replace a flat face with another plane: move it along its normal (offset) and tilt it around two
 * axes in the face plane. The new plane is joined to the old face outline with side walls.
 * This is a planar face replacement, not a free-form NURBS patch.
 */
export function replaceFaceManifold(
  solid: Manifold,
  faceTris: ArrayLike<number>,
  normal: Vec3,
  offset: number,
  tiltXDeg = 0,
  tiltYDeg = 0,
): Manifold {
  if (Math.abs(offset) < 1e-7 && Math.abs(tiltXDeg) < 1e-7 && Math.abs(tiltYDeg) < 1e-7) {
    throw new Error('Enter a face offset or tilt that is not zero.');
  }
  if (![offset, tiltXDeg, tiltYDeg].every(Number.isFinite)) throw new Error('Enter numbers for the face offset and tilt.');
  const n = unit(normal);
  if (norm(n) < 0.5) throw new Error('Could not read the face normal. Pick another face.');
  // Face-plane axes: u is as close to world X as the plane lets it be; v = n x u.
  let u = unit(sub([1, 0, 0], scale(n, n[0])));
  if (norm(u) < 0.5) u = unit(sub([0, 1, 0], scale(n, n[1])));
  const v = unit(cross(n, u));
  let np = rotateAround(n, u, (tiltXDeg * Math.PI) / 180);
  np = unit(rotateAround(np, v, (tiltYDeg * Math.PI) / 180));
  const denom = dot(np, n);
  if (Math.abs(denom) < 0.05) throw new Error('That tilt is too steep for face replacement. Use a smaller angle.');
  let cx = 0;
  let cy = 0;
  let cz = 0;
  let count = 0;
  for (let i = 0; i + 2 < faceTris.length; i += 3) {
    cx += faceTris[i];
    cy += faceTris[i + 1];
    cz += faceTris[i + 2];
    count++;
  }
  if (count === 0) throw new Error('Could not read that face. Pick another face.');
  const c: Vec3 = [cx / count, cy / count, cz / count];
  const planeP = add(c, scale(n, offset));
  const moved = (p: Vec3): Vec3 => add(p, scale(n, dot(np, sub(planeP, p)) / denom));
  interface FaceTri {
    a: Vec3;
    b: Vec3;
    c: Vec3;
  }
  const faces: FaceTri[] = [];
  const edgeUse = new Map<string, { count: number; a: Vec3; b: Vec3 }>();
  for (let o = 0; o + 8 < faceTris.length; o += 9) {
    const a: Vec3 = [faceTris[o], faceTris[o + 1], faceTris[o + 2]];
    const b: Vec3 = [faceTris[o + 3], faceTris[o + 4], faceTris[o + 5]];
    const cc: Vec3 = [faceTris[o + 6], faceTris[o + 7], faceTris[o + 8]];
    if (norm(cross(sub(b, a), sub(cc, a))) < 1e-12) continue;
    faces.push({ a, b, c: cc });
    const vs = [a, b, cc];
    for (let i = 0; i < 3; i++) {
      const p = vs[i];
      const q = vs[(i + 1) % 3];
      const kp = vkey(p);
      const kq = vkey(q);
      const key = kp < kq ? `${kp}|${kq}` : `${kq}|${kp}`;
      const use = edgeUse.get(key);
      if (use) use.count++;
      else edgeUse.set(key, { count: 1, a: p, b: q });
    }
  }
  if (faces.length === 0) throw new Error('Could not read that face. Pick another face.');
  let shiftSum = 0;
  for (const f of faces) shiftSum += dot(np, sub(planeP, scale(add(add(f.a, f.b), f.c), 1 / 3))) / denom;
  const out = shiftSum / faces.length > 0;
  const tris: number[] = [];
  const put = (p: Vec3) => tris.push(p[0], p[1], p[2]);
  const tri = (a: Vec3, b: Vec3, c2: Vec3, flip: boolean) => {
    if (flip) {
      put(a);
      put(c2);
      put(b);
    } else {
      put(a);
      put(b);
      put(c2);
    }
  };
  for (const f of faces) {
    tri(f.a, f.b, f.c, out);
    const a2 = moved(f.a);
    const b2 = moved(f.b);
    const c2 = moved(f.c);
    tri(a2, b2, c2, !out);
  }
  for (const use of edgeUse.values()) {
    if (use.count !== 1) continue;
    const a = use.a;
    const b = use.b;
    const a2 = moved(a);
    const b2 = moved(b);
    tri(a, b, b2, !out);
    tri(a, b2, a2, !out);
  }
  const prism = manifoldFromTriangles(new Float32Array(tris));
  if (!prism) throw new Error('Could not build the face replacement. Try a smaller tilt or offset.');
  const before = solid.volume();
  const res = out ? solid.add(prism) : solid.subtract(prism);
  if (res.isEmpty() || res.volume() <= 0) throw new Error('The result is empty. Use a smaller offset or tilt.');
  if (Math.abs(res.volume() - before) < 1e-7) throw new Error('The face replacement did not change the model.');
  return res;
}
