// Store actions for the print queue and its scheduler.
import { printFileName, type QueueJob } from '../shared/print';
import type { PrinterConfig, PrinterStatus } from '../shared/api';
import { filamentGrams, jobCost } from '../core/printInfo';
import { busyPrinterIds, pickNextQueueJob } from '../core/farmQueue';
import type { AppState } from './store-types';
import type { StoreApi } from './store-core';
import { jobUid, type PrintHelpers } from './store-print-shared';

/** True while a queued job is being sent, so two dispatches cannot start at once. */
let dispatching = false;

export function createQueueActions(
  c: StoreApi,
  print: PrintHelpers,
): Pick<AppState, 'enqueueCurrent' | 'removeQueueJob' | 'clearQueue' | 'dispatchQueueJob' | 'setAutoDispatch'> {
  const { set, get } = c;
  const { saveToLibrary, readGcode, deliver } = print;

  /** Start one queued job now, or pick the next job that fits an idle printer. */
  async function startQueuedJob(jobId?: string): Promise<void> {
    if (dispatching) return;
    const st = get();
    if (st.printQueue.length === 0) return;
    let pick: { job: QueueJob; printer: PrinterConfig } | null = null;
    if (jobId) {
      const job = st.printQueue.find((j) => j.id === jobId);
      if (!job) return;
      if (job.printerId) {
        const printer = st.printers.find((p) => p.id === job.printerId);
        if (!printer) {
          set({ notice: { kind: 'error', text: 'The printer for this queued job was removed. Pick another printer or remove the job.' } });
          return;
        }
        const status = st.printerStatuses[printer.id];
        if (status && (status.state !== 'idle' || status.busy)) {
          set({ notice: { kind: 'error', text: `${printer.name} is not idle. The queued job was not started.` } });
          return;
        }
        const busy = busyPrinterIds(st.printHistory, st.printers);
        if (busy.includes(printer.id)) {
          set({ notice: { kind: 'error', text: `${printer.name} still has an open job. The queued job was not started.` } });
          return;
        }
        pick = { job, printer };
      } else {
        pick = pickNextQueueJob([job], st.printers, st.printerStatuses, busyPrinterIds(st.printHistory, st.printers));
        if (!pick) {
          // Manual start: use a printer with no open job that is idle or has no status yet.
          const busy = new Set(busyPrinterIds(st.printHistory, st.printers));
          const usable = st.printers.filter(
            (p) => !busy.has(p.id) && (!st.printerStatuses[p.id] || (st.printerStatuses[p.id].state === 'idle' && !st.printerStatuses[p.id].busy)),
          );
          const printer = usable.find((p) => p.id === st.activePrinterId) ?? usable[0];
          if (!printer) {
            set({ notice: { kind: 'error', text: 'No idle printer is available. Check the printer status or pick another printer.' } });
            return;
          }
          pick = { job, printer };
        }
      }
    } else {
      pick = pickNextQueueJob(st.printQueue, st.printers, st.printerStatuses, busyPrinterIds(st.printHistory, st.printers));
    }
    if (!pick) return;

    const { job, printer } = pick;
    dispatching = true;
    try {
      const gcode = await readGcode(job.fileId);
      if (!gcode) {
        set((cur) => ({
          printQueue: cur.printQueue.map((q) =>
            q.id === job.id ? { ...q, error: 'The G-code file is no longer in the print library.' } : q,
          ),
          notice: { kind: 'error', text: `Cannot start "${job.fileName}": the G-code file is no longer in the print library.` },
        }));
        return;
      }
      // Remove the job before the upload so a poll cannot start it a second time.
      set((cur) => ({ printQueue: cur.printQueue.filter((q) => q.id !== job.id) }));
      const res = await deliver(printer, job.fileName, gcode, get().settings, job.grams, job.cost, job.fileId);
      if (!res.ok) {
        set((cur) => {
          const back: QueueJob = { ...job, error: res.error ?? 'The printer refused the upload.' };
          const idx = Math.min(jobIndexBefore(cur.printQueue, job), cur.printQueue.length);
          const queue = [...cur.printQueue];
          queue.splice(idx, 0, back);
          return {
            printQueue: queue,
            notice: { kind: 'error', text: res.error ?? 'The printer refused the upload.' },
          };
        });
        return;
      }
      const status = get().printerStatuses[printer.id];
      const nextStatus: PrinterStatus | null = status
        ? { ...status, state: 'printing', stateText: 'printing', fileName: job.fileName, progress: 0, error: undefined }
        : null;
      set((cur) => ({
        ...(nextStatus ? { printerStatuses: { ...cur.printerStatuses, [printer.id]: nextStatus } } : {}),
        ...(cur.activePrinterId === printer.id && nextStatus ? { printStatus: nextStatus } : {}),
        notice: { kind: 'info', text: `Started "${job.fileName}" on ${printer.name}.` },
      }));
    } finally {
      dispatching = false;
    }
  }

  /** Keep a failed queued job near its old place. */
  function jobIndexBefore(queue: QueueJob[], job: QueueJob): number {
    // Queue timestamps are stable; find the first job that was created after this one.
    let idx = 0;
    while (idx < queue.length && queue[idx].createdAt <= job.createdAt) idx++;
    return idx;
  }

  return {
    enqueueCurrent: async (printerId = '') => {
      const st = get();
      const gcode = st.gcode;
      if (!gcode) {
        set({ notice: { kind: 'error', text: 'Slice the plate first. Then add the G-code to the print queue.' } });
        return;
      }
      const target = printerId.trim();
      if (target && !st.printers.some((p) => p.id === target)) {
        set({ notice: { kind: 'error', text: 'The selected printer was not found.' } });
        return;
      }
      if (typeof window === 'undefined' || typeof window.api?.librarySave !== 'function') {
        set({ kind: 'error', text: 'The print library is not available in this window.' } as Partial<AppState>);
        set({ notice: { kind: 'error', text: 'The print library is not available in this window.' } });
        return;
      }
      const fileName = printFileName(st.projectName, st.activePlateName);
      const grams = filamentGrams(gcode, st.sliceStats, st.settings.filamentDiameter);
      const cost = jobCost(grams, st.filamentPricePerKg);
      const saved = await saveToLibrary(fileName, gcode, grams, cost);
      if (!saved.fileId) {
        set({ notice: { kind: 'error', text: saved.error || 'The G-code was not added to the print library.' } });
        return;
      }
      const job: QueueJob = {
        id: jobUid('queue'),
        fileName,
        printerId: target,
        createdAt: Date.now(),
        grams,
        cost,
        fileId: saved.fileId,
      };
      set((cur) => ({
        printQueue: [...cur.printQueue, job].slice(-100),
        notice: {
          kind: 'info',
          text: target
            ? `Added "${fileName}" to the queue for ${st.printers.find((p) => p.id === target)?.name ?? 'the selected printer'}.`
            : `Added "${fileName}" to the queue. It can use any idle printer.`,
        },
      }));
      if (get().autoDispatch) await get().refreshPrinterStatus();
    },

    removeQueueJob: (id) => set((st) => ({ printQueue: st.printQueue.filter((q) => q.id !== id) })),

    clearQueue: () => set({ printQueue: [] }),

    dispatchQueueJob: async (jobId?: string) => {
      await startQueuedJob(jobId);
    },

    setAutoDispatch: (on) => {
      set({ autoDispatch: on === true });
      if (on) void get().refreshPrinterStatus();
    },
  };
}
