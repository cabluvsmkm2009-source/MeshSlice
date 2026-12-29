// Queue scheduling for a print farm. Pure functions, so the rules can be tested.
import type { PrinterConfig, PrinterStatus } from '../shared/api';
import type { QueueJob } from '../shared/print';

export interface QueuePick {
  job: QueueJob;
  printer: PrinterConfig;
}

/**
 * Pick the first queued job that can start now.
 * A job with printerId '' can use any idle printer. A job with a printer id
 * waits until that printer is idle. A printer with an open job is never picked.
 */
export function pickNextQueueJob(
  queue: QueueJob[],
  printers: PrinterConfig[],
  statuses: Record<string, PrinterStatus>,
  busyPrinterIds: Iterable<string> = [],
): QueuePick | null {
  const busy = new Set(busyPrinterIds);
  const idle = printers.filter((p) => {
    if (busy.has(p.id)) return false;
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
