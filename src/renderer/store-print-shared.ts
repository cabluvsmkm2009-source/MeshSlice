// Shared print state and helpers for printer delivery, library access and job context.
import type { PrintJob } from '../shared/print';
import type { PrinterConfig } from '../shared/api';
import { MAX_HISTORY } from './persist';
import type { StoreApi } from './store-core';
import { startPrintTimer } from './store-print-runtime';
import type { PrintSettings } from '../core/types';
import { bambuJobName, gcodeMachine, machineProblem, stampMachine } from '../core/machineMatch';
import { allPrinterPresets } from '../core/presets';
import type { AppState } from './store-types';

/** G-code and settings of jobs sent in this session, kept for a saved failure outcome or a retry. */
export interface JobContext {
  gcode: string;
  settings: PrintSettings;
  spoolId: string;
}

/** A file that Bambu Connect got. Its history entry starts when the printer shows this name. */
interface HandedOff {
  printerId: string;
  name: string;
  at: number;
  job: Omit<PrintJob, 'id' | 'startedAt'>;
  context: JobContext;
}
const HANDOFF_MS = 24 * 60 * 60_000;

export function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Write the printer into G-code that was sliced here and does not name one. A file from elsewhere stays as it is. */
export function labelMachine(
  st: Pick<AppState, 'sliceSource' | 'settings' | 'printerPreset' | 'userPrinterPresets'>,
  gcode: string,
): string {
  if (st.sliceSource?.startsWith('G-code file:')) return gcode;
  const preset = allPrinterPresets(st.userPrinterPresets).find((p) => p.id === st.printerPreset);
  return stampMachine(gcode, st.settings.printerName || preset?.label || '');
}

export function jobUid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

/** Library save/read and printer upload helpers, shared by the print action groups. */
export function createPrintHelpers(c: StoreApi) {
  const { set, get } = c;
  const jobContexts = new Map<string, JobContext>();
  let handedOff: HandedOff[] = [];

  async function saveToLibrary(
    fileName: string,
    gcode: string,
    grams: number | null,
    cost: number | null,
  ): Promise<{ fileId: string; error: string }> {
    if (typeof window === 'undefined' || typeof window.api?.librarySave !== 'function') {
      return { fileId: '', error: '' };
    }
    try {
      const { printQueue, sendingJob } = get();
      const protectIds = [...printQueue, ...(sendingJob ? [sendingJob] : [])].map((q) => q.fileId);
      const res = await window.api.librarySave(fileName, gcode, grams, cost, protectIds);
      if (res.ok && res.file?.id) {
        set((st) => ({ printLibrary: [res.file!, ...st.printLibrary.filter((f) => f.id !== res.file!.id)].slice(0, 200) }));
        return { fileId: res.file.id, error: '' };
      }
      return { fileId: '', error: res.error ?? 'The G-code was not added to the print library.' };
    } catch (err) {
      return { fileId: '', error: errText(err) };
    }
  }

  /** Read G-code from the print library, or from this session's job context. */
  async function readGcode(fileId: string | undefined, jobId?: string): Promise<string | null> {
    const id = String(fileId ?? '').trim();
    if (id && typeof window !== 'undefined' && typeof window.api?.libraryRead === 'function') {
      try {
        const res = await window.api.libraryRead(id);
        if (res.ok && res.gcode) return res.gcode;
      } catch {
        // Fall through to the in-memory copy.
      }
    }
    const ctx = jobId ? jobContexts.get(jobId) : undefined;
    return ctx ? ctx.gcode : null;
  }

  /** Upload G-code to one printer and add an open history job when the printer accepts it. */
  async function deliver(
    printer: PrinterConfig,
    fileName: string,
    gcode: string,
    settings: PrintSettings,
    grams: number | null,
    cost: number | null,
    fileId = '',
  ): Promise<{ ok: boolean; error?: string; job?: PrintJob; handedOff?: boolean }> {
    // G-code for another machine can damage the printer, so no way of sending gets around this.
    const wrong = machineProblem(gcodeMachine(gcode), printer);
    if (wrong) return { ok: false, error: wrong };
    let res: { ok: boolean; error?: string; handedOff?: boolean };
    // Every print uses up the bed confirmation, also when the upload fails: it may have started.
    set((st) => {
      const bedClear = { ...st.bedClear };
      delete bedClear[printer.id];
      const clearing = { ...st.clearing };
      delete clearing[printer.id];
      return { bedClear, clearing };
    });
    try {
      res = await window.api.printerPrint(printer, fileName, gcode);
    } catch (err) {
      res = { ok: false, error: errText(err) };
    }
    if (!res.ok) return { ok: false, error: res.error ?? 'The printer refused the upload.' };
    const spoolId = printer.spoolmanSpoolId?.trim() ?? '';
    const localSpoolId = spoolId ? '' : (printer.spoolId?.trim() ?? '');
    const entry: HandedOff['job'] = {
      printerId: printer.id,
      printerName: printer.name,
      fileName,
      endedAt: null,
      state: 'printing',
      grams,
      cost,
      ...(spoolId ? { spoolId } : {}),
      ...(localSpoolId ? { localSpoolId } : {}),
      ...(fileId ? { fileId } : {}),
    };
    const context: JobContext = { gcode, settings: { ...settings }, spoolId };
    if (res.handedOff) {
      const name = bambuJobName(fileName);
      handedOff = handedOff.filter((h) => h.printerId !== printer.id || h.name !== name).slice(-19);
      handedOff.push({ printerId: printer.id, name, at: Date.now(), job: entry, context });
      set({ printWatching: true });
      startPrintTimer();
      return { ok: true, handedOff: true };
    }
    return { ok: true, job: openJob(entry, context) };
  }

  /** Add an open history job. */
  function openJob(entry: HandedOff['job'], context: JobContext): PrintJob {
    const job: PrintJob = { ...entry, id: jobUid('job'), startedAt: Date.now() };
    jobContexts.set(job.id, context);
    while (jobContexts.size > 20) {
      const oldest = jobContexts.keys().next().value;
      if (oldest === undefined) break;
      jobContexts.delete(oldest);
    }
    set((st) => ({ printWatching: true, printHistory: [job, ...st.printHistory].slice(0, MAX_HISTORY) }));
    startPrintTimer();
    return job;
  }

  /** The printer runs a file that went to Bambu Connect: open its history job, so filament is counted. */
  function claimHandOff(printer: PrinterConfig, fileName: string): void {
    const now = Date.now();
    handedOff = handedOff.filter((h) => now - h.at < HANDOFF_MS);
    const found = handedOff.find((h) => h.printerId === printer.id && h.name === bambuJobName(fileName));
    if (!found) return;
    handedOff = handedOff.filter((h) => h !== found);
    // The spool can have changed since the file was handed over.
    const spoolId = printer.spoolmanSpoolId?.trim() ?? '';
    const localSpoolId = spoolId ? '' : (printer.spoolId?.trim() ?? '');
    openJob({ ...found.job, spoolId, localSpoolId }, { ...found.context, spoolId });
  }

  function getJobContext(jobId: string): JobContext | undefined {
    return jobContexts.get(jobId);
  }

  function deleteJobContext(jobId: string): void {
    jobContexts.delete(jobId);
  }

  return { saveToLibrary, readGcode, deliver, claimHandOff, getJobContext, deleteJobContext };
}

export type PrintHelpers = ReturnType<typeof createPrintHelpers>;
