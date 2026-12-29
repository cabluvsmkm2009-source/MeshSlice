// Shared print state and helpers for printer delivery, library access and job context.
import type { PrintJob } from '../shared/print';
import type { PrinterConfig } from '../shared/api';
import { MAX_HISTORY } from './persist';
import type { StoreApi } from './store-core';
import { startPrintTimer } from './store-print-runtime';
import type { PrintSettings } from '../core/types';

/** G-code and settings of jobs sent in this session, kept for a saved failure outcome or a retry. */
export interface JobContext {
  gcode: string;
  settings: PrintSettings;
  spoolId: string;
}
export function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function jobUid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

/** Library save/read and printer upload helpers, shared by the print action groups. */
export function createPrintHelpers(c: StoreApi) {
  const { set, get } = c;
  const jobContexts = new Map<string, JobContext>();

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
      const protectIds = get().printQueue.map((q) => q.fileId);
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
  ): Promise<{ ok: boolean; error?: string; job?: PrintJob }> {
    let res: { ok: boolean; error?: string };
    // Every print uses up the bed confirmation, also when the upload fails: it may have started.
    set((st) => {
      const bedClear = { ...st.bedClear };
      delete bedClear[printer.id];
      return { bedClear };
    });
    try {
      res = await window.api.printerPrint(printer, fileName, gcode);
    } catch (err) {
      res = { ok: false, error: errText(err) };
    }
    if (!res.ok) return { ok: false, error: res.error ?? 'The printer refused the upload.' };
    const cur = get();
    const spoolId = printer.spoolmanSpoolId?.trim() ?? '';
    const job: PrintJob = {
      id: jobUid('job'),
      printerId: printer.id,
      printerName: printer.name,
      fileName,
      startedAt: Date.now(),
      endedAt: null,
      state: 'printing',
      grams,
      cost,
      ...(spoolId ? { spoolId } : {}),
      ...(fileId ? { fileId } : {}),
    };
    jobContexts.set(job.id, { gcode, settings: { ...settings }, spoolId });
    while (jobContexts.size > 20) {
      const oldest = jobContexts.keys().next().value;
      if (oldest === undefined) break;
      jobContexts.delete(oldest);
    }
    set({
      printWatching: true,
      printHistory: [job, ...cur.printHistory].slice(0, MAX_HISTORY),
    });
    startPrintTimer();
    return { ok: true, job };
  }

  function getJobContext(jobId: string): JobContext | undefined {
    return jobContexts.get(jobId);
  }

  function deleteJobContext(jobId: string): void {
    jobContexts.delete(jobId);
  }

  return { saveToLibrary, readGcode, deliver, getJobContext, deleteJobContext };
}

export type PrintHelpers = ReturnType<typeof createPrintHelpers>;
