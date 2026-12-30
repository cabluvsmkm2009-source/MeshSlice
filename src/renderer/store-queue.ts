// Store actions for the print queue and its scheduler.
import { printFileName, type QueueJob } from '../shared/print';
import type { PrinterConfig, PrinterStatus } from '../shared/api';
import { startPrintTimer } from './store-print-runtime';
import { filamentGrams, jobCost } from '../core/printInfo';
import { busyPrinterIds, confirmedBedIds, pickNextQueueJob, type QueuePick } from '../core/farmQueue';
import type { AppState } from './store-types';
import type { StoreApi } from './store-core';
import { gcodeMachine, machineProblem } from '../core/machineMatch';
import { gramsLeft } from '../core/spools';
import { SENDING_CUT } from './store-stored';
import { jobUid, type PrintHelpers } from './store-print-shared';

/** True while a queued job is being sent, so two dispatches cannot start at once. */
let dispatching = false;

/** The look at the jobs that were sent before the app ended. No job starts by itself before it is done. */
let sentChecked: Promise<void> | null = null;

type QueueTargetState = Pick<AppState, 'printers' | 'printerStatuses' | 'printHistory' | 'activePrinterId' | 'bedClear' | 'clearing'>;

/** Printer that Start now would use for a job, or the reason why it cannot start. */
export function queueStartTarget(
  st: QueueTargetState,
  job: QueueJob,
): { printer: PrinterConfig; error?: undefined } | { printer: null; error: string } {
  const busy = new Set(busyPrinterIds(st.printHistory, st.printers));
  if (job.printerId) {
    const printer = st.printers.find((p) => p.id === job.printerId);
    if (!printer) {
      return { printer: null, error: 'The printer for this queued job was removed. Pick another printer or remove the job.' };
    }
    const status = st.printerStatuses[printer.id];
    if (status && (status.state !== 'idle' || status.busy)) {
      return { printer: null, error: `${printer.name} is not idle. The queued job was not started.` };
    }
    if (st.clearing[printer.id] && st.clearing[printer.id].phase !== 'cooling') {
      return { printer: null, error: `${printer.name} is clearing its bed. The queued job was not started.` };
    }
    const wrong = machineProblem(job.madeFor, printer);
    if (wrong) return { printer: null, error: wrong };
    if (busy.has(printer.id)) {
      return { printer: null, error: `${printer.name} still has an open job. The queued job was not started.` };
    }
    return { printer };
  }
  const open = st.printers.filter((p) => !busy.has(p.id) && (st.clearing[p.id]?.phase ?? 'cooling') === 'cooling');
  const free = open.filter((p) => !machineProblem(job.madeFor, p, true));
  // Every free printer is the wrong one: say why instead of asking to look for an idle printer.
  if (open.length > 0 && free.length === 0) return { printer: null, error: machineProblem(job.madeFor, open[0], true) };
  const idle = free.filter((p) => st.printerStatuses[p.id]?.state === 'idle' && !st.printerStatuses[p.id].busy);
  const clear = new Set(confirmedBedIds(st.bedClear, Date.now()));
  // Prefer a confirmed bed, then any idle printer, then a printer with no status yet.
  const unknown = free.filter((p) => !st.printerStatuses[p.id]);
  const printer = idle.find((p) => clear.has(p.id)) ?? idle[0] ?? unknown.find((p) => p.id === st.activePrinterId) ?? unknown[0];
  if (!printer) {
    return { printer: null, error: 'No idle printer is available. Check the printer status or pick another printer.' };
  }
  return { printer };
}

export function createQueueActions(
  c: StoreApi,
  print: PrintHelpers,
): Pick<AppState, 'enqueueCurrent' | 'removeQueueJob' | 'clearQueue' | 'dispatchQueueJob' | 'setAutoDispatch' | 'setBedClear'> {
  const { set, get } = c;
  const { saveToLibrary, readGcode, deliver } = print;

  /** A stored queue can still hold a job that was already on its way when the app was killed: mark it. */
  function checkSentJobs(): Promise<void> {
    sentChecked ??= (async () => {
      if (typeof window === 'undefined' || typeof window.api?.queueSent !== 'function') return;
      const sent = new Set(await window.api.queueSent().catch((): string[] => []));
      if (!get().printQueue.some((q) => sent.has(q.id) && !q.error)) return;
      set((st) => ({ printQueue: st.printQueue.map((q) => (sent.has(q.id) && !q.error ? { ...q, error: SENDING_CUT } : q)) }));
    })();
    return sentChecked;
  }
  // The store must exist before the first change.
  queueMicrotask(() => void checkSentJobs());

  /**
   * Start one queued job now, or pick the next job that fits an idle printer.
   * No job starts on a printer whose bed is not confirmed clear. bedClearOn is the
   * printer whose bed the person confirmed for this one start. onlyOn picks a job for just that printer.
   */
  async function startQueuedJob(jobId?: string, bedClearOn?: string, onlyOn?: string): Promise<void> {
    await checkSentJobs();
    const st = get();
    if (dispatching) {
      // An automatic start comes again with the next look at the printers. A person must know that the click did nothing.
      const job = st.printQueue.find((j) => j.id === jobId);
      const other = st.sendingJob ? `"${st.sendingJob.fileName}"` : 'Another job';
      if (job) {
        set({
          notice: {
            kind: 'error',
            text: `${other} is still being sent, so "${job.fileName}" was not started. Start it again in a moment.`,
          },
        });
      }
      return;
    }
    if (st.printQueue.length === 0) return;
    let pick: QueuePick | null = null;
    if (jobId) {
      const job = st.printQueue.find((j) => j.id === jobId);
      if (!job) return;
      const target = queueStartTarget(st, job);
      if (!target.printer) {
        set({ notice: { kind: 'error', text: target.error } });
        return;
      }
      const { printer } = target;
      if (bedClearOn !== printer.id && !confirmedBedIds(st.bedClear, Date.now()).includes(printer.id)) {
        set({
          notice: { kind: 'error', text: `Check that the bed of ${printer.name} is clear first. The queued job was not started.` },
        });
        return;
      }
      pick = { job, printer };
    } else {
      pick = pickNextQueueJob(
        st.printQueue,
        onlyOn ? st.printers.filter((p) => p.id === onlyOn) : st.printers,
        st.printerStatuses,
        busyPrinterIds(st.printHistory, st.printers),
        confirmedBedIds(st.bedClear, Date.now()),
        (p) => gramsLeft(p, st.spools, st.printerStatuses[p.id]),
      );
    }
    if (!pick) return;

    const { job } = pick;
    /** The printer, when the job may still go to it. Reading the file and noting the job take a moment, and a person can change their mind. */
    const stillOn = (): PrinterConfig | null => {
      const cur = get();
      if (!cur.printQueue.some((q) => q.id === job.id)) return null;
      if (!jobId && st.autoDispatch && !cur.autoDispatch) return null;
      const target = queueStartTarget(cur, { ...job, printerId: pick.printer.id });
      if (!target.printer) {
        if (jobId) set({ notice: { kind: 'error', text: target.error } });
        return null;
      }
      const clear = bedClearOn === target.printer.id || confirmedBedIds(cur.bedClear, Date.now()).includes(target.printer.id);
      if (!clear && jobId) {
        set({
          notice: { kind: 'error', text: `The bed of ${target.printer.name} is no longer marked clear. The queued job was not started.` },
        });
      }
      return clear ? target.printer : null;
    };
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
      if (!stillOn()) return;
      try {
        await window.api.queueSending?.(job.id);
      } catch (err) {
        const reason = `The job was not started, because MeshSlice Studio could not note it on the disk. ${err instanceof Error ? err.message : String(err)}`;
        set((cur) => ({
          printQueue: cur.printQueue.map((q) => (q.id === job.id ? { ...q, error: reason } : q)),
          notice: { kind: 'error', text: reason },
        }));
        return;
      }
      // Nothing may wait between this last look and the upload.
      const printer = stillOn();
      if (!printer) {
        await window.api.queueNotSent?.(job.id).catch(() => undefined);
        return;
      }
      // Remove the job before the upload so a poll cannot start it a second time.
      set((cur) => ({ printQueue: cur.printQueue.filter((q) => q.id !== job.id), sendingJob: job }));
      const res = await deliver(printer, job.fileName, gcode, get().settings, job.grams, job.cost, job.fileId);
      if (!res.ok) {
        set((cur) => {
          const back: QueueJob = { ...job, error: res.error ?? 'The printer refused the upload.' };
          const idx = Math.min(jobIndexBefore(cur.printQueue, job), cur.printQueue.length);
          const queue = [...cur.printQueue];
          queue.splice(idx, 0, back);
          return {
            printQueue: queue,
            sendingJob: null,
            notice: { kind: 'error', text: res.error ?? 'The printer refused the upload.' },
          };
        });
        return;
      }
      set({ sendingJob: null });
      if (res.handedOff) {
        set({ notice: { kind: 'info', text: `Opened "${job.fileName}" in Bambu Connect. Start the print there.` } });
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
      if (get().sendingJob) set({ sendingJob: null });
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
      const targetPrinter = st.printers.find((p) => p.id === target);
      if (target && !targetPrinter) {
        set({ notice: { kind: 'error', text: 'The selected printer was not found.' } });
        return;
      }
      const madeFor = gcodeMachine(gcode);
      const wrong = targetPrinter ? machineProblem(madeFor, targetPrinter) : '';
      if (wrong) {
        set({ notice: { kind: 'error', text: wrong } });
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
        ...(madeFor ? { madeFor } : {}),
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

    dispatchQueueJob: async (jobId?: string, bedClearOn?: string, onlyOn?: string) => {
      await startQueuedJob(jobId, bedClearOn, onlyOn);
    },

    setBedClear: (printerId, clear) => {
      const st = get();
      const bedClear = { ...st.bedClear };
      delete bedClear[printerId];
      if (!clear) {
        // Taking it back also ends the automatic clearing.
        const clearing = { ...st.clearing };
        delete clearing[printerId];
        set({ bedClear, clearing });
        return;
      }
      const printer = st.printers.find((p) => p.id === printerId);
      if (!printer) return;
      const status = st.printerStatuses[printerId];
      if (status?.state !== 'idle' || status.busy || busyPrinterIds(st.printHistory, st.printers).includes(printerId)) {
        set({ notice: { kind: 'error', text: `${printer.name} is not idle. Confirm the bed after the print has ended.` } });
        return;
      }
      const clearing = { ...st.clearing };
      if (clearing[printerId] && clearing[printerId].phase !== 'cooling') {
        set({ notice: { kind: 'error', text: `${printer.name} is clearing its bed. Wait until it is done.` } });
        return;
      }
      delete clearing[printerId];
      set({ bedClear: { ...bedClear, [printerId]: Date.now() }, clearing });
      // Keep watching the printer, so a print started elsewhere drops the confirmation.
      if (st.autoDispatch) {
        startPrintTimer();
        void get().refreshPrinterStatus();
      }
    },

    setAutoDispatch: (on) => {
      set({ autoDispatch: on === true });
      if (!on) return;
      if (Object.keys(get().bedClear).length > 0) startPrintTimer();
      void get().refreshPrinterStatus();
    },
  };
}
