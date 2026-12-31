import type { ExternalEngine, HeightRange, ObjectSettings, PrintSettings } from '../core/types';
import type { OrcaPrinterEntry, OrcaPrinterOptions, OrcaProfileSet } from '../core/orcaCatalog';
import type { PaintTriangles, SupportPaintGroup } from '../core/paint';
import type { CadFeature, PartMesh } from '../core/cadPart';
import type { StepPart } from '../core/step';

export interface OpenedFile {
  name: string;
  ext: string;
  data: Uint8Array;
  /** Path on disk, when the file came from a file dialog. Used for OpenSCAD include and import paths. */
  path?: string;
}

export interface OpenScadDetectResult {
  found: boolean;
  /** Full path of the program found. */
  path: string;
  version: string;
}

export interface OpenScadRenderRequest {
  /** OpenSCAD program to run (from the OpenSCAD section). */
  program: string;
  /** Original .scad file on disk; keeps relative include and import paths working. */
  sourcePath?: string;
  /** File name, for errors and the object name. */
  name: string;
  /** File bytes, used when sourcePath is missing. */
  data: Uint8Array;
  /** Parameter overrides, for example "size=30; holes=4". */
  params: string;
}

export interface OpenScadRenderResult {
  ok: boolean;
  /** The rendered mesh as STL bytes. */
  stl?: Uint8Array;
  error?: string;
}

export interface OpenedProject {
  name: string;
  path: string;
  content: string;
}

export interface ParseStepResult {
  ok: boolean;
  /** One mesh per solid body of the STEP file. */
  parts?: StepPart[];
  error?: string;
}

/** Result of building a feature history. featureId names the step that failed. */
export type CadBuildResult = { ok: true; mesh: PartMesh } | { ok: false; error: string; featureId?: string };

export interface CadImportResult {
  ok: boolean;
  /** One exact solid per body of the STEP file. */
  parts?: { brep: string; mesh: PartMesh }[];
  error?: string;
}

/** One model for a STEP file: a feature history with true curves, or STEP text with flat triangles. */
export interface CadExportItem {
  name: string;
  color: string;
  features?: CadFeature[];
  facets?: string;
  /** Column-major 4x4 matrix from part to plate coordinates: a move, a turn and one even scale. */
  matrix?: number[];
}

export interface CadExportResult {
  ok: boolean;
  text?: string;
  error?: string;
}

export interface ExternalSlicer {
  engine: ExternalEngine;
  path: string;
  label: string;
}

/** A mesh for another program: STL bytes, or shared corners with three corner numbers per triangle. */
export type MeshBytes = Uint8Array | { positions: Float32Array; indices: Uint32Array };

export interface ExternalSliceRequest {
  engine: ExternalEngine;
  path: string;
  objects: {
    name: string;
    stl: MeshBytes;
    settings?: Partial<ObjectSettings>;
    /** Object base color (#rrggbb). */
    color?: string;
    /** Painted faces in the same coordinates as the STL, each group with its own color. */
    paint?: PaintTriangles[];
    /** Support enforcer and blocker paint in the same coordinates as the STL. */
    supportPaint?: SupportPaintGroup[];
    /** Painted seam and fuzzy skin triangles (OrcaSlicer only). */
    seamPaint?: Float32Array;
    fuzzyPaint?: Float32Array;
    /** Negative and modifier parts of this object (OrcaSlicer only). */
    parts?: { kind: 'negative' | 'modifier'; name: string; stl: MeshBytes; settings?: Partial<ObjectSettings> }[];
    heightRanges?: HeightRange[];
    /** Layer heights along Z as z, height, z, height, ... (OrcaSlicer only). */
    layerProfile?: number[];
  }[];
  blockers: MeshBytes[];
  settings: PrintSettings;
}

export interface ExternalSliceResponse {
  ok: boolean;
  gcode?: string;
  error?: string;
  /** Warnings the slicer gave about the plate. */
  warnings?: string[];
  /** Lowest bed corner of the printer: the G-code is moved by this against the MeshSlice plate. */
  origin?: [number, number];
  /** Names of changed OrcaSlicer settings it did not take. */
  ignored?: string[];
}

/** Answer of an OrcaSlicer profile request. */
export interface OrcaReply<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface SlicerDownloadInfo {
  engine: ExternalEngine;
  /** True when this system has an official download for the engine. */
  available: boolean;
  version: string;
  sizeBytes: number;
  /** True when the program is already in the MeshSlice data folder. */
  installed: boolean;
}

export interface SlicerDownloadProgress {
  engine: ExternalEngine;
  phase: 'download' | 'unpack';
  received: number;
  total: number;
}

export interface SlicerDownloadResult {
  ok: boolean;
  slicer?: ExternalSlicer;
  error?: string;
}

export type PrinterKind = 'octoprint' | 'moonraker' | 'prusalink' | 'bambu';

/** Printer tokens kept encrypted by the operating system keychain, not in page storage. */
export interface PrinterSecrets {
  /** When saving: left out means "keep what is saved", empty means "a person cleared it". */
  apiKey?: string;
  obicoToken?: string;
  /** When loading: keys are saved for this printer, but the keychain did not open them. */
  unreadable?: boolean;
}

export interface SecretSaveResult {
  ok: boolean;
  error?: string;
}

/** Short printer state shown in the top bar and the system tray. */
export interface TrayStatus {
  /** The printer name, or empty when no printer is set up. */
  printerName: string;
  /** Short text for the tray tooltip and the top bar. */
  text: string;
  /** True while the app watches the printer in the background. */
  watching: boolean;
  tone: 'ok' | 'busy' | 'warn' | 'off';
}

export interface PrinterConfig {
  id: string;
  name: string;
  kind: PrinterKind;
  /** Base address, e.g. http://octopi.local or http://klipper.local:7125 */
  url: string;
  /** OctoPrint API key. Optional for Moonraker: needed only behind a proxy or with untrusted clients. */
  apiKey: string;
  /**
   * Camera snapshot address, e.g. http://octopi.local/webcam/?action=snapshot or /webcam/?action=snapshot.
   * Empty means the default /webcam/?action=snapshot on the printer address.
   */
  webcamUrl?: string;
  /**
   * Live camera stream address (MJPEG, for example /webcam/?action=stream). Optional.
   * The stream is shown directly in the app; it must not need the API key header.
   */
  webcamStreamUrl?: string;
  /** Obico server address (default https://app.obico.io). Empty when the printer is not linked to Obico. */
  obicoUrl?: string;
  /** Obico API token (OAuth access token or API key). */
  obicoToken?: string;
  /** Id of the linked printer in the Obico account. */
  obicoPrinterId?: string;
  /** Spoolman server address (default http://spoolman.local:7912 when a spool is linked). */
  spoolmanUrl?: string;
  /** Id of the Spoolman spool loaded in the printer. Empty when the printer is not linked to Spoolman. */
  spoolmanSpoolId?: string;
  /** Id of the MeshSlice spool loaded in the printer. Not used while a Spoolman spool is linked. */
  spoolId?: string;
  /** Printer profile name, for example "Bambu Lab A1 0.4 nozzle". Files for another model are refused. */
  model?: string;
  /** Bambu Lab: serial number of the printer. The LAN access code is kept as apiKey. */
  serial?: string;
  /**
   * Bambu Lab: how prints start. 'connect' hands the file to the Bambu Connect app, where a person
   * starts it. 'developer' starts it directly and needs Developer Mode on the printer.
   */
  bambuMode?: 'connect' | 'developer';
  /** Bambu Lab: filament source for a direct start: the external spool, or AMS slot 0 to 3. */
  bambuTray?: 'external' | '0' | '1' | '2' | '3';
  /** Check the camera for a failed print and pause it. */
  failureWatch?: boolean;
  /** The printer has hardware that removes the finished print: by the end G-code of the file, or by clearGcode. */
  autoClear?: 'file' | 'gcode';
  clearGcode?: string;
  /** Bed temperature at or below which clearGcode is sent, in degrees C. */
  clearBedTemp?: number;
  /** Seconds to wait after clearGcode before the bed counts as clear. */
  clearWaitSec?: number;
}

/** One spool from a Spoolman server, as shown in the spool list. */
export interface SpoolmanSpoolSummary {
  id: string;
  /** Filament name, for example "PLA Galaxy Black · Prusament". */
  name: string;
  material: string;
  /** Six hex digits (no #), or '' when the filament has no color. */
  colorHex: string;
  /** Remaining filament in grams, null when Spoolman has no weights. */
  remainingWeight: number | null;
}

export interface SpoolmanListResult {
  ok: boolean;
  spools?: SpoolmanSpoolSummary[];
  error?: string;
}

export interface SpoolmanUseResult {
  ok: boolean;
  /** Remaining filament in grams after the use, null when Spoolman did not send it. */
  remainingWeight?: number | null;
  error?: string;
}

/** Spoolman data for the spool linked to the printer. */
export interface PrinterSpoolmanInfo {
  spoolId: string;
  name: string;
  colorHex: string;
  remainingWeight: number | null;
  error?: string;
}

/** One printer in an Obico account, as shown in the printer list. */
export interface ObicoPrinterSummary {
  id: string;
  name: string;
  /** True when the Obico plugin (OctoPrint) or agent (Klipper) of the printer is connected. */
  agentConnected: boolean;
}

export interface ObicoListResult {
  ok: boolean;
  printers?: ObicoPrinterSummary[];
  error?: string;
}

export type ObicoAction = 'mute' | 'acknowledge';

/** Obico AI failure detection state for the linked printer. */
export interface PrinterObicoInfo {
  /** True when Obico is actively watching the current print. */
  watching: boolean;
  /** Why Obico is not watching, for example "Printer is not actively printing". Empty while watching. */
  notWatchingReason: string;
  /** Failure risk score from Obico (0 to 1), null when Obico has none. */
  risk: number | null;
  /** True when Obico found a possible failure and no one acknowledged or muted it yet. */
  alerted: boolean;
  /** True when Obico paused the print because of a failure alert. */
  pausedByObico: boolean;
  /** True when alerts are muted for the rest of this print. */
  muted: boolean;
  /** True when the Obico plugin or agent of the printer is connected. */
  agentConnected: boolean;
  /** True when Obico has a current print for the printer. */
  printing: boolean;
  error?: string;
}

export interface PrinterWebcamResult {
  ok: boolean;
  /** The snapshot as a data URL (data:image/jpeg;base64,...). */
  dataUrl?: string;
  error?: string;
}

export interface PrinterTestResult {
  ok: boolean;
  version?: string;
  error?: string;
}

export type PrinterJobState = 'idle' | 'printing' | 'paused' | 'error' | 'offline';

/** One AMS slot as the Bambu Lab printer reports it. */
export interface BambuSlot {
  /** 0 to 15: four per AMS. */
  slot: number;
  material: string;
  /** Six hex digits, or ''. */
  colorHex: string;
  /** Filament left in percent. null when the printer does not know: it only knows Bambu Lab spools. */
  leftPercent: number | null;
}

export interface PrinterStatus {
  state: PrinterJobState;
  /** State text from the printer, for display. */
  stateText: string;
  fileName: string;
  /** 0..100 */
  progress: number;
  layer: number | null;
  layers: number | null;
  nozzleTemp: number | null;
  nozzleTarget: number | null;
  bedTemp: number | null;
  bedTarget: number | null;
  /** Seconds. */
  timeElapsed: number | null;
  timeRemaining: number | null;
  error?: string;
  /** True when the printer is busy preparing (for example PrusaLink BUSY), so no job can start. */
  busy?: boolean;
  /** Present when the printer is linked to Obico and the Obico answer was read. */
  obico?: PrinterObicoInfo;
  /** Present when the printer is linked to a Spoolman spool. */
  spoolman?: PrinterSpoolmanInfo;
  /** Bambu Lab: loaded AMS slots. */
  slots?: BambuSlot[];
}

export type PrinterAction = 'pause' | 'resume' | 'cancel';

export interface PrinterActionResult {
  ok: boolean;
  error?: string;
  /** The file went to another app (Bambu Connect), where a person still has to start the print. */
  handedOff?: boolean;
  /** With ok false: the command went out, but the printer has not said yet that it is done. It can still happen. */
  unconfirmed?: boolean;
}

/** Answer of one camera check for a failed print. */
export interface FailureCheckResult {
  ok: boolean;
  /** 0 (looks fine) to 1 (surely failed). */
  score?: number;
  /** The picture that was checked, as a data URL. */
  dataUrl?: string;
  error?: string;
}

/** Problems Fix this print can see in a camera picture: loose filament, or too little filament. */
export type PictureProblem = 'spaghetti' | 'thin';

export interface PictureReadResult {
  ok: boolean;
  problem?: PictureProblem;
  /** False when the picture gives only a hint. */
  sure?: boolean;
  error?: string;
}

/** State of a downloaded model on this computer. */
export interface FailureModelInfo {
  installed: boolean;
  sizeBytes: number;
}

/** Something that happened at a printer, for an alert on the phone. */
export interface PhoneAlert {
  kind: 'done' | 'trouble';
  title: string;
  body: string;
}

export interface PhoneAlertSettings {
  on: boolean;
  /** ntfy server. */
  server: string;
  /** Private topic name. Anyone who knows it can read the alerts. */
  topic: string;
  /** Put printer names, file names and reasons in the alerts. */
  details: boolean;
}

/** What the phone view shows. Sent by the window after every status check. */
export interface PhoneSync {
  printers: PrinterConfig[];
  statuses: Record<string, PrinterStatus>;
  alerts: Record<string, string>;
  queued: number;
}

export interface PhoneInfo {
  on: boolean;
  /** Private links, one per network address of this computer. Anyone with a link can control the printers. */
  links: string[];
  /** True when the user allowed unencrypted links on the local network. */
  lanAllowed: boolean;
  error?: string;
}

/** A direct printer control, sent as standard G-code. */
export type PrinterControl =
  | { type: 'temperature'; heater: 'nozzle' | 'bed'; target: number }
  | { type: 'fan'; percent: number }
  | { type: 'speed'; percent: number }
  | { type: 'jog'; axis: 'x' | 'y' | 'z'; distance: number; feed: number }
  | { type: 'home' }
  | { type: 'motors-off' }
  | { type: 'calibrate'; target: 'pid-nozzle' | 'pid-bed' | 'bed-mesh' }
  | { type: 'firmware-restart' }
  | { type: 'emergency-stop' };

/** One saved G-code file in the app's local print library. */
export interface LibraryFile {
  id: string;
  name: string;
  savedAt: number;
  size: number;
  grams: number | null;
  cost: number | null;
}

export interface LibraryListResult {
  ok: boolean;
  files: LibraryFile[];
  error?: string;
}

export interface LibrarySaveResult {
  ok: boolean;
  file?: LibraryFile;
  error?: string;
}

export interface LibraryReadResult {
  ok: boolean;
  file?: LibraryFile;
  gcode?: string;
  error?: string;
}

/** Push event from a Moonraker WebSocket: the printer state changed. */
export interface PrinterPushEvent {
  printerId: string;
  /** True when the WebSocket connected; false when it closed. */
  connected?: boolean;
}

export interface Export3mfRequest {
  objects: {
    name: string;
    stl: Uint8Array;
    settings?: Partial<ObjectSettings>;
    /** Object base color (#rrggbb). */
    color?: string;
    /** Painted faces in the same coordinates as the STL, each group with its own color. */
    paint?: PaintTriangles[];
    /** Support enforcer and blocker paint in the same coordinates as the STL. */
    supportPaint?: SupportPaintGroup[];
  }[];
  settings: PrintSettings;
}

export interface ExportFile {
  name: string;
  data: Uint8Array;
}

export interface SaveFilesResult {
  folder: string;
  count: number;
}

/** One downloadable file in the update feed. */
export interface UpdateAsset {
  /** Full download address, or one relative to the update feed address. */
  url: string;
  /** SHA-256 of the file, 64 hex digits. */
  sha256: string;
  /** File size in bytes, when the feed gives it. */
  size?: number;
}

/** Answer of one update check. */
/** Answer of a request to use a new update feed address. */
export interface UpdateFeedResult {
  ok: boolean;
  /** The saved address when ok is true. */
  url?: string;
  error?: string;
}

/** Answer of one update check. */
export interface UpdateCheckResult {
  ok: boolean;
  /** Version of this MeshSlice copy. */
  currentVersion: string;
  latestVersion?: string;
  updateAvailable?: boolean;
  notes?: string;
  publishedAt?: string;
  /** Download for this system, resolved to a full address; null when the feed has none. */
  asset?: UpdateAsset | null;
  /** System key used in the feed, for example win-x64 or linux-x64. */
  platform?: string;
  error?: string;
}

/** Progress of a running update download. */
export interface UpdateProgress {
  received: number;
  /** Total bytes, 0 when the server does not say. */
  total: number;
}

/** Item picked from the title bar File or Help menu. */
export type MenuAction =
  | 'about'
  | 'shortcuts'
  | 'preferences'
  | 'check-updates'
  | 'import'
  | 'open-gcode'
  | 'open-project'
  | 'save-project'
  | 'export-stl'
  | 'export-3mf'
  | 'export-obj'
  | 'export-step'
  | 'export-selected'
  | 'export-gcode'
  | 'export-all-plates';

export interface UpdateDownloadResult {
  ok: boolean;
  filePath?: string;
  version?: string;
  error?: string;
}

export interface UpdateInstallResult {
  ok: boolean;
  error?: string;
  /** True when the user said no in the install dialog. */
  canceled?: boolean;
}

/** One saved print outcome: what was printed, with the exact G-code and settings. */
export interface PrintOutcome {
  id: string;
  printerName: string;
  fileName: string;
  savedAt: number;
  state: 'failed' | 'cancelled' | 'completed';
  /** Height above the bed where the print failed, in mm. */
  failureHeight: number | null;
  /** Layer number reported by OctoPrint or Moonraker, when known. */
  failureLayer: number | null;
  totalLayers: number | null;
  /** Characters of G-code that are saved in a file of their own next to this outcome. */
  gcodeSize: number;
  settings: PrintSettings | null;
  /** Spoolman spool that was linked when the job was sent. */
  spoolId: string;
  /** Webcam snapshot (data URL), when one was saved. */
  webcamFrame: string | null;
  /** True when Obico raised a failure alert for this print. */
  obicoAlert: boolean;
  notes: string;
}

export type PrintOutcomeInput = Partial<Omit<PrintOutcome, 'gcodeSize'>> &
  Pick<PrintOutcome, 'state'> & {
    /** The exact G-code that was sent to the printer. */
    gcode?: string;
  };

export interface PrintOutcomeListResult {
  outcomes: PrintOutcome[];
  error?: string;
}

export interface PrintOutcomeSaveResult {
  ok: boolean;
  outcome?: PrintOutcome;
  error?: string;
}

/** A font the user added for the Text tool. The file is copied into the app data folder. */
export interface FontFile {
  id: string;
  /** Display name, taken from the file name. */
  name: string;
  /** File type: ttf, otf or woff. */
  ext: string;
}

export interface MeshSliceApi {
  openModels(): Promise<OpenedFile[]>;
  /** Pick one or two .gcode files from any slicer to view or compare. */
  /** Where a file dropped on the window is on this computer ('' when it is not on a disk). */
  pathOfFile?(file: File): string;
  openGcode(): Promise<OpenedFile[]>;
  /** Pick one .svg logo file to extrude into a solid. */
  openSvg(): Promise<OpenedFile[]>;
  /** Pick one .scad file to render with OpenSCAD. */
  openScad(): Promise<OpenedFile[]>;
  /** Check the OpenSCAD program (the given path first, then the usual install places) and read its version. */
  detectOpenScad(userPath: string): Promise<OpenScadDetectResult>;
  /** Render a .scad file to an STL mesh with OpenSCAD. */
  renderScad(req: OpenScadRenderRequest): Promise<OpenScadRenderResult>;
  /** Read a STEP file with the CAD reader (millimeters, one mesh per solid body). */
  parseStep(name: string, data: Uint8Array): Promise<ParseStepResult>;
  /** Build a feature history with the CAD engine. */
  buildCad(features: CadFeature[]): Promise<CadBuildResult>;
  /** Read the solids of a STEP file with their true curves. */
  importCad(data: Uint8Array): Promise<CadImportResult>;
  /** Write models to STEP text. */
  exportCad(items: CadExportItem[]): Promise<CadExportResult>;
  saveGcode(defaultName: string, content: string): Promise<string | null>;
  saveBinary(defaultName: string, data: Uint8Array | string, kind: 'stl' | 'obj' | 'step' | 'svg' | 'zip'): Promise<string | null>;
  /** Save the plate as a 3MF file (PrusaSlicer-compatible settings, world-space meshes). */
  save3mf(defaultName: string, req: Export3mfRequest): Promise<string | null>;
  /** Pick a folder and write each file there. Names that exist get a -2, -3 suffix. */
  saveFiles(defaultName: string, files: ExportFile[]): Promise<SaveFilesResult | null>;
  /** Pick a font file (.ttf, .otf, .woff), copy it into the app data folder and return its entry. */
  openFont(): Promise<FontFile | null>;
  /** Read the bytes of an added font. */
  readFont(font: FontFile): Promise<Uint8Array>;
  /** Delete the saved copy of an added font. */
  deleteFont(font: FontFile): Promise<void>;
  detectSlicers(): Promise<ExternalSlicer[]>;
  runSlicer(req: ExternalSliceRequest): Promise<ExternalSliceResponse>;
  /** End the slicer program that runSlicer started. */
  cancelSlicer(): void;
  /** Every printer OrcaSlicer has a profile for. */
  /** OrcaSlicer's settings that MeshSlice has no control for, with the values these settings give them. */
  orcaSettings(settings: PrintSettings): Promise<OrcaReply<Record<string, string>>>;
  orcaPrinters(): Promise<OrcaReply<OrcaPrinterEntry[]>>;
  /** Process and filament profiles for one printer. */
  orcaOptions(vendor: string, printer: string): Promise<OrcaReply<OrcaPrinterOptions>>;
  /** The three complete profiles. */
  orcaProfileSet(vendor: string, printer: string, process: string, filament: string): Promise<OrcaReply<OrcaProfileSet>>;
  /** Official downloads that are possible on this system. */
  slicerDownloads(): Promise<SlicerDownloadInfo[]>;
  /** Fetch, check and unpack one slicer into the MeshSlice data folder. */
  downloadSlicer(engine: ExternalEngine): Promise<SlicerDownloadResult>;
  /** Progress of a running download. Returns a function that stops listening. */
  onSlicerProgress(cb: (p: SlicerDownloadProgress) => void): () => void;
  /** Pick a PrusaSlicer .ini or an OrcaSlicer / MeshSlice .json settings file and read it. */
  importSettings(): Promise<OpenedProject | null>;
  /** Save the current settings as a MeshSlice settings .json file. */
  exportSettings(defaultName: string, content: string): Promise<string | null>;
  /** Save a background recovery copy of unsaved work. Returns true when it was written. */
  recoverySave(content: string | Uint8Array): Promise<boolean>;
  /** Read the recovery copy left by an earlier session, if any. */
  recoveryPeek(): Promise<OpenedProject | null>;
  /** Keep a recovery copy that could not be opened under another name. Returns its path. */
  recoveryKeepFailed(): Promise<string>;
  /** Delete the recovery copy. */
  recoveryClear(): Promise<void>;
  /** Check that a printer answers (OctoPrint or Moonraker). */
  printerTest(cfg: PrinterConfig): Promise<PrinterTestResult>;
  /** Read the current job, progress and temperatures. */
  printerStatus(cfg: PrinterConfig): Promise<PrinterStatus>;
  /** Read one snapshot from the printer webcam. */
  printerWebcam(cfg: PrinterConfig): Promise<PrinterWebcamResult>;
  /** Upload G-code and start the print. */
  printerPrint(cfg: PrinterConfig, fileName: string, gcode: string): Promise<PrinterActionResult>;
  /** Pause, resume or cancel the current print. */
  printerAction(cfg: PrinterConfig, action: PrinterAction): Promise<PrinterActionResult>;
  /** Send one direct control (temperature, fan, speed, jog, calibration, firmware). */
  printerControl(cfg: PrinterConfig, control: PrinterControl): Promise<PrinterActionResult>;
  /** Send the bed clearing G-code of a printer. Answers when the printer took it. */
  printerClearBed(cfg: PrinterConfig): Promise<PrinterActionResult>;
  /** Take one camera picture and look for a failed print. */
  failureCheck(cfg: PrinterConfig): Promise<FailureCheckResult>;
  failureModel(): Promise<FailureModelInfo>;
  /** Download the failure detection model. */
  failureModelDownload(): Promise<PrinterActionResult>;
  failureModelDelete(): Promise<void>;
  /** Share of the running model download, 0 to 1. Returns a function that stops listening. */
  onFailureModelProgress(cb: (part: number) => void): () => void;
  /** The image model for Fix this print. */
  pictureModel(): Promise<FailureModelInfo>;
  pictureModelDownload(): Promise<PrinterActionResult>;
  pictureModelDelete(): Promise<void>;
  onPictureModelProgress(cb: (part: number) => void): () => void;
  /** Name the problem in the camera picture (data URL) of a failed print. */
  pictureRead(dataUrl: string): Promise<PictureReadResult>;
  phoneInfo(): Promise<PhoneInfo>;
  /** Turn the phone view on or off. */
  phoneSet(on: boolean): Promise<PhoneInfo>;
  /** Allow or block unencrypted links on the local network. */
  phoneSetLan(allow: boolean): Promise<PhoneInfo>;
  /** Make a new private link. Phones with the old one lose access. */
  phoneNewLink(): Promise<PhoneInfo>;
  phoneSync(state: PhoneSync): void;
  alertsInfo(): Promise<PhoneAlertSettings>;
  alertsSet(patch: Partial<PhoneAlertSettings>): Promise<PhoneAlertSettings & { error?: string }>;
  alertsTest(): Promise<PrinterActionResult>;
  /** Send an alert to the phone. Does nothing while alerts are off. */
  alertsSend(alert: PhoneAlert): void;
  /** Keep WebSocket push updates open for these Moonraker printers. */
  printerPushWatch(printers: PrinterConfig[]): void;
  /** One push event from a watched Moonraker printer. Returns a function that stops listening. */
  onPrinterPush(cb: (event: PrinterPushEvent) => void): () => void;
  /** Save G-code in the local print library and return its entry. */
  librarySave(name: string, gcode: string, grams: number | null, cost: number | null, protectIds?: string[]): Promise<LibrarySaveResult>;
  /** List the saved files in the local print library, newest first. */
  libraryList(): Promise<LibraryListResult>;
  /** Read one file from the local print library. */
  libraryRead(id: string): Promise<LibraryReadResult>;
  /** Delete one file from the local print library. */
  libraryDelete(id: string): Promise<void>;
  /** List the printers in an Obico account (for the printer settings form). */
  obicoPrinters(url: string, token: string): Promise<ObicoListResult>;
  /** Check the Obico server address and token. */
  obicoTest(url: string, token: string): Promise<PrinterTestResult>;
  /** Acknowledge a failure alert or mute alerts for the current print in Obico. */
  obicoAction(cfg: PrinterConfig, action: ObicoAction): Promise<PrinterActionResult>;
  /** Check the Spoolman server address and read its version. */
  spoolmanTest(url: string): Promise<PrinterTestResult>;
  /** List the active spools in Spoolman. */
  spoolmanSpools(url: string): Promise<SpoolmanListResult>;
  /** Subtract the filament used (grams) from a Spoolman spool. */
  spoolmanUse(url: string, spoolId: string, grams: number): Promise<SpoolmanUseResult>;
  /** Read the printer tokens kept encrypted by the operating system keychain. */
  secretsLoad(): Promise<Record<string, PrinterSecrets>>;
  /** Encrypt and save the tokens of one printer in the operating system keychain. */
  secretsSave(id: string, secrets: PrinterSecrets): Promise<SecretSaveResult>;
  /** Delete the saved tokens of one printer. */
  secretsDelete(id: string): Promise<void>;
  /** The page storage changed: write it to disk now, so a crash does not lose it. */
  stateStored(): void;
  /** Whether this text, just put in the page storage, reaches the disk. False when it stays in memory only. */
  storageReachesDisk(text: string): Promise<boolean>;
  /** Ids of the queued jobs that were sent last, also when the app was killed right after. */
  queueSent(): Promise<string[]>;
  /** Write down on the disk that a queued job is about to be sent. */
  queueSending(id: string): Promise<void>;
  /** The job was held back at the last moment: take it off that list. */
  queueNotSent(id: string): Promise<void>;
  /** Tell the main process what the tray indicator should show. */
  trayStatus(status: TrayStatus): void;
  /** Saved print outcomes for "Fix this print", newest first. */
  outcomesList(): Promise<PrintOutcomeListResult>;
  /** Save a print outcome, including exact G-code, settings and webcam frame, in the app data folder. */
  outcomesSave(outcome: PrintOutcomeInput): Promise<PrintOutcomeSaveResult>;
  /** Delete one saved print outcome. */
  outcomesDelete(id: string): Promise<void>;
  /** App version from package.json, for example 0.2.2. */
  appVersion(): Promise<string>;
  /** Read the update feed address kept by the main process. */
  updateFeedGet(): Promise<string>;
  /** Ask in a main dialog before MeshSlice uses a new update feed address, then save it. */
  updateFeedSet(feedUrl: string): Promise<UpdateFeedResult>;
  /** Read the update feed kept by the main process and compare its version with this app version. */
  updateCheck(): Promise<UpdateCheckResult>;
  /** Download the update found by the last update check and check its SHA-256. */
  updateDownload(): Promise<UpdateDownloadResult>;
  /** Start the update file from the last verified download (packaged build) and close the app. */
  updateInstall(): Promise<UpdateInstallResult>;
  /** Progress of a running update download. Returns a function that stops listening. */
  onUpdateProgress(cb: (p: UpdateProgress) => void): () => void;
  /** Items picked from the title bar File or Help menu. Returns a function that stops listening. */
  onMenuAction(cb: (action: MenuAction) => void): () => void;
  saveProject(defaultName: string, content: string | Uint8Array): Promise<string | null>;
  openProject(): Promise<OpenedProject | null>;
  openProjectPath(filePath: string): Promise<OpenedProject>;
  /** Tell the main window that the plate has unsaved changes. */
  setDirty(dirty: boolean): void;
  /**
   * The window is about to close: the page asks the user and answers.
   * 'dirty' = quit or reopen with unsaved work (close without saving, or stay).
   * 'window' = the X was clicked: close, or send to the taskbar? 'dirty-window' = the same, with unsaved work.
   */
  onAskClose(cb: (kind: 'dirty' | 'window' | 'dirty-window', id: number) => void): () => void;
  /** "asking" while the question is on screen, then the answer. id says which question it belongs to. */
  answerClose(answer: 'asking' | 'close' | 'stay' | 'taskbar', id: number): void;
  /** The app was opened again while this window was on screen: ask whether to replace this window. */
  onSecondInstance(cb: () => void): () => void;
  /** True: close this window and open a new one. False: keep this window. */
  answerSecondInstance(openNew: boolean): void;
  /** True once after the page crashed and was loaded again. */
  afterCrash(): Promise<boolean>;
  /** Write an error of the page to the problem log. */
  logProblem(text: string): void;
}

declare global {
  interface Window {
    api: MeshSliceApi;
  }
}
