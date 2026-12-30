// Automatic bed clearing after a finished print, for printers with the hardware for it.
import { DEFAULT_CLEAR_WAIT_S, clearingProblem, stepClearing } from '../core/bedClearing';
import type { PrinterConfig, PrinterStatus } from '../shared/api';
import type { StoreApi } from './store-core';
import { notifyUser } from './store-print-runtime';
import { errText } from './store-print-shared';

/** Begin after a print that finished well. Never after a stopped or failed one. */
export function beginClearing(c: StoreApi, printer: PrinterConfig, alert: string): void {
  if (!printer.autoClear || !c.get().autoDispatch || alert) return;
  const problem = clearingProblem(printer);
  if (problem) {
    c.set({ notice: { kind: 'error', text: `${printer.name} did not clear its bed. ${problem}` } });
    return;
  }
  c.set((st) => ({ clearing: { ...st.clearing, [printer.id]: { phase: 'cooling', until: 0 } } }));
}

/** Move the clearing printers, or only one of them, one step on. Runs after each status check. */
export function runClearing(c: StoreApi, statuses: Record<string, PrinterStatus>, now = Date.now(), only?: string): Promise<void>[] {
  const { get, set } = c;
  const jobs: Promise<void>[] = [];
  for (const [id, state] of Object.entries(get().clearing)) {
    if (only && id !== only) continue;
    const st = get();
    const printer = st.printers.find((p) => p.id === id);
    const step =
      printer && st.autoDispatch
        ? stepClearing(state, printer, statuses[id], st.printAlerts[id] ?? '', now)
        : { next: null, action: 'none' as const };
    set((cur) => {
      const clearing = { ...cur.clearing };
      if (step.next) clearing[id] = step.next;
      else delete clearing[id];
      return { clearing, ...(step.action === 'confirm' ? { bedClear: { ...cur.bedClear, [id]: now } } : {}) };
    });
    if (step.action === 'send' && printer) jobs.push(sendClearing(c, printer));
  }
  return jobs;
}

async function sendClearing(c: StoreApi, printer: PrinterConfig): Promise<void> {
  let error = '';
  try {
    const res = await window.api.printerClearBed(printer);
    if (!res.ok) error = res.error ?? 'The printer refused the clearing G-code.';
  } catch (err) {
    error = errText(err);
  }
  // Someone took over, or the printer went offline, while the G-code ran.
  if (c.get().clearing[printer.id]?.phase !== 'clearing') return;
  c.set((st) => {
    const clearing = { ...st.clearing };
    if (error) delete clearing[printer.id];
    else clearing[printer.id] = { phase: 'settling', until: Date.now() + (printer.clearWaitSec ?? DEFAULT_CLEAR_WAIT_S) * 1000 };
    return {
      clearing,
      ...(error
        ? {
            notice: {
              kind: 'error' as const,
              text: `${printer.name} did not clear its bed: ${error} Clear it by hand, then click Bed is clear.`,
            },
          }
        : {}),
    };
  });
  if (error) notifyUser(`${printer.name} did not clear its bed`, error);
}
