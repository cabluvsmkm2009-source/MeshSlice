// The Face & edge tool, and what the Select tool picked on a model.
import type { FaceRef } from '../../core/cadPart';
import type { SharpEdge } from '../../core/direct';
import type { Vec3 } from '../../core/types';

export type DirectEditOp = 'extrude' | 'chamfer' | 'round' | 'vround' | 'replaceFace' | 'hole';

/** One flat face picked for extrusion. */
export interface FlatFacePick {
  /** World-space triangles of the flat face (9 numbers per triangle). */
  faceTriangles: Float32Array;
  normal: Vec3;
  area: number;
}

/** A flat face, a round face of a CAD part, or a sharp edge of a model, picked with the Face & edge or Select tool. */
export type DirectSelection =
  | {
      /** Changes on every pick, so the view redraws the highlight. */
      token: number;
      objectId: string;
      objectName: string;
      kind: 'face';
      /** World-space triangles of the first flat face (9 numbers per triangle). */
      faceTriangles: Float32Array;
      normal: Vec3;
      /** World-space point clicked on the face. Used for hole placement. */
      point: Vec3;
      /** Total area of the picked faces in mm². */
      area: number;
      /** More than one flat face picked with the Select tool. Missing = one face. */
      faces?: FlatFacePick[];
    }
  | {
      token: number;
      objectId: string;
      objectName: string;
      kind: 'round';
      /** World-space triangles of the round face. */
      faceTriangles: Float32Array;
      face: FaceRef;
      radius: number;
    }
  | {
      token: number;
      objectId: string;
      objectName: string;
      kind: 'edge';
      /** The picked edge (the seed of the chain). */
      edge: SharpEdge;
      /** The picked edge and every edge that continues it (a curved rim or bent edge). */
      edges: SharpEdge[];
    };

export interface DirectState {
  /** Extrude distance for the Face & edge tool in mm. Negative pushes a face in. */
  directDist: number;
  /** Chamfer size or round radius for the Face & edge tool in mm. */
  directSize: number;
  /** Facets in the round arc for the Face & edge tool (1 to 32). */
  directSegments: number;
  /** Angle limit in degrees for sharp edge picking in the Face & edge tool (5 to 85). */
  directAngle: number;
  /** Tilt of a replaced face in degrees around the two axes in the face plane. */
  faceTiltX: number;
  faceTiltY: number;
  /** Hole settings for the Face & edge tool. */
  holeDiameter: number;
  holeDepth: number;
  holeThrough: boolean;
  /** Start and end radii of a variable fillet in mm. */
  varRadiusStart: number;
  varRadiusEnd: number;
  /** Face or edge picked with the Face & edge or Select tool. */
  directSelection: DirectSelection | null;

  /** Pick the face or edge under the pointer for the Face & edge or Select tool. null clears the pick. */
  pickDirect: (objectId: string | null, faceIndex: number, point: Vec3, preferEdge: boolean, additive?: boolean) => void;
  /** Pick flat faces on one object from a box drag with the Select tool. */
  selectFaces: (objectId: string | null, faceIndices: number[], additive?: boolean) => void;
  /** Pick sharp edges on one object from a box drag with the Select tool. */
  selectEdges: (objectId: string | null, edges: SharpEdge[], additive?: boolean) => void;
  clearDirectSelection: () => void;
  /** Apply one direct edit to the picked face or edge. Positive extrude goes out, negative goes in. */
  applyDirectEdit: (op: DirectEditOp, amount: number) => void;
  /** Change the amount of a feature in the list and rebuild the model from its base shape. */
  updateDirectFeature: (objectId: string, featureId: string, amount: number) => void;
  /** Change other fields of a feature (start radius, tilt, depth, through) and rebuild. */
  patchDirectFeature: (
    objectId: string,
    featureId: string,
    patch: { amount?: number; startRadius?: number; tiltX?: number; tiltY?: number; depth?: number; through?: boolean },
  ) => void;
  /** Remove a feature from the list and rebuild the model. */
  removeDirectFeature: (objectId: string, featureId: string) => void;
  /** Set the Face & edge extrude distance in mm. */
  setDirectDist: (v: number) => void;
  /** Set the Face & edge edge size in mm (0.2 or more). */
  setDirectSize: (v: number) => void;
  /** Set the number of facets in a round edge arc (1 to 32). */
  setDirectSegments: (v: number) => void;
  /** Set the sharp edge angle limit in degrees (5 to 85). */
  setDirectAngle: (v: number) => void;
  setFaceTiltX: (v: number) => void;
  setFaceTiltY: (v: number) => void;
  setHoleDiameter: (v: number) => void;
  setHoleDepth: (v: number) => void;
  setHoleThrough: (v: boolean) => void;
  setVarRadiusStart: (v: number) => void;
  setVarRadiusEnd: (v: number) => void;
}
