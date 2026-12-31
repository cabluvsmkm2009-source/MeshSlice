// What a plate is made of: models, their direct edits, plates and undo steps.
import type { CadPart } from '../../core/cadPart';
import type { SharpEdge } from '../../core/direct';
import type { AssemblyJoint, Configuration } from '../../core/engineering';
import type { SupportPaintMode } from '../../core/paint';
import type { HeightRange, ObjectSettings, PrintSettings, Vec3 } from '../../core/types';
import type { Manifold } from 'manifold-3d';

export interface SceneObject {
  id: string;
  name: string;
  color: string;
  manifold: Manifold;
  position: Vec3;
  rotation: Vec3; // degrees, XYZ
  scale: Vec3;
  visible: boolean;
  /** Per-object settings; absent means the object uses the plate settings. */
  settings?: ObjectSettings;
  /** Height range modifiers (heights above the bed in mm). */
  heightRanges?: HeightRange[];
  /** True for a support blocker (not printed as a model). */
  blocker?: boolean;
  /** Negative part: subtracts its shape from models instead of printing. */
  negative?: boolean;
  /** Modifier part: applies its own settings to the part of a model it overlaps, instead of printing as its own object. */
  modifier?: boolean;
  /** Printed model that owns this negative or modifier part. */
  hostId?: string;
  /** Painted areas with their own color (local space triangles, same units as the manifold). */
  paint?: { color: string; positions: Float32Array }[];
  /** Support enforcer and blocker paint (local space triangles). Enforce adds support below the faces; block removes it. */
  supportPaint?: { mode: SupportPaintMode; positions: Float32Array }[];
  /** Seam paint: the seam starts near these triangles (local space). */
  seamPaint?: Float32Array;
  /** Fuzzy skin paint: outer walls next to these triangles get fuzzy skin (local space). */
  fuzzyPaint?: Float32Array;
  /** Solid before the first direct edit, in the object's local frame. Kept while the feature list exists. */
  base?: Manifold;
  /** Direct edits in order, in the object's local frame. Changing an amount rebuilds from `base`. */
  features?: DirectFeature[];
  /** Plate position of the object when its features were last rebuilt. Kept for older files. */
  featureOrigin?: Vec3;
  /** Box-projected texture coordinates for OBJ export. */
  uv?: 'box';
  /** CAD history of the object, saved with the project. */
  cad?: CadPart;
  /** The solid that the CAD history made. When it is not the current solid, another tool changed the model. */
  cadSolid?: Manifold;
}

/** One direct edit in the feature list of an object. Picks are in the object's local frame. */
export type DirectFeature =
  | {
      id: string;
      kind: 'extrude';
      amount: number;
      /** Face triangles in local coordinates (9 numbers per triangle). */
      faceTriangles: Float32Array;
      normal: Vec3;
    }
  | {
      id: string;
      kind: 'chamfer' | 'round';
      amount: number;
      /** Edge or edge chain in local coordinates. */
      edges: SharpEdge[];
      /** Round only: facets in the round arc (1 to 32). */
      segments?: number;
    }
  | {
      id: string;
      kind: 'vround';
      /** Radius at the far end of the chain. */
      amount: number;
      /** Radius at the start of the chain. */
      startRadius: number;
      edges: SharpEdge[];
      segments?: number;
    }
  | {
      id: string;
      kind: 'replaceFace';
      /** Offset along the face normal in mm. */
      amount: number;
      /** Tilt of the new face plane in degrees around the face axes. */
      tiltX: number;
      tiltY: number;
      faceTriangles: Float32Array;
      normal: Vec3;
    }
  | {
      id: string;
      kind: 'hole';
      /** Hole diameter in mm. */
      amount: number;
      /** Depth in mm when through is false. */
      depth: number;
      through: boolean;
      point: Vec3;
      normal: Vec3;
    };

/** A saved plate: its own objects and settings. The active plate lives in objects/settings. */
export interface PlateRecord {
  id: string;
  name: string;
  objects: SceneObject[];
  settings: PrintSettings;
}

export interface PendingXform {
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
}

export interface TransformUpdate {
  id: string;
  position?: Vec3;
  rotation?: Vec3;
  scale?: Vec3;
}

/** One undo step: the plate and the settings at that moment. */
export interface Snapshot {
  objects: SceneObject[];
  settings: PrintSettings;
  selectedId: string | null;
  selectedIds: string[];
  printerPreset: string;
  materialPreset: string;
  otherPlates: PlateRecord[];
  activePlateId: string;
  activePlateName: string;
  joints: AssemblyJoint[];
  configurations: Configuration[];
}
