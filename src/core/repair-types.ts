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
  /** Number of touching shells that were joined into one clean surface. */
  joinedShells?: number;
  /** Check of the mesh, when nothing had to be changed. */
  report?: MeshReport;
}

export interface RepairResult {
  positions: Float32Array;
  holesFilled: number;
  flippedTriangles: number;
  removedTriangles: number;
}

/** Options for a repair other than the standard path. */
export interface RepairOptions {
  /** Join corners closer than this many mm before the repair (0 = no welding). */
  weld?: number;
  /** Build a new surface from a grid instead of closing the mesh. */
  rebuild?: boolean;
  /** Close a copy for slicing even when the mesh check still finds faults. */
  forSlice?: boolean;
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
