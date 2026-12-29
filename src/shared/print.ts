export interface PrintJob {
  id: string;
  /** Id of the printer the job was sent to. Empty in history saved by older builds. */
  printerId: string;
  printerName: string;
  fileName: string;
  startedAt: number;
  endedAt: number | null;
  state: 'printing' | 'completed' | 'cancelled' | 'error';
  grams: number | null;
  cost: number | null;
  /** Spoolman spool linked to the printer when the job was sent. */
  spoolId?: string;
  /** True after the filament used was subtracted from the Spoolman spool. */
  spoolDeducted?: boolean;
  /** Id of the saved G-code in the local print library, when kept. */
  fileId?: string;
  /** MeshSlice spool in the printer when the job was sent. */
  localSpoolId?: string;
  /** Filament subtracted from the spool, in grams. An estimate for a stopped print. */
  usedGrams?: number;
  /** The app started again since this print began, and has not seen the printer yet. */
  restored?: boolean;
}

/** One job waiting in the print queue. The G-code itself is kept in the print library. */
export interface QueueJob {
  id: string;
  fileName: string;
  /** Target printer id, or '' to use any idle printer. */
  printerId: string;
  createdAt: number;
  grams: number | null;
  cost: number | null;
  /** Id of the G-code file in the local print library. */
  fileId: string;
  /** Printer model the G-code was sliced for. Empty when the file does not say. */
  madeFor?: string;
  /** Last dispatch error, when sending failed. The job stays in the queue for a retry. */
  error?: string;
}

/** File name for a plate, safe for printer SD cards and OctoPrint. */
export function printFileName(projectName: string, plateName: string): string {
  const base =
    `${projectName || 'meshslice'}-${plateName || 'plate'}`
      .replace(/[^\w .-]+/g, '_')
      .replace(/\s+/g, ' ')
      .trim() || 'meshslice';
  return base.toLowerCase().endsWith('.gcode') ? base : `${base}.gcode`;
}
