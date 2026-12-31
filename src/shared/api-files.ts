import type { CadFeature, PartMesh } from '../core/cadPart';
import type { PaintTriangles, SupportPaintGroup } from '../core/paint';
import type { StepPart } from '../core/step';
import type { ObjectSettings, PrintSettings } from '../core/types';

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
