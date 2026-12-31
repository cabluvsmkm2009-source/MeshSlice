import type { CadFeature } from '../core/cadPart';
import type { OrcaPrinterEntry, OrcaPrinterOptions, OrcaProfileSet } from '../core/orcaCatalog';
import type { PaintTriangles, SupportPaintGroup } from '../core/paint';
import type { ExternalEngine, HeightRange, ObjectSettings, PrintSettings } from '../core/types';
import type {
  CadBuildResult,
  CadExportItem,
  CadExportResult,
  CadImportResult,
  Export3mfRequest,
  ExportFile,
  FailureCheckResult,
  FailureModelInfo,
  FontFile,
  LibraryListResult,
  LibraryReadResult,
  LibrarySaveResult,
  OpenScadDetectResult,
  OpenScadRenderRequest,
  OpenScadRenderResult,
  OpenedFile,
  OpenedProject,
  ParseStepResult,
  PictureReadResult,
  PrintOutcomeInput,
  PrintOutcomeListResult,
  PrintOutcomeSaveResult,
  SaveFilesResult,
} from './api-files';
import type {
  ObicoAction,
  ObicoListResult,
  PhoneAlert,
  PhoneAlertSettings,
  PhoneInfo,
  PhoneSync,
  PrinterAction,
  PrinterActionResult,
  PrinterConfig,
  PrinterControl,
  PrinterPushEvent,
  PrinterSecrets,
  PrinterStatus,
  PrinterTestResult,
  PrinterWebcamResult,
  SecretSaveResult,
  SpoolmanListResult,
  SpoolmanUseResult,
} from './api-printers';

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
