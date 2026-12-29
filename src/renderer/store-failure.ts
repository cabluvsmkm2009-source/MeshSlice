// Camera checks for failed prints: look every few seconds, pause on a failure, and say so
// plainly when nothing is being watched.
import {
  CHECK_EVERY_MS,
  evaluateFailure,
  newFailureWatch,
  resumeFailureWatch,
  type FailureWatchState,
} from '../core/failureWatch';
import type { PrinterConfig, PrinterStatus } from '../shared/api';
import type { AppState } from './store-types';
import type { StoreApi } from './store-core';
import { notifyUser } from './store-print-runtime';
import { errText } from './store-print-shared';

interface Slot {
  watch: FailureWatchState;
  lastCheck: number;
  running: boolean;
  errors: number;
  /** The print was seen paused after an alert, so printing again means a person resumed it. */
  sawPause: boolean;
}
const slots = new Map<string, Slot>();
/** Camera or model errors in a row before the person is told. */
const MAX_ERRORS = 3;

/** Forget a printer that was removed or changed. */
export function forgetFailureWatch(printerId: string): void {
  slots.delete(printerId);
}

/** Short fingerprint of a picture, to notice a camera that is stuck. */
function fingerprint(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return `${text.length}:${h >>> 0}`;
}

/** Pause a print that looks failed, and tell the person what happened. */
export async function pauseFailedPrint(c: StoreApi, printer: PrinterConfig, reason: string, frame?: string): Promise<boolean> {
  let error = '';
  try {
    const res = await window.api.printerAction(printer, 'pause');
    if (!res.ok) error = res.error ?? 'The printer refused the command.';
  } catch (err) {
    error = errText(err);
  }
  const text = error
    ? `${reason} The print could not be paused: ${error} Check the printer now.`
    : `${reason} The print is paused. Look at it before you go on.`;
  c.set((st) => ({
    failureNotes: { ...st.failureNotes, [printer.id]: { tone: 'fail', text, ...(frame ? { frame } : {}) } },
    notice: { kind: 'error', text: `${printer.name}: ${text}` },
  }));
  notifyUser(error ? `Failed print on ${printer.name}, not paused` : `Print paused on ${printer.name}`, text);
  return !error;
}

/** Start the camera checks that are due. Runs beside the status checks and never throws. */
export function runFailureChecks(c: StoreApi, statuses: Record<string, PrinterStatus>, now = Date.now()): Promise<void>[] {
  const { get } = c;
  const st = get();
  const jobs: Promise<void>[] = [];
  const notes = { ...st.failureNotes };
  let changed = false;
  const drop = (id: string) => {
    if (notes[id]) {
      delete notes[id];
      changed = true;
    }
  };
  for (const printer of st.printers) {
    const status = statuses[printer.id];
    const slot = slots.get(printer.id);
    if (!printer.failureWatch) {
      slots.delete(printer.id);
      drop(printer.id);
      continue;
    }
    // Offline says nothing about the print: keep everything as it is.
    if (!status || status.state === 'offline') continue;
    if (status.state === 'paused') {
      if (slot?.watch.alerted) slot.sawPause = true;
      continue;
    }
    if (status.state !== 'printing') {
      slots.delete(printer.id);
      drop(printer.id);
      continue;
    }
    const open = st.printHistory.find((j) => j.state === 'printing' && j.printerId === printer.id);
    const key = `${open?.id ?? ''}|${status.fileName}`;
    let cur = slot;
    if (!cur || cur.watch.key !== key) {
      cur = { watch: newFailureWatch(key), lastCheck: 0, running: false, errors: 0, sawPause: false };
      slots.set(printer.id, cur);
      drop(printer.id);
    }
    if (cur.sawPause) {
      cur.watch = resumeFailureWatch(cur.watch, now);
      cur.sawPause = false;
      drop(printer.id);
    }
    if (cur.running || now - cur.lastCheck < CHECK_EVERY_MS) continue;
    cur.running = true;
    cur.lastCheck = now;
    jobs.push(checkOnce(c, printer, cur));
  }
  if (changed) c.set({ failureNotes: notes });
  return jobs;
}

async function checkOnce(c: StoreApi, printer: PrinterConfig, slot: Slot): Promise<void> {
  const { set, get } = c;
  const note = (tone: 'ok' | 'warn', text: string) =>
    set((st) => {
      const old = st.failureNotes[printer.id];
      if (old?.tone === tone && old.text === text) return {};
      return { failureNotes: { ...st.failureNotes, [printer.id]: { tone, text } } };
    });
  try {
    let error = '';
    let score = 0;
    let frame = '';
    try {
      const res = await window.api.failureCheck(printer);
      if (res.ok && typeof res.score === 'number') {
        score = res.score;
        frame = res.dataUrl ?? '';
      } else error = res.error ?? 'The camera check gave no answer.';
    } catch (err) {
      error = errText(err);
    }
    // The print ended, or the printer changed, while the check ran.
    if (slots.get(printer.id) !== slot || get().printerStatuses[printer.id]?.state !== 'printing') return;
    if (error) {
      slot.errors++;
      if (slot.errors < MAX_ERRORS) return;
      note('warn', `The camera is not watching this print. ${error}`);
      if (slot.errors === MAX_ERRORS) notifyUser(`The camera is not watching ${printer.name}`, error);
      return;
    }
    slot.errors = 0;
    const res = evaluateFailure(slot.watch, score, fingerprint(frame), Date.now());
    slot.watch = res.state;
    if (res.stuck) {
      note('warn', 'The camera is not watching this print. It sends the same picture again and again.');
      return;
    }
    if (!res.failed) {
      note('ok', slot.watch.ignored ? 'Camera checks are off for this print.' : 'The camera is watching this print.');
      return;
    }
    const paused = await pauseFailedPrint(c, printer, 'The camera shows what looks like a failed print.', frame);
    // Try again with the next pictures when the pause did not work.
    if (!paused) slot.watch = { ...slot.watch, alerted: false };
  } finally {
    slot.running = false;
  }
}

export function createFailureActions(
  c: StoreApi,
): Pick<AppState, 'loadFailureModel' | 'downloadFailureModel' | 'deleteFailureModel' | 'resumeIgnoringFailure'> {
  const { set, get } = c;
  return {
    loadFailureModel: async () => {
      if (typeof window === 'undefined' || typeof window.api?.failureModel !== 'function') return;
      try {
        set({ failureModel: await window.api.failureModel() });
      } catch (err) {
        set({ notice: { kind: 'error', text: errText(err) } });
      }
    },

    downloadFailureModel: async () => {
      if (get().failureModelPart !== null) return;
      set({ failureModelPart: 0 });
      const stop = window.api.onFailureModelProgress((part) => set({ failureModelPart: part }));
      try {
        const res = await window.api.failureModelDownload();
        if (!res.ok) set({ notice: { kind: 'error', text: res.error ?? 'The download failed.' } });
      } catch (err) {
        set({ notice: { kind: 'error', text: errText(err) } });
      } finally {
        stop();
        set({ failureModelPart: null });
        await get().loadFailureModel();
      }
    },

    deleteFailureModel: async () => {
      try {
        await window.api.failureModelDelete();
      } catch (err) {
        set({ notice: { kind: 'error', text: errText(err) } });
      }
      await get().loadFailureModel();
    },

    resumeIgnoringFailure: async (printerId) => {
      const slot = slots.get(printerId);
      if (slot) slot.watch = { ...slot.watch, ignored: true };
      await get().printerAction('resume', printerId);
    },
  };
}
