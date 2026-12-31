// The tools of the 3D view: cut, measure, sketch, paint, text, repair and splitting.
import type { PaintFeature, SupportPaintMode } from '../../core/paint';
import type { JointStyle } from '../../core/split';
import type { Vec3 } from '../../core/types';
import type { FontFile } from '../../shared/api';
import type { ShapeKind } from '../scene';
import type { SelectMode } from './plate';
import type { PendingXform } from './scene';

export type BoolOp = 'add' | 'subtract' | 'intersect';

/** Which half of a plane cut to keep: both, the + side (arrow side) or the - side. */
export type CutKeep = 'both' | 'pos' | 'neg';

export type Tool =
  | null
  | { kind: 'boolean'; shape: ShapeKind; op: BoolOp; operandId?: string }
  | { kind: 'cut'; keep?: CutKeep }
  | { kind: 'blocker' }
  | { kind: 'layflat' }
  | { kind: 'measure' }
  | { kind: 'sketch' }
  | { kind: 'paint'; erase: boolean; support?: SupportPaintMode | null; feature?: PaintFeature | null }
  | { kind: 'direct' }
  | { kind: 'select'; mode: SelectMode }
  | { kind: 'sculpt' };

export interface ToolState {
  tool: Tool;
  pending: PendingXform;
  /** Fonts added for the Text tool. Their copies live in the app data folder. */
  userFonts: FontFile[];
  /** Font picked for the Text tool: 'block' or an id from userFonts. */
  textFontId: string;
  /** Points clicked with the measure tool: 0, 1 or 2 points. */
  measurePoints: Vec3[];
  /** Corners of the polygon sketch on the bed (plate X/Y in mm). */
  sketchPoints: [number, number][];
  /** Color used by the paint tool (#rrggbb). */
  paintColor: string;
  /** Paint tool mode: true removes paint. Kept while the tool is off. */
  paintErase: boolean;
  /** Paint tool support mode: 'enforce' or 'block' paints support modifiers instead of color. null = color paint. */
  paintSupport: SupportPaintMode | null;
  /** Paint tool feature mode: 'seam' or 'fuzzy' paints slicer feature masks instead of color. null = color paint. */
  paintFeature: PaintFeature | null;
  /** Paint brush radius in mm. The brush paints all triangles near the click point. */
  paintRadius: number;
  /** Connector style of the Plane cut tool. */
  cutJoint: JointStyle;
  /** Gap around cut connectors in mm. */
  cutGap: number;
  /** Base size of cut connectors in mm. */
  cutJointSize: number;
  /** Height of the extruded sketch in mm. */
  sketchHeight: number;

  smooth: (id: string) => void;
  simplify: (id: string) => void;
  /** Check the mesh and repair it: close holes, fix flipped normals, remove bad triangles. */
  repairMesh: (id: string) => Promise<void>;
  /** Mark downward overhang faces to enforce support and turn support on. */
  makeOverhangsPrintable: (id: string) => void;
  /** Split the selected model into one object for each separate piece. */
  splitParts: (id: string) => void;
  /** Cut a model that is too big for the bed into parts that fit, with flat, pin or tab joints. */
  splitForBed: (id: string, opts: { joint: JointStyle; gap: number; jointSize?: number; cutPosition?: number; smart?: boolean }) => void;
  startTool: (tool: Tool) => void;
  cancelTool: () => void;
  /** Choose which side of the cut plane to keep while the cut tool is active. */
  setCutKeep: (keep: CutKeep) => void;
  setPending: (p: Partial<PendingXform>) => void;
  applyTool: () => void;
  /** Add a font file for the Text tool. Returns the new entry, or null when canceled or failed. */
  addFont: () => Promise<FontFile | null>;
  /** Pick the font for the Text tool. Unknown ids fall back to the block font. */
  setTextFont: (id: string) => void;
  /** Remove an added font from the list and delete its saved copy. */
  removeFont: (id: string) => Promise<void>;
  addTextObject: (text: string, height: number, depth: number, fontId?: string) => Promise<void>;
  embossText: (id: string, text: string, height: number, depth: number, fontId?: string) => Promise<void>;
  hollow: (id: string, wall: number, drain?: { diameter: number; count?: number }) => Promise<void>;
  fillet: (id: string, radius: number) => Promise<void>;
  chamfer: (id: string, size: number) => Promise<void>;
  addMeasurePoint: (point: Vec3) => void;
  clearMeasure: () => void;
  addSketchPoint: (p: [number, number]) => void;
  undoSketchPoint: () => void;
  setPaintColor: (color: string) => void;
  /** Switch the paint tool between paint and erase. Updates a running paint tool. */
  setPaintErase: (erase: boolean) => void;
  /** Switch the paint tool to support enforcer or blocker paint, or null for color paint. Updates a running paint tool. */
  setPaintSupport: (mode: SupportPaintMode | null) => void;
  /** Switch the paint tool to seam or fuzzy skin paint, or null for color paint. Updates a running paint tool. */
  setPaintFeature: (feature: PaintFeature | null) => void;
  /** Set the paint brush radius in mm (0.5 to 50). */
  setPaintRadius: (v: number) => void;
  /** Pick the connector style of the Plane cut tool. */
  setCutJoint: (joint: JointStyle) => void;
  setCutGap: (v: number) => void;
  setCutJointSize: (v: number) => void;
  /** Auto-orient, split to fit the bed with snap connectors and lay the parts out on the plate. */
  autoSplitConnect: (id: string) => void;
  /** Paint seam or fuzzy skin triangles (feature mask) or erase them. */
  paintFeatureTriangles: (id: string, tris: Float32Array, feature: PaintFeature, erase?: boolean, stroke?: number) => void;
  /** Erase color, support, seam and fuzzy paint from the given triangles. */
  erasePaintTriangles: (id: string, tris: Float32Array, stroke?: number) => void;
  /** Set the sketch height in mm (0.2 to 1000). */
  setSketchHeight: (v: number) => void;
  /** Apply box-projected UV coordinates to the selected model, or clear them. */
  setBoxUv: (on: boolean) => void;
  /** Paint or erase triangles on an object (9 local-space numbers each). One stroke is one undo step. */
  paintTriangles: (id: string, tris: ArrayLike<number>, color: string, erase?: boolean, stroke?: number | string) => void;
  /** Paint or erase support enforcer or blocker paint on triangles (9 local-space numbers each). One stroke is one undo step. */
  paintSupportTriangles: (id: string, tris: ArrayLike<number>, mode: SupportPaintMode, erase?: boolean, stroke?: number | string) => void;
  /** Remove all paint and support paint from an object. */
  clearPaint: (id: string) => void;
  extrudeSketch: (height: number) => void;
}
