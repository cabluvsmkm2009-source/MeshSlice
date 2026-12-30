// What MeshSlice does with the status of one printer: job history, alerts, filament, bed clearing and the queue.
// Each printer is asked and handled by itself, so one that does not answer cannot hold up the others.
import type { PrinterConfig, PrinterStatus } from '../shared/api';
import type { PrintJob } from '../shared/print';
import { keepBedClear } from '../core/farmQueue';
import { isOtherFile } from '../core/machineMatch';
import { evaluateWatchdog, newWatchdogState, type WatchdogState } from '../core/printWatchdog';
import { gramsUsed, takeFromSpool } from '../core/spools';
import { isBusy } from './print-status';
import { beginClearing, runClearing } from './store-clearing';
import { countPrintTime } from './store-care';
import type { StoreApi } from './store-core';
import { pauseFailedPrint, runFailureChecks } from './store-failure';
import { notifyUser } from './store-print-runtime';
import { errText, type JobContext, type PrintHelpers } from './store-print-shared';
import type { AppState } from './store-types';

/** Latest watchdog state per printer id. */
const watchdogs: Record<string, WatchdogState> = {};
/** Time in which a printer must show a job it was sent. */
const START_MS = 8000;
/** Last progress seen per open job, for the filament of a print that stops early. */
const lastProgress = new Map<string, number>();
/** Status checks that are running, per printer id. */
const running = new Map<string, Promise<void>>();

type Ended = 'error' | 'cancelled' | 'completed';

/** One status of one printer, and what was found out about it so far. */
interface Look {
  printer: PrinterConfig;
  status: PrinterStatus;
  prev: PrinterStatus | null;
  now: number;
  /** The printer that the print window shows. */
  shown: boolean;
  isActive: boolean;
  wasActive: boolean;
  /** The print that MeshSlice sent and that has not ended. */
  job?: PrintJob;
  /** The job with its changes, to write back into the history. */
  changed?: PrintJob;
  /** First look at a print that ran when the app closed. */
  firstLook: boolean;
  /** The printer was asked before the job was sent. */
  tooOld: boolean;
  ended: Ended | null;
  alert: string;
  obicoFailed: boolean;
  frame: string | null;
  notice: AppState['notice'];
}

/** Forget what was remembered about a printer that is removed. */
export function forgetPrinterStatus(id: string): void {
  delete watchdogs[id];
}

/** Ask one printer and handle the answer. While that runs, a second call waits for the same answer, so no job ends twice. */
export function refreshPrinter(c: StoreApi, print: PrintHelpers, asked: PrinterConfig): Promise<void> {
  const busy = running.get(asked.id);
  if (busy) return busy;
  const run = (async () => {
    const askedAt = Date.now();
    const status = await askPrinter(asked);
    // The printer can be changed or removed while it was asked.
    const printer = c.get().printers.find((p) => p.id === asked.id);
    if (printer) await handleStatus(c, print, printer, status, askedAt);
  })().finally(() => running.delete(asked.id));
  running.set(asked.id, run);
  return run;
}

async function askPrinter(printer: PrinterConfig): Promise<PrinterStatus> {
  try {
    return await window.api.printerStatus(printer);
  } catch (err) {
    return {
      state: 'offline',
      stateText: '',
      fileName: '',
      progress: 0,
      layer: null,
      layers: null,
      nozzleTemp: null,
      nozzleTarget: null,
      bedTemp: null,
      bedTarget: null,
      timeElapsed: null,
      timeRemaining: null,
      error: errText(err),
    };
  }
}

const isRunning = (status: PrinterStatus | null) => status?.state === 'printing' || status?.state === 'paused';

async function handleStatus(
  c: StoreApi,
  print: PrintHelpers,
  printer: PrinterConfig,
  status: PrinterStatus,
  askedAt: number,
): Promise<void> {
  // A print that a person started in Bambu Connect.
  if (
    printer.kind === 'bambu' &&
    isRunning(status) &&
    !c.get().printHistory.some((j) => j.state === 'printing' && j.printerId === printer.id)
  ) {
    print.claimHandOff(printer, status.fileName);
  }
  const look = firstView(c.get(), printer, status, askedAt);
  runWatchdog(look);
  if (c.get().printWatching) noteLostLink(look);
  noteObico(look);
  look.ended = howItEnded(look);
  if (look.ended) {
    noteEnd(c.get(), look, look.ended);
    countPrintTime(c, printer, printedMs(look));
  }
  // Emergency stop must not wait for a camera or Spoolman. A busy status starts nothing, so it can go in at once.
  if (isBusy(status)) c.set((st) => statusPatch(st, printer.id, status));
  await takeFrame(c, look);

  let failed: JobContext | null = null;
  if (look.ended && look.job) {
    if (look.ended !== 'completed') failed = print.getJobContext(look.job.id) ?? null;
    print.deleteJobContext(look.job.id);
    await takeFilament(c, look, look.job, look.ended);
  }

  storeLook(c, look);
  // A print that ended while the app was closed: somebody may have been at the printer since.
  if (look.ended === 'completed' && look.job && !look.firstLook) beginClearing(c, printer, look.alert);
  runClearing(c, { [printer.id]: status }, look.now, printer.id);
  if (look.obicoFailed) void pauseFailedPrint(c, printer, 'Obico sees what looks like a failed print.');
  runFailureChecks(c, { [printer.id]: status });
  if (failed && look.job) keepOutcome(c, look, look.job, failed);
  // Only this printer has a fresh status. Another one may have started something since it was asked.
  if (c.get().autoDispatch && c.get().printQueue.length > 0) void c.get().dispatchQueueJob(undefined, undefined, printer.id);
}

function firstView(st: AppState, printer: PrinterConfig, status: PrinterStatus, askedAt: number): Look {
  const now = Date.now();
  const shown = printer.id === st.activePrinterId;
  const prev = (shown ? st.printStatus : null) ?? st.printerStatuses[printer.id] ?? null;
  const look: Look = {
    printer,
    status,
    prev,
    now,
    shown,
    isActive: isRunning(status),
    wasActive: isRunning(prev),
    job: st.printHistory.find((j) => j.state === 'printing' && (j.printerId ? j.printerId === printer.id : j.printerName === printer.name)),
    firstLook: false,
    tooOld: false,
    ended: null,
    alert: '',
    obicoFailed: false,
    frame: null,
    notice: null,
  };
  // The printer may have finished a print from before the app closed, or have another file by now.
  if (look.job?.restored === true && status.state !== 'offline') {
    look.firstLook = true;
    const { restored: _, ...seen } = look.job;
    const other = isOtherFile(look.job.fileName, status.fileName);
    look.changed = other ? { ...seen, state: 'cancelled', endedAt: now } : seen;
    look.job = other ? undefined : look.changed;
  }
  look.tooOld = !!look.job && look.job.startedAt >= askedAt;
  if (look.isActive && look.job && !look.tooOld) lastProgress.set(look.job.id, status.progress);
  return look;
}

/** Built-in failure checks work without Obico or any account. */
function runWatchdog(look: Look): void {
  const { printer, status } = look;
  const checked = evaluateWatchdog(
    watchdogs[printer.id] ?? newWatchdogState(),
    {
      key: `${printer.id}|${status.fileName}`,
      state: status.state,
      progress: Math.round(status.progress * 10) / 10,
      layer: status.layer,
      nozzleTemp: status.nozzleTemp,
      nozzleTarget: status.nozzleTarget,
      error: status.error,
    },
    look.now,
  );
  watchdogs[printer.id] = checked.state;
  look.alert = checked.alert || '';
  if (checked.raised) {
    look.notice = { kind: 'error', text: `Built-in check on ${printer.name}: ${checked.alert}` };
    notifyUser(`Check the print on ${printer.name}`, checked.alert);
  }
}

/** Network loss: keep polling in the background and tell the user once when the link drops. */
function noteLostLink(look: Look): void {
  const { printer, status, prev } = look;
  if (status.state !== 'offline' || !prev || prev.state === 'offline') return;
  look.notice = {
    kind: 'error',
    text: `Lost connection to ${printer.name}. MeshSlice Studio will reconnect when the printer is back.`,
  };
  notifyUser(`Lost connection to ${printer.name}`, 'MeshSlice Studio will keep trying in the background.');
}

/** Obico failure detection: tell the user once when an alert or an Obico pause starts. */
function noteObico(look: Look): void {
  const { printer, status, prev } = look;
  const ob = status.obico;
  if (!ob || ob.error) return;
  if (ob.alerted && !prev?.obico?.alerted) {
    look.obicoFailed = !!printer.failureWatch && status.state === 'printing';
    look.notice = {
      kind: 'error',
      text: `Obico detected a possible print failure on ${printer.name}. Check the print before you go on.`,
    };
    notifyUser(`Possible print failure on ${printer.name}`, status.fileName || 'Obico detected a problem with the current print.');
  } else if (ob.pausedByObico && status.state === 'paused' && !prev?.obico?.pausedByObico) {
    look.notice = {
      kind: 'error',
      text: `Obico paused the print on ${printer.name} because it detected a possible failure.`,
    };
    notifyUser(`Obico paused the print on ${printer.name}`, status.fileName || 'A possible print failure was detected.');
  }
}

function howItEnded({ status, job, now, tooOld, isActive, wasActive }: Look): Ended | null {
  // A printer needs a moment to begin. Until then it can still show the end of the print before.
  const notYet = !!job && (tooOld || (!lastProgress.has(job.id) && now - job.startedAt <= START_MS));
  if (notYet && status.state === 'idle') return null;
  if (wasActive && !isActive && status.state !== 'offline' && !status.busy) {
    return status.state === 'error' ? 'error' : status.progress >= 99 ? 'completed' : 'cancelled';
  }
  if (job && status.state === 'error') return 'error';
  // Finished too fast for a poll to see it running, or it never started.
  if (job && status.state === 'idle' && !status.busy) return status.progress >= 99 ? 'completed' : 'cancelled';
  return null;
}

/** How long the print ran. The printer's own count is best; it can be gone once the print has ended. */
function printedMs({ status, prev, job, now }: Look): number {
  const sec = Math.max(status.timeElapsed ?? 0, prev?.timeElapsed ?? 0);
  return sec > 0 ? sec * 1000 : job && !job.restored ? now - job.startedAt : 0;
}

function noteEnd(st: AppState, look: Look, ended: Ended): void {
  const { printer, status, job } = look;
  if (job) look.changed = { ...job, state: ended, endedAt: look.now };
  const label = ended === 'completed' ? 'Print finished' : ended === 'error' ? 'Print stopped with an error' : 'Print stopped';
  const name = status.fileName || job?.fileName || 'job';
  const clearsItself = ended === 'completed' && job && !look.firstLook && printer.autoClear;
  const next = clearsItself
    ? ' The printer clears its bed now.'
    : ' Clear the bed, then click Bed is clear in Farm to start the next queued job.';
  look.notice = {
    kind: ended === 'completed' ? 'info' : 'error',
    text: `${label}: ${name} on ${printer.name}.${st.autoDispatch && st.printQueue.length > 0 ? next : ''}`,
  };
  notifyUser(`${label} on ${printer.name}`, name, ended === 'completed' ? 'done' : 'trouble');
}

/** A camera picture: a fresh one while the shown printer prints, and one at the end of a failed or cancelled job. */
async function takeFrame(c: StoreApi, look: Look): Promise<void> {
  // The answer of a printer can come after the window has closed.
  if (typeof window === 'undefined' || typeof window.api?.printerWebcam !== 'function') return;
  const failed = look.ended !== null && look.ended !== 'completed';
  if (!(look.shown && look.isActive) && !failed) return;
  try {
    const shot = await window.api.printerWebcam(look.printer);
    if (!shot.ok || !shot.dataUrl) return;
    look.frame = shot.dataUrl;
    if (look.shown || !c.get().printWebcamFrame) c.set({ printWebcamFrame: shot.dataUrl });
  } catch {
    // Keep the last frame when the camera does not answer.
  }
}

/** Subtract the filament once, when the print ends. A stopped print used a part of it. */
async function takeFilament(c: StoreApi, look: Look, job: PrintJob, ended: Ended): Promise<void> {
  const used = gramsUsed(job.grams, ended, lastProgress.get(job.id) ?? 0);
  lastProgress.delete(job.id);
  if (used <= 0) return;
  const { printer } = look;
  const amount = `${ended === 'completed' ? '' : 'about '}${used.toFixed(1)} g`;
  const said = look.notice?.text ?? '';
  const spoolId = (job.spoolId ?? '').trim();
  const kept = { ...job, ...look.changed };
  if (!spoolId) {
    const spool = c.get().spools.find((s) => s.id === job.localSpoolId);
    if (!spool) return;
    c.set((s) => ({ spools: takeFromSpool(s.spools, spool.id, used) }));
    look.changed = { ...kept, usedGrams: used };
    const left = c.get().spools.find((s) => s.id === spool.id)?.remainingGrams ?? 0;
    look.notice = { kind: look.notice?.kind ?? 'info', text: `${said} Used ${amount} of ${spool.name}, ${left.toFixed(0)} g left.` };
    return;
  }
  const notTaken = (error: string) => {
    look.notice = { kind: 'error', text: `Spoolman: ${error} The use of ${used.toFixed(1)} g was not subtracted.` };
  };
  try {
    const result = await window.api.spoolmanUse(printer.spoolmanUrl ?? '', spoolId, used);
    if (!result.ok) return notTaken(result.error ?? 'the filament use was not saved.');
    look.changed = { ...kept, spoolId, spoolDeducted: true, usedGrams: used };
    const left = typeof result.remainingWeight === 'number' ? `, ${result.remainingWeight.toFixed(1)} g left` : '';
    look.notice = { kind: look.notice?.kind ?? 'info', text: `${said} Spoolman: used ${amount} from spool #${spoolId}${left}.` };
  } catch (err) {
    notTaken(errText(err));
  }
}

/** The last answer of a printer, unless it was removed meanwhile. */
function statusPatch(st: AppState, id: string, status: PrinterStatus): Partial<AppState> {
  if (!st.printers.some((p) => p.id === id)) return {};
  return {
    printerStatuses: { ...st.printerStatuses, [id]: status },
    ...(status.state === 'offline' ? {} : { seenBusy: { ...st.seenBusy, [id]: isBusy(status) } }),
    ...(st.activePrinterId === id ? { printStatus: status } : {}),
  };
}

/** Write one look into the store. Everything is read again here, because other printers and prints go on meanwhile. */
function storeLook(c: StoreApi, look: Look): void {
  const { status, changed, notice } = look;
  const id = look.printer.id;
  c.set((st) => {
    // The printer was removed while its camera or Spoolman was asked: only the job is still of use.
    const history = changed ? { printHistory: st.printHistory.map((j) => (j.id === changed.id ? changed : j)) } : {};
    if (!st.printers.some((p) => p.id === id)) return history;
    const { [id]: _alert, ...printAlerts } = st.printAlerts;
    const { [id]: _clear, ...bedClear } = st.bedClear;
    return {
      ...history,
      ...statusPatch(st, id, status),
      printAlerts: look.alert ? { ...printAlerts, [id]: look.alert } : printAlerts,
      bedClear: { ...bedClear, ...keepBedClear(_clear === undefined ? {} : { [id]: _clear }, { [id]: status }, look.now) },
      ...(notice ? { notice } : {}),
    };
  });
}

/** Fix this print: a stopped, failed or cancelled job saves its G-code, settings, layer and webcam frame. */
function keepOutcome(c: StoreApi, look: Look, job: PrintJob, ctx: JobContext): void {
  const { status, printer } = look;
  const layer = typeof status.layer === 'number' && status.layer >= 0 ? status.layer : null;
  const lh = Math.max(0.02, ctx.settings.layerHeight);
  const first = Math.max(0.02, Math.min(ctx.settings.firstLayerHeight, 2));
  void c.get().savePrintOutcome({
    printerName: printer.name,
    fileName: status.fileName || job.fileName,
    state: look.ended === 'error' ? 'failed' : 'cancelled',
    failureHeight: layer !== null && layer > 0 ? first + (layer - 1) * lh : null,
    failureLayer: layer,
    totalLayers: typeof status.layers === 'number' ? status.layers : null,
    gcode: ctx.gcode,
    settings: ctx.settings,
    spoolId: ctx.spoolId,
    webcamFrame: look.frame ?? c.get().printWebcamFrame,
    obicoAlert: !!(status.obico?.alerted || status.obico?.pausedByObico),
    notes: '',
  });
}
