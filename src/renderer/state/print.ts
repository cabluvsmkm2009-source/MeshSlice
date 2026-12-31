// Printers, what they do now, sending a file, the history and failure checks.
import type {
  FailureModelInfo,
  ObicoAction,
  ObicoListResult,
  PrintOutcome,
  PrintOutcomeInput,
  PrinterAction,
  PrinterConfig,
  PrinterControl,
  PrinterStatus,
  PrinterTestResult,
  SpoolmanListResult,
} from '../../shared/api';
import type { PrintJob, QueueJob } from '../../shared/print';

/** Camera check of one printer: watching, not watching, or a print that looks failed. */
export interface FailureNote {
  tone: 'ok' | 'warn' | 'fail';
  text: string;
  /** Picture that showed the failure. */
  frame?: string;
}

/** A file on its way to a printer. */
export interface Sending {
  fileName: string;
  /** The queued job it belongs to. */
  jobId?: string;
  /** That job, once it left the queue and until it is in the history. */
  job?: QueueJob;
}

export interface PrintState {
  /** Saved printers (OctoPrint, Moonraker, PrusaLink or Bambu Lab) and the selected one. */
  printers: PrinterConfig[];
  activePrinterId: string;
  /** Last status of every configured printer, for the print farm dashboard. */
  printerStatuses: Record<string, PrinterStatus>;
  /** Printers that were busy at their last answer, or got a job since. A check without an answer does not change it. */
  seenBusy: Record<string, boolean>;
  /** The file on its way to each printer, by printer id. One printer gets one file at a time. */
  sending: Record<string, Sending>;
  /** What the camera check says about each running print, by printer id. */
  failureNotes: Record<string, FailureNote>;
  /** Failure detection model on this computer; null until checked. */
  failureModel: FailureModelInfo | null;
  /** Share of a running model download, 0 to 1; null when none runs. */
  failureModelPart: number | null;
  /** Built-in watchdog alerts by printer id. Empty when all checks pass. */
  printAlerts: Record<string, string>;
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
  loadFailureModel: () => Promise<void>;
  downloadFailureModel: () => Promise<void>;
  deleteFailureModel: () => Promise<void>;
  /** Go on with a print the camera check paused, without more camera checks for it. */
  resumeIgnoringFailure: (printerId: string) => Promise<void>;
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
}
