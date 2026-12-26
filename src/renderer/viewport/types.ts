// Types shared by the 3D view modules: the state that it reads and the callbacks that it sends.
import type { ParsedGcode } from '../../core/parseGcode';
import type { Feature, Vec3 } from '../../core/types';
import type {
  DirectSelection,
  GizmoMode,
  PendingXform,
  SceneObject,
  Tool,
  TransformUpdate,
} from '../store-types';

export interface ViewportCallbacks {
  onSelect: (id: string | null, additive: boolean) => void;
  onObjectChange: (id: string, xf: { position: Vec3; rotation: Vec3; scale: Vec3 }) => void;
  onTransformsChange: (updates: TransformUpdate[]) => void;
  onPendingChange: (xf: PendingXform) => void;
  onLayFlat: (id: string, normal: Vec3) => void;
  onMeasurePoint: (point: Vec3) => void;
  onSketchPoint: (point: [number, number]) => void;
  onPaint: (id: string, tris: Float32Array, color: string, erase: boolean, stroke: number) => void;
  onDirectPick: (id: string | null, faceIndex: number, point: Vec3, preferEdge: boolean) => void;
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
  /** Print simulation is running: show the printed path up to simTime and the nozzle marker. */
  simulating: boolean;
  simTime: number;
  simTotal: number;
  measurePoints: Vec3[];
  sketchPoints: [number, number][];
  paintColor: string;
  directSelection: DirectSelection | null;
}
