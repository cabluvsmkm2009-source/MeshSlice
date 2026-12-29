// Queue scheduling for a print farm. Pure functions, so the rules can be tested.
import type { PrinterConfig, PrinterStatus } from '../shared/api';
import type { QueueJob } from '../shared/print';

export interface QueuePick {
  job: QueueJob;
  printer: PrinterConfig;
}

/** A bed confirmation is dropped when the printer was not checked for this long: a print could have run unseen. */
export const BED_CLEAR_MAX_GAP_MS = 60_000;

/** Bed confirmations: printer id -> time of the last status check that still found the printer idle. */
export type BedClearMap = Record<string, number>;

/** Printer ids whose bed a person confirmed clear, and that were watched ever since. */
export function confirmedBedIds(bedClear: BedClearMap, now: number): string[] {
  return Object.keys(bedClear).filter((id) => now - bedClear[id] <= BED_CLEAR_MAX_GAP_MS);
}

/**
 * Carry bed confirmations over a status check. A confirmation stays only while the printer
 * is seen idle at every check. Printing, busy, error, offline or a long gap drops it.
 */
export function keepBedClear(bedClear: BedClearMap, statuses: Record<string, PrinterStatus>, now: number): BedClearMap {
  const out: BedClearMap = {};
  for (const id of confirmedBedIds(bedClear, now)) {
    const s = statuses[id];
    if (s && s.state === 'idle' && s.busy !== true) out[id] = now;
  }
  return out;
}

/**
 * Pick the first queued job that can start now.
 * A job with printerId '' can use any idle printer. A job with a printer id
 * waits until that printer is idle. A printer with an open job is never picked,
 * and neither is a printer whose bed is not confirmed clear.
 */
export function pickNextQueueJob(
  queue: QueueJob[],
  printers: PrinterConfig[],
  statuses: Record<string, PrinterStatus>,
  busyPrinterIds: Iterable<string>,
  clearBedIds: Iterable<string>,
): QueuePick | null {
  const busy = new Set(busyPrinterIds);
  const clear = new Set(clearBedIds);
  const idle = printers.filter((p) => {
    if (busy.has(p.id) || !clear.has(p.id)) return false;
    const s = statuses[p.id];
    return !!s && s.state === 'idle' && s.busy !== true;
  });
  if (idle.length === 0) return null;
  for (const job of queue) {
    if (job.error && job.error.trim()) continue;
    const target = job.printerId ? idle.find((p) => p.id === job.printerId) : idle[0];
    if (target) return { job, printer: target };
  }
  return null;
}

/** True while a printer has a job that is still marked as printing. */
export function busyPrinterIds(
  history: { state: string; printerId?: string; printerName?: string }[],
  printers: PrinterConfig[],
): string[] {
  const out: string[] = [];
  for (const job of history) {
    if (job.state !== 'printing') continue;
    const id =
      job.printerId || printers.find((p) => p.name === job.printerName)?.id || '';
    if (id) out.push(id);
  }
  return out;
}
