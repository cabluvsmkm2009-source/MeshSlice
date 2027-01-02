// Types shared by the 3D view modules: the state that it reads and the callbacks that it sends.
import type { ParsedGcode } from '../../core/parseGcode';
import type { SharpEdge } from '../../core/direct';
import type { Feature, Vec3 } from '../../core/types';
import type { PaintFeature, SupportPaintMode } from '../../core/paint';
import type { PreflightMap } from '../../core/preflight';
import type { SculptBrush } from '../../core/sculpt';
import type {
  DirectSelection,
  GizmoMode,
  PendingXform,
  PreflightMarker,
  SceneObject,
  SculptPointer,
  Tool,
  TransformUpdate,
} from '../store-types';

export interface ViewportCallbacks {
  onSelect: (id: string | null, additive: boolean) => void;
  onSelectMany: (ids: string[], additive: boolean) => void;
  onSelectFaces: (objectId: string | null, faceIndices: number[], additive: boolean) => void;
  onSelectEdges: (objectId: string | null, edges: SharpEdge[], additive: boolean) => void;
  onObjectChange: (id: string, xf: { position: Vec3; rotation: Vec3; scale: Vec3 }) => void;
  onTransformsChange: (updates: TransformUpdate[]) => void;
  onPendingChange: (xf: PendingXform) => void;
  onLayFlat: (id: string, normal: Vec3) => void;
  onMeasurePoint: (point: Vec3) => void;
  onSketchPoint: (point: [number, number]) => void;
  onPaint: (id: string, tris: Float32Array, color: string, erase: boolean, stroke: number) => void;
  onSupportPaint: (id: string, tris: Float32Array, mode: SupportPaintMode, erase: boolean, stroke: number) => void;
  onFeaturePaint: (id: string, tris: Float32Array, feature: PaintFeature, erase: boolean, stroke: number) => void;
  onErasePaint: (id: string, tris: Float32Array, stroke: number) => void;
  onDirectPick: (id: string | null, faceIndex: number, point: Vec3, preferEdge: boolean, additive: boolean) => void;
  /** Pointer events of the sculpt tool: a dab, a grab drag or the end of a stroke. */
  onSculptPointer: (p: SculptPointer) => void;
}

export interface ViewportState {
  objects: SceneObject[];
  selectedId: string | null;
  selectedIds: string[];
  mode: 'model' | 'preview';
  tool: Tool;
  pending: PendingXform;
  gizmoMode: GizmoMode;
  /** Drag speed of the Move, Rotate and Scale gizmo: below 1 is slower (finer), above 1 is faster. */
  gizmoSpeed: number;
  bedX: number;
  bedY: number;
  preview: ParsedGcode | null;
  previewLayer: number;
  hiddenFeatures: Feature[];
  showGhost: boolean;
  /** Show the outer wall start points. */
  showSeams?: boolean;
  /** Print simulation is running: show the printed path up to simTime and the nozzle marker. */
  simulating: boolean;
  simTime: number;
  simTotal: number;
  measurePoints: Vec3[];
  /** Warning points from the pre-slice check, shown on the model. */
  preflightMarkers: PreflightMarker[];
  /** Colored analysis map shown over the models, or null. */
  preflightMap: PreflightMap | null;
  /** Height of the Checks layer view in mm: the models are cut above it, or null to show the whole models. */
  checkLayerZ: number | null;
  sketchPoints: [number, number][];
  paintColor: string;
  /** Support mode of the paint tool: null = color paint. */
  paintSupport: SupportPaintMode | null;
  /** Feature mask of the paint tool: seam or fuzzy skin, null = color paint. */
  paintFeature: PaintFeature | null;
  /** Paint brush radius in mm. */
  paintRadius: number;
  directSelection: DirectSelection | null;
  /** Angle limit in degrees for sharp edge picking. */
  directAngle: number;
  /** Active sculpt brush: Grab drags, the others dab. */
  sculptBrush: SculptBrush;
  /** Brush radius in mm, shown as a ring on the model. */
  sculptRadius: number;
}
