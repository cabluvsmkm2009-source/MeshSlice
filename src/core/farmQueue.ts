// Queue scheduling for a print farm. Pure functions, so the rules can be tested.
import type { PrinterConfig, PrinterStatus } from '../shared/api';
import type { QueueJob } from '../shared/print';
import { machineProblem } from './machineMatch';
import { spoolProblem } from './spools';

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

/** Filament left on the spool in a printer, in grams. null when it is not tracked. */
export type GramsLeft = (printer: PrinterConfig) => number | null;

/** Reason why auto-start must not send a job to a printer, or ''. */
export function autoStartProblem(job: QueueJob, printer: PrinterConfig, left: number | null): string {
  if (printer.kind === 'bambu' && printer.bambuMode !== 'developer') {
    return `${printer.name} starts prints from Bambu Connect, so a person has to start this job.`;
  }
  return machineProblem(job.madeFor, printer, !job.printerId) || spoolProblem(printer, left, job.grams);
}

/** Why a queued job cannot start by itself on any printer it may use, or '' when it only waits for its turn. */
export function queueWaitReason(job: QueueJob, printers: PrinterConfig[], gramsLeft: GramsLeft): string {
  const usable = job.printerId ? printers.filter((p) => p.id === job.printerId) : printers;
  const reasons = usable.map((p) => autoStartProblem(job, p, gramsLeft(p)));
  if (reasons.length === 0 || reasons.includes('')) return '';
  return reasons.length === 1 || !job.madeFor ? reasons[0] : `No printer can start this by itself. ${reasons[0]}`;
}

/**
 * Pick the first queued job that can start now.
 * A job with printerId '' can use any idle printer. A job with a printer id
 * waits until that printer is idle. A printer with an open job is never picked,
 * and neither is a printer whose bed is not confirmed clear, a printer of another model
 * than the file was sliced for, or one with too little filament.
 */
export function pickNextQueueJob(
  queue: QueueJob[],
  printers: PrinterConfig[],
  statuses: Record<string, PrinterStatus>,
  busyPrinterIds: Iterable<string>,
  clearBedIds: Iterable<string>,
  gramsLeft: GramsLeft = () => null,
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
    const target = idle.find((p) => (!job.printerId || p.id === job.printerId) && !autoStartProblem(job, p, gramsLeft(p)));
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
