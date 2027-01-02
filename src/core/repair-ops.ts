import type { Manifold } from 'manifold-3d';
import { edgeTable, indexTriangles } from './meshIndex';
import { rebuildSolid } from './rebuild';
import { manifoldFromTriangles } from './stl';
import { analyzeMesh } from './repair-analysis';
import { cross3, dot3, findSelfIntersections, sub3, triangulateHole, vertAt } from './repair-geometry';
import type { RepairInfo, RepairOptions, RepairResult, V3 } from './repair-types';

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
        if (list?.length !== 2) continue;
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

/** True when the solid is closed, has positive volume and passes the mesh check. */
function cleanSolid(solid: Manifold): boolean {
  if (solid.status() !== 'NoError' || solid.isEmpty() || solid.volume() < 0) return false;
  return analyzeMesh(manifoldSoup(solid)).ok;
}

/** Join separate shells with a boolean union so touching faces become one clean surface. */
function joinShells(solid: Manifold): { manifold: Manifold; shells: number } | null {
  const parts = solid.decompose();
  if (parts.length < 2) {
    for (const part of parts) part.delete();
    return null;
  }
  const shells = parts.length;
  let acc = parts[0];
  for (let i = 1; i < parts.length; i++) {
    const next = acc.add(parts[i]);
    acc.delete();
    parts[i].delete();
    acc = next;
  }
  if (!cleanSolid(acc)) {
    acc.delete();
    return null;
  }
  return { manifold: acc, shells };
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
    if (m?.status() !== 'NoError' || m.isEmpty() || m.volume() < 0) {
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
  // The result must be clean: no self-intersections and no open or bad triangles.
  if (!cleanSolid(acc)) {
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
  const rebuilt = rebuildClean(positions);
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

/** Grid shifts to try: the first is the normal grid; the others move it when a surface pinches at a grid edge. */
const REBUILD_SHIFTS = [0, 5, 3, 6, 1, 2, 4, 7];

/** Build a new surface and retry with a shifted grid until the result passes the mesh check. */
function rebuildClean(positions: Float32Array): ReturnType<typeof rebuildSolid> {
  for (const shift of REBUILD_SHIFTS) {
    const rebuilt = rebuildSolid(positions, shift);
    if (!rebuilt) continue;
    if (cleanSolid(rebuilt.manifold)) return rebuilt;
    rebuilt.manifold.delete();
  }
  return null;
}

/**
 * Close a copy of triangle soup for slicing. First try the verified repair. If no clean solid can be made,
 * fill holes or build a new surface and keep the first solid the geometry engine accepts, even when the
 * mesh check still finds faults. Returns null when no closed solid can be made.
 */
export function closeForSlice(positions: Float32Array): RepairInfo | null {
  const attempts = [
    { soup: positions, welded: false },
    { soup: weldSoup(positions, 0.01), welded: true },
    { soup: weldSoup(positions, 0.05), welded: true },
  ];
  // Try the quick verified repairs first. Do not run the slow grid rebuild until the roughest fallback.
  for (const { soup, welded } of attempts) {
    const clean = closeSolid(soup);
    if (clean) return welded ? { ...clean, repaired: true } : clean;
  }
  // Then accept a closed copy the engine can slice, even with mesh faults.
  for (const { soup, welded } of attempts) {
    const imperfect = closeSolid(soup, true);
    if (imperfect) return welded ? { ...imperfect, repaired: true } : imperfect;
  }
  // A new surface may still have mesh faults, but the engine can slice it.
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

/**
 * Repair a triangle soup with options: weld fine cracks first, or build a new surface.
 * Without options this is the same as solidFromTriangles.
 */
export function repairTriangles(positions: Float32Array, options: RepairOptions = {}): RepairInfo | null {
  if (options.forSlice) return closeForSlice(positions);
  const weld = options.weld ?? 0;
  const soup = weld > 0 ? weldSoup(positions, weld) : positions;
  if (options.rebuild) {
    const rebuilt = rebuildClean(soup);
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
  return solidFromTriangles(soup);
}

function closeSolid(positions: Float32Array, allowImperfect = false): RepairInfo | null {
  const triCount = Math.floor(positions.length / 9);
  const report = analyzeMesh(positions);
  if (report.triangles === 0) return null;
  if (report.selfIntersections > 0) {
    const cleaned = cleanupSelfIntersections(positions);
    if (cleaned) {
      return {
        manifold: cleaned.manifold,
        repaired: true,
        holesFilled: cleaned.holesFilled,
        flippedTriangles: cleaned.flippedTriangles,
        removedTriangles: cleaned.removedTriangles,
        selfIntersections: report.selfIntersections,
      };
    }
    // A closed copy for slicing may still have crossing faces, as long as the engine accepts it.
    if (!allowImperfect) return null;
  }
  const direct = manifoldFromTriangles(positions);
  if (direct) {
    if (direct.volume() >= 0) {
      // The mesh check can reject a solid the engine accepts (for example two shells that touch along a face).
      // Use the engine result only when it passes the check; join touching shells before trying rougher repairs.
      const resultReport = report.ok ? report : analyzeMesh(manifoldSoup(direct));
      if (resultReport.ok) {
        // The engine can clean a closed soup while it builds the solid (for example touching shells).
        const cleaned = !report.ok;
        return {
          manifold: direct,
          repaired: cleaned,
          holesFilled: 0,
          flippedTriangles: 0,
          removedTriangles: cleaned ? Math.max(0, report.triangles - resultReport.triangles) : 0,
          selfIntersections: 0,
          report: resultReport,
        };
      }
      if (allowImperfect) {
        return {
          manifold: direct,
          repaired: true,
          holesFilled: 0,
          flippedTriangles: 0,
          removedTriangles: 0,
          selfIntersections: 0,
        };
      }
      const joined = joinShells(direct);
      direct.delete();
      if (joined) {
        return {
          manifold: joined.manifold,
          repaired: true,
          holesFilled: 0,
          flippedTriangles: 0,
          removedTriangles: 0,
          selfIntersections: 0,
          joinedShells: joined.shells,
        };
      }
    } else {
      // Inside-out mesh: turn all triangles around.
      direct.delete();
      const flipped = manifoldFromTriangles(reverseTriangleSoup(positions));
      if (flipped) {
        if (allowImperfect || cleanSolid(flipped)) {
          return {
            manifold: flipped,
            repaired: true,
            holesFilled: 0,
            flippedTriangles: triCount,
            removedTriangles: 0,
            selfIntersections: 0,
          };
        }
        const joined = joinShells(flipped);
        flipped.delete();
        if (joined) {
          return {
            manifold: joined.manifold,
            repaired: true,
            holesFilled: 0,
            flippedTriangles: triCount,
            removedTriangles: 0,
            selfIntersections: 0,
            joinedShells: joined.shells,
          };
        }
      }
    }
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
  if (!manifold || (!allowImperfect && !cleanSolid(manifold))) {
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
