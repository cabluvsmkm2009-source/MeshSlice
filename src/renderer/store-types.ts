// Store types and state shape. Kept in their own file so store.ts stays readable.
import type { Manifold } from 'manifold-3d';
import type { ExternalEngine, Feature, GcodeFlavor, HeightRange, ObjectSettings, PrintSettings, SliceEngine, Vec3 } from '../core/types';
import type { SharpEdge } from '../core/direct';
import type { SupportPaintMode } from '../core/paint';
import type { SculptBrush } from '../core/sculpt';
import type { JointStyle } from '../core/split';
import type { ThreeMfImport } from '../core/threemf';
import type { ParsedGcode } from '../core/parseGcode';
import type { SliceStats } from '../core/slicer';
import type { MaterialPreset, PrinterPreset } from '../core/presets';
import type { PrintJob } from '../shared/print';
import type { RecoveryInfo } from '../shared/recovery';
import type {
  ExternalSlicer,
  FontFile,
  ObicoAction,
  ObicoListResult,
  PrinterAction,
  PrinterConfig,
  PrinterStatus,
  PrinterTestResult,
  SlicerDownloadInfo,
  SlicerDownloadProgress,
  SpoolmanListResult,
  UpdateCheckResult,
  UpdateProgress,
} from '../shared/api';
import type { ShapeKind } from './scene';

export type BoolOp = 'add' | 'subtract' | 'intersect';
export type GizmoMode = 'translate' | 'rotate' | 'scale';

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
  /** Painted areas with their own color (local space triangles, same units as the manifold). */
  paint?: { color: string; positions: Float32Array }[];
  /** Support enforcer and blocker paint (local space triangles). Enforce adds support below the faces; block removes it. */
  supportPaint?: { mode: SupportPaintMode; positions: Float32Array }[];
  /** Solid before the first direct edit, in the base frame. Kept while the feature list exists. */
  base?: Manifold;
  /** Direct edits in order. Changing an amount rebuilds the shape from `base`. */
  features?: DirectFeature[];
  /** Position of the base-frame origin in plate coordinates (rotation 0, scale 1). */
  featureOrigin?: Vec3;
}

/** One direct edit in the feature list of an object. Picks are in the base frame. */
export type DirectFeature =
  | {
      id: string;
      kind: 'extrude';
      amount: number;
      /** Face triangles in base-frame coordinates (9 numbers per triangle). */
      faceTriangles: Float32Array;
      normal: Vec3;
    }
  | {
      id: string;
      kind: 'chamfer' | 'round';
      amount: number;
      /** Edge or edge chain in base-frame coordinates. */
      edges: SharpEdge[];
      /** Round only: facets in the round arc (1 to 32). */
      segments?: number;
    };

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
  | { kind: 'paint'; erase: boolean; support?: SupportPaintMode | null }
  | { kind: 'direct' }
  | { kind: 'sculpt' };

/** One pointer event from the 3D view while the sculpt tool is on. Points are in plate coordinates. */
export interface SculptPointer {
  phase: 'start' | 'move' | 'end';
  point: Vec3 | null;
  normal: Vec3 | null;
  /** Drag vector in mm for the Grab brush. */
  delta: Vec3 | null;
}

export type DirectEditOp = 'extrude' | 'chamfer' | 'round';

/** A flat face or a sharp edge of a model, picked with the Face & edge tool. */
export type DirectSelection =
  | {
      /** Changes on every pick, so the view redraws the highlight. */
      token: number;
      objectId: string;
      objectName: string;
      kind: 'face';
      /** World-space triangles of the flat face (9 numbers per triangle). */
      faceTriangles: Float32Array;
      normal: Vec3;
      area: number;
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

export const PALETTE = ['#6ea8fe', '#f4a261', '#2dd4bf', '#c084fc', '#fb7185', '#93c5fd', '#facc15'];
export const DEG = Math.PI / 180;
let counter = 0;
export const uid = () => `obj_${++counter}_${Math.random().toString(36).slice(2, 7)}`;
export const plateUid = () => `plate_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

export interface Notice {
  kind: 'info' | 'error';
  text: string;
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
}

/** Simulation state fields when no simulation runs. */
export const SIM_OFF = { simulating: false, simPlaying: false, simTime: 0, simTotal: 0 };

export interface AppState {
  objects: SceneObject[];
  selectedId: string | null;
  selectedIds: string[];
  mode: 'model' | 'preview';
  settings: PrintSettings;
  tool: Tool;
  pending: PendingXform;
  gizmoMode: GizmoMode;
  /** Drag speed of the Move, Rotate and Scale gizmo: 1 = normal, below 1 = finer, above 1 = faster. */
  gizmoSpeed: number;
  preview: ParsedGcode | null;
  previewLayer: number;
  /** Feature types (skirt, brim, travel, ...) hidden in the preview. */
  hiddenFeatures: Feature[];
  /** Show the dim outline of the path that is not printed yet during the print simulation. */
  showGhost: boolean;
  /** Print simulation: true while the simulation controls are active. */
  simulating: boolean;
  simPlaying: boolean;
  /** Simulated print time in seconds. */
  simTime: number;
  /** Total simulated print time in seconds. */
  simTotal: number;
  /** Playback speed: print seconds that pass per real second. */
  simSpeed: number;
  gcode: string | null;
  sliceStats: SliceStats | null;
  sliceSource: string | null;
  busy: boolean;
  /** Text shown in the busy overlay while a shape operation runs. Empty for slicing. */
  busyText: string;
  notice: Notice | null;
  detectedSlicers: ExternalSlicer[];
  /** Official downloads that work on this system. */
  slicerDownloads: SlicerDownloadInfo[];
  /** Progress of a running slicer download; null when none runs. */
  slicerProgress: SlicerDownloadProgress | null;
  /** Saved printers (OctoPrint or Moonraker) and the selected one. */
  printers: PrinterConfig[];
  activePrinterId: string;
  /** Fonts added for the Text tool. Their copies live in the app data folder. */
  userFonts: FontFile[];
  /** Font picked for the Text tool: 'block' or an id from userFonts. */
  textFontId: string;
  /** Path of the OpenSCAD program ('' when not set). */
  openScadPath: string;
  /** Parameter overrides for OpenSCAD renders, for example "size=30; holes=4". */
  openScadParams: string;
  /** Version text from the last OpenSCAD check; '' when not found or not checked. */
  openScadVersion: string;
  /** True after an OpenSCAD check ran for the current path. */
  openScadChecked: boolean;
  /** Address of the update feed (latest.json), or '' when not set. */
  updateFeedUrl: string;
  /** Check the update feed when MeshSlice starts. */
  updateAutoCheck: boolean;
  /** Answer of the last update check; null before the first check. */
  updateInfo: UpdateCheckResult | null;
  updateChecking: boolean;
  updateDownloading: boolean;
  updateProgress: UpdateProgress | null;
  /** Update file that was downloaded and verified, ready to install. */
  downloadedUpdate: { filePath: string; version: string } | null;
  /** Text from the last install try (for example the file path in a dev copy). */
  updateInstallMessage: string;
  /** New version found by the start check; the app asks if the user wants to install it. */
  updatePrompt: { version: string; currentVersion: string } | null;
  /** Filament price per kilogram, used for job cost. */
  filamentPricePerKg: number;
  printHistory: PrintJob[];
  printStatus: PrinterStatus | null;
  /** True while the Print dialog is open. */
  printWatching: boolean;
  /** Unsaved work found from an earlier session; the prompt offers to restore it. */
  recovery: RecoveryInfo | null;
  projectName: string;
  dirty: boolean;
  past: Snapshot[];
  future: Snapshot[];
  printerPreset: string;
  materialPreset: string;
  userPrinterPresets: PrinterPreset[];
  userMaterialPresets: MaterialPreset[];
  /** Printer preset ids picked last, newest first (shown in the Recent group of the Printer list). */
  recentPrinterPresets: string[];
  recentProjects: string[];
  /** Plates other than the active plate. The active plate uses objects and settings. */
  otherPlates: PlateRecord[];
  activePlateId: string;
  activePlateName: string;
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
  /** Height of the extruded sketch in mm. */
  sketchHeight: number;
  /** Extrude distance for the Face & edge tool in mm. Negative pushes a face in. */
  directDist: number;
  /** Chamfer size or round radius for the Face & edge tool in mm. */
  directSize: number;
  /** Facets in the round arc for the Face & edge tool (1 to 32). */
  directSegments: number;
  /** Angle limit in degrees for sharp edge picking in the Face & edge tool (5 to 85). */
  directAngle: number;
  /** Face or edge picked with the Face & edge tool. */
  directSelection: DirectSelection | null;
  /** Active brush of the sculpt tool. */
  sculptBrush: SculptBrush;
  /** Brush radius of the sculpt tool in mm. */
  sculptRadius: number;
  /** Brush strength of the sculpt tool (-1 to 1). Negative strength pushes in for Inflate and Pinch. */
  sculptStrength: number;
  /** Voxel size of the sculpt remesh in mm (0.5 to 20). */
  sculptVoxel: number;

  setNotice: (n: Notice | null) => void;
  setSettings: (patch: Partial<PrintSettings>) => void;
  /** Switch the slicing engine and pick a program path that belongs to it. */
  selectEngine: (engine: SliceEngine) => void;
  setFlavor: (flavor: GcodeFlavor) => void;
  undo: () => void;
  redo: () => void;
  applyPrinterPreset: (id: string) => void;
  applyMaterialPreset: (id: string) => void;
  savePrinterPreset: (name: string) => void;
  saveMaterialPreset: (name: string) => void;
  /** Read settings from a PrusaSlicer .ini, an OrcaSlicer .json or a MeshSlice settings file. */
  importSettingsProfile: () => Promise<void>;
  /** Save all current settings to a MeshSlice settings .json file. */
  exportSettingsProfile: () => Promise<void>;
  deletePrinterPreset: (id: string) => void;
  deleteMaterialPreset: (id: string) => void;
  toggleObjectCustom: (id: string, enabled: boolean) => void;
  patchObjectSettings: (id: string, patch: Partial<ObjectSettings>) => void;
  /** Add a height range modifier to an object, filling it with the current layer height and object settings. */
  addHeightRange: (id: string) => void;
  patchHeightRange: (id: string, rangeId: string, patch: Partial<HeightRange>) => void;
  removeHeightRange: (id: string, rangeId: string) => void;
  setMode: (m: 'model' | 'preview') => void;
  setGizmoMode: (m: GizmoMode) => void;
  setGizmoSpeed: (v: number) => void;
  select: (id: string | null, additive?: boolean) => void;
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
  smooth: (id: string) => void;
  simplify: (id: string) => void;
  /** Check the mesh and repair it: close holes, fix flipped normals, remove bad triangles. */
  repairMesh: (id: string) => void;
  mirror: (id: string, axis: 0 | 1 | 2) => void;
  /** Add copies of the selected model in a row or a ring around the plate middle. */
  pattern: (opts: PatternOptions) => void;
  /** Split the selected model into one object for each separate piece. */
  splitParts: (id: string) => void;
  /** Cut a model that is too big for the bed into parts that fit, with flat, pin or tab joints. */
  splitForBed: (id: string, opts: { joint: JointStyle; gap: number; jointSize?: number; cutPosition?: number }) => void;
  startTool: (tool: Tool) => void;
  cancelTool: () => void;
  /** Pick the face or edge under the pointer for the Face & edge tool. null clears the pick. */
  pickDirect: (objectId: string | null, faceIndex: number, point: Vec3, preferEdge: boolean, additive?: boolean) => void;
  clearDirectSelection: () => void;
  /** Apply one direct edit to the picked face or edge. Positive extrude goes out, negative goes in. */
  applyDirectEdit: (op: DirectEditOp, amount: number) => void;
  /** Change the amount of a feature in the list and rebuild the model from its base shape. */
  updateDirectFeature: (objectId: string, featureId: string, amount: number) => void;
  /** Remove a feature from the list and rebuild the model. */
  removeDirectFeature: (objectId: string, featureId: string) => void;
  /** Choose which side of the cut plane to keep while the cut tool is active. */
  setCutKeep: (keep: CutKeep) => void;
  setPending: (p: Partial<PendingXform>) => void;
  applyTool: () => void;
  sliceNow: () => Promise<void>;
  exportModelStl: () => Promise<void>;
  exportModelObj: () => Promise<void>;
  exportModel3mf: () => Promise<void>;
  exportSelectedFiles: () => Promise<void>;
  exportGcode: () => Promise<void>;
  addPart: (partId: string) => void;
  /** Add a calibration test print, centered on the plate. */
  addCalibration: (id: string) => void;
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
  layFlat: (id: string, normal: Vec3) => void;
  addMeasurePoint: (point: Vec3) => void;
  clearMeasure: () => void;
  addSketchPoint: (p: [number, number]) => void;
  undoSketchPoint: () => void;
  setPaintColor: (color: string) => void;
  /** Switch the paint tool between paint and erase. Updates a running paint tool. */
  setPaintErase: (erase: boolean) => void;
  /** Switch the paint tool to support enforcer or blocker paint, or null for color paint. Updates a running paint tool. */
  setPaintSupport: (mode: SupportPaintMode | null) => void;
  /** Set the sketch height in mm (0.2 to 1000). */
  setSketchHeight: (v: number) => void;
  /** Pick the active sculpt brush. */
  setSculptBrush: (b: SculptBrush) => void;
  /** Set the sculpt brush radius in mm (1 to 200). */
  setSculptRadius: (v: number) => void;
  /** Set the sculpt brush strength (-1 to 1). */
  setSculptStrength: (v: number) => void;
  /** Set the voxel size in mm for the next voxel remesh (0.5 to 20). */
  setSculptVoxel: (v: number) => void;
  /** Voxel remesh the sculpted model again at the current voxel size. */
  remeshSculpt: () => void;
  /** Pointer event from the 3D view in sculpt mode: one dab or a grab drag. */
  sculptPointer: (p: SculptPointer) => void;
  /** Set the Face & edge extrude distance in mm. */
  setDirectDist: (v: number) => void;
  /** Set the Face & edge edge size in mm (0.2 or more). */
  setDirectSize: (v: number) => void;
  /** Set the number of facets in a round edge arc (1 to 32). */
  setDirectSegments: (v: number) => void;
  /** Set the sharp edge angle limit in degrees (5 to 85). */
  setDirectAngle: (v: number) => void;
  /** Paint or erase triangles on an object (9 local-space numbers each). One stroke is one undo step. */
  paintTriangles: (id: string, tris: ArrayLike<number>, color: string, erase?: boolean, stroke?: number | string) => void;
  /** Paint or erase support enforcer or blocker paint on triangles (9 local-space numbers each). One stroke is one undo step. */
  paintSupportTriangles: (
    id: string,
    tris: ArrayLike<number>,
    mode: SupportPaintMode,
    erase?: boolean,
    stroke?: number | string,
  ) => void;
  /** Remove all paint and support paint from an object. */
  clearPaint: (id: string) => void;
  extrudeSketch: (height: number) => void;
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
  detectSlicers: () => Promise<void>;
  loadSlicerDownloads: () => Promise<void>;
  setOpenScadPath: (path: string) => void;
  setOpenScadParams: (params: string) => void;
  /** Check the OpenSCAD program path (or the usual install places) and remember what was found. */
  detectOpenScad: () => Promise<void>;
  /** Find OpenSCAD and tell the user what happened. */
  findOpenScad: () => Promise<void>;
  setUpdateFeedUrl: (url: string) => void;
  setUpdateAutoCheck: (on: boolean) => void;
  /** Read the update feed. silent hides errors and the "up to date" notice (start check). */
  checkForUpdate: (silent?: boolean) => Promise<void>;
  /** Download the update found by the last check. */
  downloadUpdate: () => Promise<void>;
  /** Start the downloaded update installer and close the app. */
  installDownloadedUpdate: () => Promise<void>;
  /** Close the start-up "update available" prompt. */
  dismissUpdatePrompt: () => void;
  downloadSlicer: (engine: ExternalEngine) => Promise<void>;
  savePrinter: (cfg: PrinterConfig) => void;
  removePrinter: (id: string) => void;
  setActivePrinter: (id: string) => void;
  setFilamentPricePerKg: (v: number) => void;
  clearPrintHistory: () => void;
  testPrinter: (cfg: PrinterConfig) => Promise<PrinterTestResult>;
  /** List the printers in an Obico account, for the printer settings form. */
  obicoPrinters: (url: string, token: string) => Promise<ObicoListResult>;
  /** Acknowledge an Obico failure alert or mute alerts for the rest of the current print. */
  obicoAction: (action: ObicoAction) => Promise<void>;
  /** List the spools in Spoolman, for the printer settings form. */
  spoolmanSpools: (url: string) => Promise<SpoolmanListResult>;
  /** Subtract filament the user used from the linked Spoolman spool. */
  spoolmanUse: (grams: number) => Promise<void>;
  sendPrint: () => Promise<void>;
  refreshPrinterStatus: () => Promise<void>;
  startPrintWatch: () => void;
  stopPrintWatch: () => void;
  printerAction: (action: PrinterAction) => Promise<void>;
  setPreviewLayer: (n: number) => void;
  /** Start the print simulation from the first layer and play it. */
  startSimulation: () => void;
  /** Stop the simulation and show the full preview again. */
  stopSimulation: () => void;
  setSimPlaying: (playing: boolean) => void;
  setSimSpeed: (speed: number) => void;
  /** Jump to a print time in seconds (0..simTotal). */
  seekSimulation: (timeSec: number) => void;
  /** Move the simulated time by a number of seconds (negative = back). */
  stepSimulation: (deltaSec: number) => void;
  /** Advance the simulation while it plays; dt is real elapsed seconds. */
  advanceSimulation: (dtSec: number) => void;
  /** Show or hide one feature type in the preview. */
  toggleFeature: (f: Feature) => void;
  setShowGhost: (v: boolean) => void;
}

