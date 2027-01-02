// Store types and state shape. Kept in their own file so store.ts stays readable.
import type { PrinterCare } from '../core/maintenance';
import type { PhoneAlertSettings } from '../shared/api';
import type { Question } from './ask';
import type { ResinJob, SliceProgressInfo } from './slice-plate';
import type { Theme } from './theme';
import type { OrcaPrinterEntry, OrcaPrinterOptions } from '../core/orcaCatalog';
import type { BedClearMap } from '../core/farmQueue';
import type { ClearingMap } from '../core/bedClearing';
import type { Spool } from '../core/spools';
import type { Manifold } from 'manifold-3d';
import type { ExternalEngine, Feature, GcodeFlavor, HeightRange, ObjectSettings, PrintSettings, SliceEngine, Vec3 } from '../core/types';
import type { SharpEdge } from '../core/direct';
import type { PaintFeature, SupportPaintMode } from '../core/paint';
import type { SculptBrush } from '../core/sculpt';
import type { Pt2, Sketch } from '../core/sketch';
import type { CadPart, FeatureOf, FaceRef, SolidMode } from '../core/cadPart';
import type { AnalysisMapKind, PreflightKind, PreflightMap, PreflightReport } from '../core/preflight';
import type { MeshReport, RepairOptions } from '../core/repair';
import type { CompareResult } from '../core/compare';
import type { GcodeFileCompare } from '../core/gcodeFile';
import type { CadOperation } from '../core/cad';
import type { AssemblyJoint, Configuration, GenerativeOptions, JointKind } from '../core/engineering';
import type { JointStyle } from '../core/split';
import type { ThreeMfImport } from '../core/threemf';
import type { ParsedGcode } from '../core/parseGcode';
import type { SliceStats } from '../core/slicer';
import type { MaterialPreset, PrinterPreset } from '../core/presets';
import type { PrintJob, QueueJob } from '../shared/print';
import type { RecoveryInfo } from '../shared/recovery';
import type {
  ExternalSlicer,
  FontFile,
  ObicoAction,
  ObicoListResult,
  FailureModelInfo,
  PhoneInfo,
  PrinterAction,
  PrinterConfig,
  PrinterControl,
  LibraryFile,
  PrintOutcome,
  PrintOutcomeInput,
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

/** The sketch step that is open in the sketch editor. */
export interface CadDraft {
  /** Object the step belongs to. null makes a new part. */
  objectId: string | null;
  step: FeatureOf<'solid'>;
  /** True for a step that is already in the history. */
  edit: boolean;
  /** Outline of the face the sketch lies on, as lines in sketch coordinates. */
  backdrop: Pt2[][];
}

/** New step made from the picked face or edges. */
export type CadStepRequest =
  | { kind: 'round'; size: number }
  | { kind: 'bevel'; size: number }
  | { kind: 'shell'; wall: number; open: boolean }
  | Pick<FeatureOf<'thread'>, 'kind' | 'pitch' | 'depth' | 'left'>
  | Pick<FeatureOf<'pattern'>, 'kind' | 'source' | 'how' | 'axis' | 'count' | 'spacing' | 'angle'>
  /** Another CAD part on the plate. keep leaves it there too. */
  | { kind: 'combine'; mode: SolidMode; otherId: string; keep: boolean }
  | Pick<FeatureOf<'hole'>, 'kind' | 'diameter' | 'depth' | 'through' | 'head' | 'headDiameter' | 'headDepth'>;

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

/** What the Select tool picks when you drag a box. */
export type SelectMode = 'objects' | 'faces' | 'edges';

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

/** One pointer event from the 3D view while the sculpt tool is on. Points are in plate coordinates. */
export interface SculptDetailLayer {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
}

/** One pointer event from the 3D view while the sculpt tool is on. Points are in plate coordinates. */
export interface SculptPointer {
  phase: 'start' | 'move' | 'end';
  point: Vec3 | null;
  normal: Vec3 | null;
  /** Drag vector in mm for the Grab brush. */
  delta: Vec3 | null;
}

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

/** A saved plate: its own objects and settings. The active plate lives in objects/settings. */
export interface PlateRecord {
  id: string;
  name: string;
  objects: SceneObject[];
  settings: PrintSettings;
}

/** A finished slice of one plate. It counts only while the plate still has these models and settings. */
export interface PlateSlice {
  objects: SceneObject[];
  settings: PrintSettings;
  gcode: string | null;
  resinJob: ResinJob | null;
  preview: ParsedGcode | null;
  stats: SliceStats | null;
  source: string | null;
  warnings: string[];
  grams: number | null;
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

/** What a notice's one-click fix does. */
/** A file picked or dropped for import. */
export interface ImportFile {
  name: string;
  ext: string;
  data: Uint8Array;
  path?: string;
  /** Name of the model to add; used when the file is read for slicing. */
  objectName?: string;
  /** 3MF objects to import; absent means all objects. Used by Slice anyway. */
  objectIndices?: number[];
}

export type NoticeFixKind = 'place-on-bed' | 'arrange' | 'thicken' | 'slice-anyway';

/** State of the mesh check or repair shown in the Repair panel. */
export interface RepairStatus {
  /** Object the check is for. */
  objectId: string;
  /** Name of the object, or of the anchor object when several models are repaired. */
  name: string;
  phase: 'checking' | 'repairing' | 'done' | 'error';
  /** What happens now, or the result. */
  label: string;
  /** Share of the work done, 0 to 1; null when it cannot be measured. */
  fraction: number | null;
  /** Last mesh check of the object as it is now. */
  report?: MeshReport;
  /** What the last repair changed, line by line. */
  fixed?: string[];
  /** True when the last check found nothing to repair. */
  clean?: boolean;
}

/** A one-click fix offered inside a notice message, for example move models onto the plate and slice again. */
export interface NoticeFix {
  kind: NoticeFixKind;
  /** Text of the button. */
  label: string;
  /** Slice the open plate again after the fix succeeds. */
  slice?: boolean;
  /** Slice all plates again after the fix succeeds. */
  sliceAll?: boolean;
  /** Engine override of the failed slice, used when slicing again. */
  engine?: SliceEngine;
  /** Plate with the problem; empty for the open plate. */
  plateId?: string;
  /** Open models to close for slicing when the user chooses Slice anyway. */
  files?: ImportFile[];
  /** True when Slice anyway opens a 3MF project again instead of adding models. */
  replaceProject?: boolean;
}

export interface Notice {
  kind: 'info' | 'warning' | 'error';
  text: string;
  /** Optional one-click fix shown as a button inside the message. */
  fix?: NoticeFix;
  /** Set when the notice is the live warning about models off the print plate or too big for the bed. */
  source?: 'off-plate';
}

/** A pre-slice warning point in world space, shown on the model. */
export interface PreflightMarker {
  kind: PreflightKind;
  point: Vec3;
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

/** Simulation state fields when no simulation runs. */
export const SIM_OFF = { simulating: false, simPlaying: false, simTime: 0, simTotal: 0 };

/** Camera check of one printer: watching, not watching, or a print that looks failed. */
export interface FailureNote {
  tone: 'ok' | 'warn' | 'fail';
  text: string;
  /** Picture that showed the failure. */
  frame?: string;
}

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
  /** Warnings the slicer gave about the plate shown in the preview. */
  sliceWarnings: string[];
  /** Show the outer wall start points in the preview. */
  showSeams: boolean;
  /** The slicer setup window is open. */
  setupOpen: boolean;
  /** The setup window was answered once, so it does not open by itself again. */
  setupSeen: boolean;
  /** Dark or light window colors. */
  theme: Theme;
  /** Printers OrcaSlicer has profiles for; null until loaded. */
  orcaPrinters: OrcaPrinterEntry[] | null;
  /** Profiles that fit the picked OrcaSlicer printer. */
  orcaOptions: OrcaPrinterOptions | null;
  orcaBusy: boolean;
  orcaError: string;
  busy: boolean;
  /** Text shown in the busy overlay while a shape operation runs. Empty for slicing. */
  busyText: string;
  /** The slice that runs now can be stopped with cancelSlice. */
  canCancelSlice: boolean;
  /** Progress of the slice that runs now; null when none runs. */
  sliceProgress: SliceProgressInfo | null;
  notice: Notice | null;
  /** True after the user closes the plate warning; the next move shows it again. */
  plateWarningDismissed: boolean;
  detectedSlicers: ExternalSlicer[];
  /** Official downloads that work on this system. */
  slicerDownloads: SlicerDownloadInfo[];
  /** Progress of a running slicer download; null when none runs. */
  slicerProgress: SlicerDownloadProgress | null;
  /** Saved printers (OctoPrint, Moonraker, PrusaLink or Bambu Lab) and the selected one. */
  printers: PrinterConfig[];
  activePrinterId: string;
  /** Last status of every configured printer, for the print farm dashboard. */
  printerStatuses: Record<string, PrinterStatus>;
  /** Printers that were busy at their last answer, or got a job since. A check without an answer does not change it. */
  seenBusy: Record<string, boolean>;
  /** Jobs waiting in the print queue. */
  printQueue: QueueJob[];
  /** Queued job on its way to a printer: it left the queue and is not in the history yet. */
  sendingJob: QueueJob | null;
  /** Start queued jobs by themselves when a printer becomes idle. */
  autoDispatch: boolean;
  /** Beds a person confirmed clear, by printer id. Used up by the next print and never saved. */
  bedClear: BedClearMap;
  /** Printers that are clearing their own bed after a finished print. */
  clearing: ClearingMap;
  /** Filament spools kept in MeshSlice. */
  spools: Spool[];
  /** What the camera check says about each running print, by printer id. */
  failureNotes: Record<string, FailureNote>;
  /** Failure detection model on this computer; null until checked. */
  failureModel: FailureModelInfo | null;
  /** Share of a running model download, 0 to 1; null when none runs. */
  failureModelPart: number | null;
  /** Phone view; null until checked. */
  phone: PhoneInfo | null;
  /** Alerts on the phone; null until they are loaded. */
  phoneAlerts: PhoneAlertSettings | null;
  /** Print hours and maintenance per printer id. */
  care: Record<string, PrinterCare>;
  /** Saved G-code files in the local print library, newest first. */
  printLibrary: LibraryFile[];
  /** Built-in watchdog alerts by printer id. Empty when all checks pass. */
  printAlerts: Record<string, string>;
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
  /** True while the app watches the configured printer in the background. */
  printWatching: boolean;
  /** Saved print outcomes for "Fix this print", newest first. */
  printOutcomes: PrintOutcome[];
  /** Last webcam snapshot seen while watching, kept in memory for a failure outcome. */
  printWebcamFrame: string | null;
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
  /** Result of the last pre-slice check. */
  preflight: PreflightReport | null;
  /** Warning points of the last pre-slice check, shown on the model. */
  preflightMarkers: PreflightMarker[];
  /** Analysis map shown over the models: overhang map, wall thickness map or none. */
  preflightMap: AnalysisMapKind | 'none';
  /** Colored triangles of the active analysis map. */
  preflightMapData: PreflightMap | null;
  /** Height of the Checks layer view in layers (1-based), or null when the whole model shows. */
  checkLayer: number | null;
  /** Mesh check or repair of the selected model, shown in the Repair panel. */
  repairStatus: RepairStatus | null;
  /** Answer of the last Slice Compare: current settings next to an alternate settings set. */
  sliceCompare: CompareResult | null;
  /** Answer of the last G-code file comparison: two files from any slicer. */
  gcodeCompare: GcodeFileCompare | null;
  /** Last resin mask job made by the resin slicer. */
  resinJob: ResinJob | null;
  /** Finished slices by plate, for as long as the plate stays as it was. */
  plateSlices: Record<string, PlateSlice>;
  /** The question on screen, asked with ask(). */
  question: Question | null;
  /** OrcaSlicer's other settings and their values without the user's changes. null = not read yet. */
  orcaSettings: Record<string, string> | null;
  orcaSettingsError: string;
  /** Show every OrcaSlicer setting in the groups of the settings panel. */
  showAllSettings: boolean;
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
  /** What the Select tool picks when you drag a box: objects, faces or edges. */
  selectMode: SelectMode;
  /** Active brush of the sculpt tool. */
  sculptBrush: SculptBrush;
  /** Brush radius of the sculpt tool in mm. */
  sculptRadius: number;
  /** Brush strength of the sculpt tool (-1 to 1). Negative strength pushes in for Inflate and Pinch. */
  sculptStrength: number;
  /** Voxel size of the sculpt remesh in mm (0.5 to 20). */
  sculptVoxel: number;
  /** Mirror axis of sculpt strokes: off, X, Y or Z. */
  sculptSymmetry: 'off' | 'x' | 'y' | 'z';
  /** Remesh at a finer voxel after a stroke when the brush needs more detail. */
  sculptDynamic: boolean;
  /** Detail layers of the active sculpt session. */
  sculptLayers: SculptDetailLayer[];
  /** Number of grid samples that currently have mask paint. */
  sculptMasked: number;
  /** Sketch for the next new CAD part. Saved with the project, so unfinished work is not lost. */
  sketch: Sketch;
  /** Operation for the next new CAD part. */
  cadOp: CadOperation;
  /** Sketch step that is open in the sketch editor. */
  cadDraft: CadDraft | null;
  /** True while the CAD engine works. */
  cadBusy: boolean;
  /** The last CAD change that failed. featureId marks the step in the history. */
  cadError: { objectId: string | null; featureId?: string; text: string } | null;
  /** Assembly joints that move the driven object from its anchor. */
  joints: AssemblyJoint[];
  /** Saved object configurations (position, rotation, scale, color, visibility). */
  configurations: Configuration[];

  setNotice: (n: Notice | null) => void;
  setSettings: (patch: Partial<PrintSettings>) => void;
  /** Change one OrcaSlicer setting without a control of its own. null goes back to OrcaSlicer's value. */
  setOrcaExtra: (key: string, value: string | null) => void;
  setShowAllSettings: (on: boolean) => void;
  /** Ask OrcaSlicer for all its settings with the values this plate would get. */
  loadOrcaSettings: () => Promise<void>;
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
  setTheme: (theme: Theme) => void;
  setCare: (printerId: string, change: (care: PrinterCare) => PrinterCare) => void;
  loadPhoneAlerts: () => Promise<void>;
  setPhoneAlerts: (patch: Partial<PhoneAlertSettings>) => Promise<void>;
  testPhoneAlert: () => Promise<void>;
  setGizmoSpeed: (v: number) => void;
  select: (id: string | null, additive?: boolean) => void;
  /** Select a group of objects from a box drag. additive toggles the given objects in the selection. */
  selectMany: (ids: string[], additive?: boolean) => void;
  /** Switch the Select tool between objects, faces and edges. */
  setSelectMode: (mode: SelectMode) => void;
  addShape: (kind: ShapeKind) => void;
  importFiles: (files: ImportFile[], opts?: { forSlice?: boolean }) => Promise<void>;
  /** Open a 3MF project file (plates, colors, paint and settings) as the current project. */
  import3mfProject: (file: { name: string; data: Uint8Array }, parsed?: ThreeMfImport, opts?: { forSlice?: boolean }) => Promise<void>;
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
  /** Check the mesh of one model and show the result in the Repair panel. */
  checkRepairMesh: (id: string) => Promise<void>;
  /** Check the mesh and repair it: close holes, fix flipped normals, remove bad triangles. Options weld fine cracks first or build a new surface. */
  repairMesh: (id: string, options?: RepairOptions) => Promise<void>;
  /** Repair every visible model of the plate that fails its mesh check. */
  repairAllMeshes: (options?: RepairOptions) => Promise<void>;
  /** Run the one-click fix of the current notice, for example move models onto the plate and slice again. */
  applyNoticeFix: () => Promise<void>;
  /** Check visible models before slicing: thin walls, overhangs, sharp edges, self-intersections and mesh defects. */
  runPreflight: () => Promise<void>;
  /** Turn the model so the face with the least overhang area rests on the bed. */
  autoOrient: (id: string) => void;
  /** Mark downward overhang faces to enforce support and turn support on. */
  makeOverhangsPrintable: (id: string) => void;
  /** Slice the plate with the current settings and with changed settings, and compare the results. */
  runSliceCompare: (patch: Partial<PrintSettings>, label?: string) => Promise<void>;
  /** Open a .gcode file from any slicer in the preview. */
  openGcodeFile: () => Promise<void>;
  /** Pick two .gcode files and compare their size, filament, layers and time. */
  compareGcodeFiles: () => Promise<void>;
  mirror: (id: string, axis: 0 | 1 | 2) => void;
  /** Add copies of the selected model in a row or a ring around the plate middle. */
  pattern: (opts: PatternOptions) => void;
  /** Split the selected model into one object for each separate piece. */
  splitParts: (id: string) => void;
  /** Cut a model that is too big for the bed into parts that fit, with flat, pin or tab joints. */
  splitForBed: (id: string, opts: { joint: JointStyle; gap: number; jointSize?: number; cutPosition?: number; smart?: boolean }) => void;
  startTool: (tool: Tool) => void;
  cancelTool: () => void;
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
  /** Choose which side of the cut plane to keep while the cut tool is active. */
  setCutKeep: (keep: CutKeep) => void;
  setPending: (p: Partial<PendingXform>) => void;
  applyTool: () => void;
  /** Slice the plate, with another engine than the chosen one when given. */
  sliceNow: (engine?: SliceEngine) => Promise<void>;
  /** Stop the slice that runs now. Plates that are finished stay. */
  cancelSlice: () => void;
  /** Slice every plate that has models. True when all of them worked. */
  sliceAllPlates: () => Promise<boolean>;
  /** Slice what is still missing, then save one file for each plate. */
  exportAllPlates: () => Promise<void>;
  setShowSeams: (on: boolean) => void;
  openSetup: () => void;
  /** Close the setup window; the engine becomes the chosen one. */
  finishSetup: (engine?: SliceEngine) => void;
  loadOrcaPrinters: () => Promise<void>;
  loadOrcaOptions: () => Promise<void>;
  pickOrcaPrinter: (printer: OrcaPrinterEntry) => Promise<void>;
  pickOrcaProcess: (name: string) => Promise<void>;
  pickOrcaFilament: (name: string) => Promise<void>;
  /** Slice with MeshSlice's own settings again. */
  clearOrcaProfile: () => void;
  exportModelStl: () => Promise<void>;
  exportModelObj: () => Promise<void>;
  exportModel3mf: () => Promise<void>;
  exportSelectedFiles: () => Promise<void>;
  exportGcode: () => Promise<void>;
  exportResinJob: () => Promise<void>;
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
  /** Move every surface outward by the amount (mm) so thin walls get thicker. */
  thicken: (id: string, amount: number) => Promise<void>;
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
  /** Switch the paint tool to seam or fuzzy skin paint, or null for color paint. Updates a running paint tool. */
  setPaintFeature: (feature: PaintFeature | null) => void;
  /** Set the paint brush radius in mm (0.5 to 50). */
  setPaintRadius: (v: number) => void;
  /** Pick the connector style of the Plane cut tool. */
  setCutJoint: (joint: JointStyle) => void;
  setCutGap: (v: number) => void;
  setCutJointSize: (v: number) => void;
  /** Show an overhang map, a wall-thickness map, or no map over the models. */
  setPreflightMap: (kind: AnalysisMapKind | 'none') => void;
  /** Cut the models at a layer height in the Checks panel (1-based), or null to show the whole models. */
  setCheckLayer: (layer: number | null) => void;
  /** Change what an object is: a printed model, a negative volume or a modifier part. */
  setObjectRole: (id: string, role: 'model' | 'negative' | 'modifier') => void;
  /** Auto-orient, split to fit the bed with snap connectors and lay the parts out on the plate. */
  autoSplitConnect: (id: string) => void;
  /** Paint seam or fuzzy skin triangles (feature mask) or erase them. */
  paintFeatureTriangles: (id: string, tris: Float32Array, feature: PaintFeature, erase?: boolean, stroke?: number) => void;
  /** Erase color, support, seam and fuzzy paint from the given triangles. */
  erasePaintTriangles: (id: string, tris: Float32Array, stroke?: number) => void;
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
  setFaceTiltX: (v: number) => void;
  setFaceTiltY: (v: number) => void;
  setHoleDiameter: (v: number) => void;
  setHoleDepth: (v: number) => void;
  setHoleThrough: (v: boolean) => void;
  setVarRadiusStart: (v: number) => void;
  setVarRadiusEnd: (v: number) => void;
  /** Set the sculpt symmetry axis. */
  setSculptSymmetry: (axis: 'off' | 'x' | 'y' | 'z') => void;
  /** Turn dynamic topology (stroke-end refinements) on or off. */
  setSculptDynamic: (on: boolean) => void;
  /** Save the current sculpt shape as a detail layer that can be shown or hidden. */
  captureSculptLayer: () => void;
  setSculptLayerVisible: (id: string, visible: boolean) => void;
  setSculptLayerOpacity: (id: string, opacity: number) => void;
  removeSculptLayer: (id: string) => void;
  /** Clear or invert the sculpt mask. */
  clearSculptMask: () => void;
  invertSculptMask: () => void;
  /** Apply box-projected UV coordinates to the selected model, or clear them. */
  setBoxUv: (on: boolean) => void;
  /** Open the sketch editor: for a new part, for a new step on the picked face, or for a step of the history. */
  openSketch: (target: 'new' | 'face' | { featureId: string }) => Promise<void>;
  /** Change the step in the sketch editor. */
  setDraft: (patch: Partial<CadDraft['step']>) => void;
  /** Close the sketch editor without building. */
  closeSketch: () => void;
  /** Build the step in the sketch editor. The editor stays open when it fails. */
  finishSketch: () => Promise<void>;
  /** Add a step: from the picked face or edges, a pattern of an earlier step, or another CAD part. */
  addCadStep: (req: CadStepRequest) => Promise<void>;
  /** Change values of one step and rebuild the part. */
  changeCadStep: (featureId: string, patch: Record<string, unknown>) => Promise<void>;
  removeCadStep: (featureId: string) => Promise<void>;
  /** Go back to the shape of the CAD history after another tool changed the model. */
  restoreCad: () => Promise<void>;
  /** Shell the selected model with a wall in mm; openTop removes its top wall. */
  shellSelected: (wall: number, openTop: boolean) => void;
  /** Add a threaded rod or nut as a new model. */
  addThread: (opts: { diameter: number; pitch: number; length: number; depth: number; internal: boolean; wall?: number }) => void;
  /** Export the chosen models as STEP AP214. CAD parts keep their true curves; other models get flat faces. */
  exportModelStep: () => Promise<void>;
  /** Export a three-view drawing with overall dimensions as SVG. */
  exportDrawingSvg: () => Promise<void>;
  /** Add an assembly joint and solve the assembly. */
  addJoint: (kind: JointKind, a: string, b: string, value: number) => void;
  removeJoint: (id: string) => void;
  /** Move driven objects to satisfy the joint list. */
  solveJoints: () => void;
  /** Save the current object transforms as a named configuration. */
  captureConfig: (name: string) => void;
  applyConfig: (id: string) => void;
  removeConfig: (id: string) => void;
  /** Make a shelled, lightened concept from the selected model. */
  generativeDesign: (opts: GenerativeOptions) => void;
  /** Paint or erase triangles on an object (9 local-space numbers each). One stroke is one undo step. */
  paintTriangles: (id: string, tris: ArrayLike<number>, color: string, erase?: boolean, stroke?: number | string) => void;
  /** Paint or erase support enforcer or blocker paint on triangles (9 local-space numbers each). One stroke is one undo step. */
  paintSupportTriangles: (id: string, tris: ArrayLike<number>, mode: SupportPaintMode, erase?: boolean, stroke?: number | string) => void;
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
  /** Add the sliced plate to the print queue. Empty printerId = any idle printer. */
  enqueueCurrent: (printerId?: string) => Promise<void>;
  removeQueueJob: (id: string) => void;
  clearQueue: () => void;
  /**
   * Start one queued job now, or the next job that fits an idle printer. The bed must be
   * confirmed clear: by setBedClear, or for this start by passing the printer id as bedClearOn.
   */
  dispatchQueueJob: (jobId?: string, bedClearOn?: string, onlyOn?: string) => Promise<void>;
  /** Confirm that the bed of an idle printer is clear, or take the confirmation back. */
  setBedClear: (printerId: string, clear: boolean) => void;
  setAutoDispatch: (on: boolean) => void;
  /** Add or change a spool. False when it is not valid. */
  saveSpool: (spool: Spool) => boolean;
  deleteSpool: (id: string) => void;
  /** Put a spool in a printer. Empty spoolId = no tracked spool. */
  setPrinterSpool: (printerId: string, spoolId: string) => void;
  loadFailureModel: () => Promise<void>;
  downloadFailureModel: () => Promise<void>;
  deleteFailureModel: () => Promise<void>;
  /** Go on with a print the camera check paused, without more camera checks for it. */
  resumeIgnoringFailure: (printerId: string) => Promise<void>;
  loadPhone: () => Promise<void>;
  setPhone: (on: boolean) => Promise<void>;
  setPhoneLan: (allow: boolean) => Promise<void>;
  newPhoneLink: () => Promise<void>;
  /** Reload the local print library from disk. */
  loadLibrary: () => Promise<void>;
  /** Send one library file to a printer (default: the active printer). */
  sendLibraryFile: (id: string, printerId?: string) => Promise<void>;
  deleteLibraryFile: (id: string) => Promise<void>;
  /** Send a history job again from its saved G-code in the print library. */
  retryPrint: (jobId: string, printerId?: string) => Promise<void>;
  /** Ask every printer, or only this one. */
  refreshPrinterStatus: (printerId?: string) => Promise<void>;
  startPrintWatch: () => void;
  stopPrintWatch: () => void;
  /** Read saved print outcomes from the app data folder. */
  loadPrintOutcomes: () => Promise<void>;
  /** Save a print outcome, including the exact G-code, settings and webcam frame. */
  savePrintOutcome: (input: PrintOutcomeInput) => Promise<PrintOutcome | null>;
  /** Delete one saved print outcome. */
  deletePrintOutcome: (id: string) => Promise<void>;
  printerAction: (action: PrinterAction, printerId?: string) => Promise<void>;
  /** Send a direct control (temperature, fan, speed, jog, calibration, firmware). */
  printerControl: (control: PrinterControl, printerId?: string) => Promise<void>;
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
