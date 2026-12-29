// Print history statistics. Pure functions, so the numbers can be tested.
import type { PrintJob } from '../shared/print';

export interface PrinterPrintStats {
  printerId: string;
  printerName: string;
  total: number;
  completed: number;
  error: number;
  cancelled: number;
}

export interface PrintStats {
  total: number;
  completed: number;
  error: number;
  cancelled: number;
  printing: number;
  /** Completed / (completed + error + cancelled), 0..1. null when no job has ended. */
  successRate: number | null;
  /** Filament used by jobs that ended, in grams. null when no job has a gram value. */
  grams: number | null;
  /** Job cost of jobs that ended. null when no job has a cost. */
  cost: number | null;
  /** Sum of job durations for jobs that ended, in seconds. */
  timeSec: number;
  byPrinter: PrinterPrintStats[];
}

/** Group history into success-rate and usage numbers. */
export function printJobStats(jobs: PrintJob[]): PrintStats {
  const out: PrintStats = {
    total: jobs.length,
    completed: 0,
    error: 0,
    cancelled: 0,
    printing: 0,
    successRate: null,
    grams: null,
    cost: null,
    timeSec: 0,
    byPrinter: [],
  };
  const byPrinter = new Map<string, PrinterPrintStats>();
  for (const job of jobs) {
    if (job.state === 'completed') out.completed++;
    else if (job.state === 'error') out.error++;
    else if (job.state === 'cancelled') out.cancelled++;
    else out.printing++;

    const ended = job.state !== 'printing';
    if (ended) {
      // A stopped print used less than planned. usedGrams is known for tracked spools.
      const grams = job.usedGrams ?? job.grams;
      if (typeof grams === 'number' && Number.isFinite(grams)) {
        out.grams = (out.grams ?? 0) + grams;
      }
      if (typeof job.cost === 'number' && Number.isFinite(job.cost)) {
        out.cost = (out.cost ?? 0) + job.cost;
      }
      if (typeof job.endedAt === 'number' && typeof job.startedAt === 'number') {
        const sec = (job.endedAt - job.startedAt) / 1000;
        if (Number.isFinite(sec) && sec > 0) out.timeSec += sec;
      }
    }

    const key = job.printerId || job.printerName || 'unknown';
    let group = byPrinter.get(key);
    if (!group) {
      group = {
        printerId: job.printerId || '',
        printerName: job.printerName || 'Printer',
        total: 0,
        completed: 0,
        error: 0,
        cancelled: 0,
      };
      byPrinter.set(key, group);
      out.byPrinter.push(group);
    }
    group.total++;
    if (job.state === 'completed') group.completed++;
    else if (job.state === 'error') group.error++;
    else if (job.state === 'cancelled') group.cancelled++;
  }
  const finished = out.completed + out.error + out.cancelled;
  out.successRate = finished > 0 ? out.completed / finished : null;
  out.byPrinter.sort((a, b) => b.total - a.total || a.printerName.localeCompare(b.printerName));
  return out;
}
