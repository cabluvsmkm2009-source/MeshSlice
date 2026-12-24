import type { Manifold } from 'manifold-3d';
import { manifoldFromTriangles } from './stl';

export interface RepairInfo {
  manifold: Manifold;
  repaired: boolean;
  holesFilled: number;
  flippedTriangles: number;
  removedTriangles: number;
}

interface RepairResult {
  positions: Float32Array;
  holesFilled: number;
  flippedTriangles: number;
  removedTriangles: number;
}

const GRID = 1000; // 0.001 mm position grid for merging vertices

/**
 * Repair a triangle soup so it can become a closed solid:
 * merge equal vertices, drop bad triangles, make the winding consistent,
 * and fill each open boundary loop with a fan to its centre.
 * Returns null when the mesh cannot be repaired (for example non-manifold edges).
 */
export function repairTriangleSoup(positions: Float32Array): RepairResult | null {
  if (positions.length < 9 || positions.length % 9 !== 0) return null;
  const verts: number[] = [];
  const index = new Map<string, number>();
  const vertexOf = (x: number, y: number, z: number): number => {
    const k = `${Math.round(x * GRID)},${Math.round(y * GRID)},${Math.round(z * GRID)}`;
    let id = index.get(k);
    if (id === undefined) {
      id = verts.length / 3;
      verts.push(x, y, z);
      index.set(k, id);
    }
    return id;
  };

  // Triangles with merged vertices; drop triangles with no area.
  const tris: [number, number, number][] = [];
  let removedTriangles = 0;
  const triCount = positions.length / 9;
  for (let t = 0; t < triCount; t++) {
    const o = t * 9;
    const a = vertexOf(positions[o], positions[o + 1], positions[o + 2]);
    const b = vertexOf(positions[o + 3], positions[o + 4], positions[o + 5]);
    const c = vertexOf(positions[o + 6], positions[o + 7], positions[o + 8]);
    if (a === b || b === c || c === a) {
      removedTriangles++;
      continue;
    }
    const ax = verts[a * 3], ay = verts[a * 3 + 1], az = verts[a * 3 + 2];
    const ux = verts[b * 3] - ax, uy = verts[b * 3 + 1] - ay, uz = verts[b * 3 + 2] - az;
    const vx = verts[c * 3] - ax, vy = verts[c * 3 + 1] - ay, vz = verts[c * 3 + 2] - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    if (Math.hypot(nx, ny, nz) < 1e-12) {
      removedTriangles++;
      continue;
    }
    tris.push([a, b, c]);
  }
  if (tris.length < 4) return null;

  interface EdgeUse {
    u: number; // smaller vertex id
    v: number; // larger vertex id
    tri: number;
    sign: number; // +1 when the base triangle goes u -> v, -1 for v -> u
  }
  const edges = new Map<string, EdgeUse[]>();
  const edgeKey = (u: number, v: number) => (u < v ? `${u}_${v}` : `${v}_${u}`);
  for (let t = 0; t < tris.length; t++) {
    const [a, b, c] = tris[t];
    for (const [p, q] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const key = edgeKey(p, q);
      const list = edges.get(key) ?? [];
      if (list.length >= 2) return null; // non-manifold edge
      list.push({ u: Math.min(p, q), v: Math.max(p, q), tri: t, sign: p < q ? 1 : -1 });
      edges.set(key, list);
    }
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

  // Chain boundary edges into loops. Each boundary edge (u -> v) gets a new triangle (v, u, centre).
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
    const loop: [number, number][] = [];
    let cur = i;
    let guard = 0;
    while (true) {
      if (used[cur] || guard++ > boundary.length) return null;
      used[cur] = true;
      loop.push(boundary[cur]);
      const nextVertex = boundary[cur][1];
      if (nextVertex === loop[0][0]) break;
      const options = out.get(nextVertex);
      const nxt = options?.find((j) => !used[j]);
      if (nxt === undefined) return null;
      cur = nxt;
    }
    if (loop.length < 3) return null;
    holes.push(loop);
  }

  const fixed: [number, number, number][] = [...oriented];
  for (const loop of holes) {
    let cx = 0, cy = 0, cz = 0;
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

/**
 * Turn triangle soup into a closed solid. If the mesh is not closed, try to repair it first.
 * Returns null when repair is not possible.
 */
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

export function solidFromTriangles(positions: Float32Array): RepairInfo | null {
  const triCount = Math.floor(positions.length / 9);
  const direct = manifoldFromTriangles(positions);
  if (direct) {
    if (direct.volume() >= 0) {
      return { manifold: direct, repaired: false, holesFilled: 0, flippedTriangles: 0, removedTriangles: 0 };
    }
    // Inside-out mesh: turn all triangles around.
    direct.delete();
    const flipped = manifoldFromTriangles(reverseTriangleSoup(positions));
    if (flipped && flipped.volume() >= 0) {
      return { manifold: flipped, repaired: true, holesFilled: 0, flippedTriangles: triCount, removedTriangles: 0 };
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
  };
}
