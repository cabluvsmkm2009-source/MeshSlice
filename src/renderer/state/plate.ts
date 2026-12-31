// The plates: models, selection, moving and copying them, undo, and the project file.
import type { ThreeMfImport } from '../../core/threemf';
import type { Vec3 } from '../../core/types';
import type { RecoveryInfo } from '../../shared/recovery';
import type { ShapeKind } from '../scene';
import type { PlateRecord, SceneObject, Snapshot, TransformUpdate } from './scene';

export type GizmoMode = 'translate' | 'rotate' | 'scale';

/** Options for the Pattern tool: a row of copies or a ring of copies around the plate middle. */
export interface PatternOptions {
  mode: 'linear' | 'circular';
  /** Total number of items, including the selected one (2 to 50). */
  count: number;
  /** Linear mode: spacing between copies in mm on X, Y and Z. */
  dx: number;
  dy: number;
  dz: number;
  /** Circular mode: angle between two copies in degrees (-360 to 360, not zero). 360 / count makes an even full circle. */
  angle: number;
  /** Circular mode: X of the turn center on the plate in mm. Missing = middle of the plate. */
  cx?: number;
  /** Circular mode: Y of the turn center on the plate in mm. Missing = middle of the plate. */
  cy?: number;
}

/** What the Select tool picks when you drag a box. */
export type SelectMode = 'objects' | 'faces' | 'edges';

export interface PlateState {
  objects: SceneObject[];
  selectedId: string | null;
  selectedIds: string[];
  gizmoMode: GizmoMode;
  /** Drag speed of the Move, Rotate and Scale gizmo: 1 = normal, below 1 = finer, above 1 = faster. */
  gizmoSpeed: number;
  /** Unsaved work found from an earlier session; the prompt offers to restore it. */
  recovery: RecoveryInfo | null;
  projectName: string;
  dirty: boolean;
  past: Snapshot[];
  future: Snapshot[];
  recentProjects: string[];
  /** Plates other than the active plate. The active plate uses objects and settings. */
  otherPlates: PlateRecord[];
  activePlateId: string;
  activePlateName: string;
  /** What the Select tool picks when you drag a box: objects, faces or edges. */
  selectMode: SelectMode;

  undo: () => void;
  redo: () => void;
  setGizmoMode: (m: GizmoMode) => void;
  setGizmoSpeed: (v: number) => void;
  select: (id: string | null, additive?: boolean) => void;
  /** Select a group of objects from a box drag. additive toggles the given objects in the selection. */
  selectMany: (ids: string[], additive?: boolean) => void;
  /** Switch the Select tool between objects, faces and edges. */
  setSelectMode: (mode: SelectMode) => void;
  addShape: (kind: ShapeKind) => void;
  importFiles: (files: { name: string; ext: string; data: Uint8Array; path?: string }[]) => Promise<void>;
  /** Open a 3MF project file (plates, colors, paint and settings) as the current project. */
  import3mfProject: (file: { name: string; data: Uint8Array }, parsed?: ThreeMfImport) => Promise<void>;
  /** Import an SVG logo as one extruded solid, scaled to the given width and thickness in mm. */
  importSvg: (file: { name: string; data: Uint8Array }, width: number, depth: number) => Promise<void>;
  updateTransform: (id: string, patch: Partial<Pick<SceneObject, 'position' | 'rotation' | 'scale'>>) => void;
  updateTransforms: (updates: TransformUpdate[]) => void;
  toggleVisible: (id: string) => void;
  remove: (id: string) => void;
  removeMany: (ids: string[]) => void;
  duplicate: (id: string) => void;
  duplicateMany: (ids: string[]) => void;
  dropToBed: (id: string) => void;
  centerOnPlate: (id: string) => void;
  autoArrange: () => void;
  /** Turn the model so the face with the least overhang area rests on the bed. */
  autoOrient: (id: string) => void;
  mirror: (id: string, axis: 0 | 1 | 2) => void;
  /** Add copies of the selected model in a row or a ring around the plate middle. */
  pattern: (opts: PatternOptions) => void;
  addPart: (partId: string) => void;
  /** Add a calibration test print, centered on the plate. */
  addCalibration: (id: string) => void;
  layFlat: (id: string, normal: Vec3) => void;
  /** Change what an object is: a printed model, a negative volume or a modifier part. */
  setObjectRole: (id: string, role: 'model' | 'negative' | 'modifier') => void;
  alignSelection: (axis: 0 | 1 | 2) => void;
  distributeSelection: (axis: 0 | 1) => void;
  addPlate: () => void;
  switchPlate: (id: string) => void;
  renamePlate: (name: string) => void;
  deletePlate: (id: string) => void;
  saveProject: () => Promise<void>;
  openProject: () => Promise<void>;
  openProjectPath: (filePath: string) => Promise<void>;
  /** Look for a recovery copy from an earlier session and show the prompt. */
  checkRecovery: () => Promise<void>;
  /** Restore the recovered work into the plate. */
  recoverUnsaved: () => Promise<void>;
  /** Throw the recovery copy away. */
  discardRecovery: () => Promise<void>;
}
