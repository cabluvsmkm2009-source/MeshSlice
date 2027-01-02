import { edgeTable, indexTriangles } from './meshIndex';
import { findSelfIntersections } from './repair-geometry';
import type { MeshReport } from './repair-types';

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

/** End of every message about a mesh that needs repair. */
export const MESH_REPAIR_HINT = 'Use Repair mesh to fix the mesh before slicing.';

/** Slice-stopping messages for a mesh report. Empty when the mesh is good. */
export function meshIssueText(name: string, r: MeshReport): string[] {
  if (r.triangles === 0) return [`${name} has no triangles to slice.`];
  const parts = meshProblemParts(r);
  if (parts.length === 0) return [];
  const head = r.watertight ? `${name} has surface problems` : `${name} is not watertight`;
  return [`${head} (${parts.join(', ')}). ${MESH_REPAIR_HINT}`];
}

/** Slice-stopping messages for a mesh that is not closed or has wrong normals. Empty when the mesh is good. */
export function meshIssues(name: string, positions: Float32Array): string[] {
  return meshIssueText(name, analyzeMesh(positions));
}
