// Store actions for maintenance reminders and phone alerts.
import { addPrintTime, newCare, type PrinterCare } from '../core/maintenance';
import type { PhoneAlertSettings } from '../shared/api';
import type { StoreApi } from './store-core';
import { notifyUser } from './store-print-runtime';
import { errText } from './store-print-shared';
import type { AppState } from './store-types';

export function createCareActions(c: StoreApi): Pick<AppState, 'setCare' | 'loadPhoneAlerts' | 'setPhoneAlerts' | 'testPhoneAlert'> {
  const { set } = c;
  const run = async (call: () => Promise<PhoneAlertSettings & { error?: string }>) => {
    if (typeof window === 'undefined' || typeof window.api?.alertsInfo !== 'function') return;
    try {
      const { error, ...phoneAlerts } = await call();
      set({ phoneAlerts, ...(error ? { notice: { kind: 'error' as const, text: error } } : {}) });
    } catch (err) {
      set({ notice: { kind: 'error', text: errText(err) } });
    }
  };
  return {
    setCare: (id, change) => set((s) => ({ care: { ...s.care, [id]: change(s.care[id] ?? newCare()) } })),
    loadPhoneAlerts: () => run(() => window.api.alertsInfo()),
    setPhoneAlerts: (patch) => run(() => window.api.alertsSet(patch)),
    testPhoneAlert: async () => {
      const res = await window.api.alertsTest().catch((err) => ({ ok: false, error: errText(err) }));
      set({
        notice: res.ok
          ? { kind: 'info', text: 'Test alert sent. It should show on your phone in a moment.' }
          : { kind: 'error', text: res.error ?? 'The test alert was not sent.' },
      });
    },
  };
}

/** Count the hours of a print that ended, and tell the user about maintenance that is due now. */
export function countPrintTime(c: StoreApi, printer: { id: string; name: string }, ms: number): void {
  const old: PrinterCare = c.get().care[printer.id] ?? newCare();
  const { care, nowDue } = addPrintTime(old, ms);
  if (care === old) return;
  c.set((s) => ({ care: { ...s.care, [printer.id]: care } }));
  if (nowDue.length) notifyUser(`Maintenance is due on ${printer.name}`, nowDue.map((t) => t.name).join(', '));
}
