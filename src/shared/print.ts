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
