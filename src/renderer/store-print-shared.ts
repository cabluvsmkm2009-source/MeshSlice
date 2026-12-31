// Shared print state and helpers for printer delivery, library access and job context.
import type { PrintJob } from '../shared/print';
import type { PrinterConfig } from '../shared/api';
import { MAX_HISTORY } from './persist';
import type { StoreApi } from './store-core';
import type { Notice, Sending } from './store-types';
import { startPrintTimer } from './store-print-runtime';
import type { PrintSettings } from '../core/types';
import { bambuJobName, gcodeMachine, machineProblem } from '../core/machineMatch';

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

/** A file to send outside the queue. */
export interface DirectFile {
  gcode: string;
  settings: PrintSettings;
  grams: number | null;
  cost: number | null;
  fileId: string;
  /** Something that went wrong without stopping the send. */
  warning?: string;
}

const HANDOFF_MS = 24 * 60 * 60_000;

export function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function jobUid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

/** Why a printer cannot get a file now. */
export function stillSending(printer: PrinterConfig, now: Sending, fileName: string): string {
  return `"${now.fileName}" is still being sent to ${printer.name}, so "${fileName}" was not started. Start it again in a moment.`;
}

/** Library save/read and printer upload helpers, shared by the print action groups. */
export function createPrintHelpers(c: StoreApi) {
  const { set, get } = c;
  const jobContexts = new Map<string, JobContext>();
  let handedOff: HandedOff[] = [];
  /** The last message about a send that failed. */
  let failed: Notice | null = null;

  /** Reserve a printer for one file, so that no other one goes to it. False when it already gets a file. */
  function claim(printer: PrinterConfig, entry: Sending): boolean {
    if (get().sending[printer.id]) return false;
    set((st) => ({ sending: { ...st.sending, [printer.id]: entry } }));
    return true;
  }

  function release(printerId: string): void {
    set((st) => {
      const { [printerId]: _done, ...sending } = st.sending;
      return { sending };
    });
  }

  /** Say how a send went. Several can end together, and good news must not hide that another one failed. */
  function report(kind: Notice['kind'], text: string): void {
    const shown = get().notice;
    const notice: Notice = shown && shown === failed ? { kind: 'error', text: `${shown.text} ${text}` } : { kind, text };
    if (notice.kind === 'error') failed = notice;
    set({ notice });
  }

  /** Send a file that a person picked, outside the queue. The window stays free, so other printers can get a file meanwhile. */
  async function sendDirect(
    printer: PrinterConfig,
    fileName: string,
    prepare: () => Promise<DirectFile>,
    verb = 'Sent',
    preposition = 'to',
  ): Promise<void> {
    if (!claim(printer, { fileName })) {
      set({ notice: { kind: 'error', text: stillSending(printer, get().sending[printer.id], fileName) } });
      return;
    }
    set({ notice: { kind: 'info', text: `Sending "${fileName}" to ${printer.name}\u2026` } });
    let error = '';
    let done = '';
    try {
      const file = await prepare();
      const res = await deliver(printer, fileName, file.gcode, file.settings, file.grams, file.cost, file.fileId);
      if (!res.ok) error = res.error ?? 'The printer refused the upload.';
      const text = res.handedOff
        ? `Opened "${fileName}" in Bambu Connect. Start the print there.`
        : `${verb} "${fileName}" ${preposition} ${printer.name}. The print is starting.`;
      done = file.warning ? `${text} (${file.warning})` : text;
    } catch (err) {
      error = errText(err);
    } finally {
      release(printer.id);
    }
    if (error) return report('error', error);
    report('info', done);
    await get().refreshPrinterStatus(printer.id);
  }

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
      const { printQueue, sending } = get();
      const protectIds = [...printQueue, ...Object.values(sending).flatMap(({ job }) => (job ? [job] : []))].map((q) => q.fileId);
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
    to: PrinterConfig,
    fileName: string,
    gcode: string,
    settings: PrintSettings,
    grams: number | null,
    cost: number | null,
    fileId = '',
  ): Promise<{ ok: boolean; error?: string; job?: PrintJob; handedOff?: boolean }> {
    // It can be changed or removed while the file was read or saved.
    const printer = get().printers.find((p) => p.id === to.id);
    if (!printer) return { ok: false, error: `${to.name} is no longer set up, so "${fileName}" was not sent.` };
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
    set((st) => ({
      printWatching: true,
      printHistory: [job, ...st.printHistory].slice(0, MAX_HISTORY),
      seenBusy: { ...st.seenBusy, [entry.printerId]: true },
    }));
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

  return { saveToLibrary, readGcode, claim, release, report, sendDirect, deliver, claimHandOff, getJobContext, deleteJobContext };
}

export type PrintHelpers = ReturnType<typeof createPrintHelpers>;
