import type { Manifold } from 'manifold-3d';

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

export interface RepairResult {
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

export type V3 = [number, number, number];

export type Pt2 = [number, number];
