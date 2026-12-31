// Store actions for the phone view, and the state it gets from the window.
import type { PhoneInfo } from '../shared/api';
import type { AppState } from './store-types';
import type { StoreApi } from './store-core';
import { errText } from './store-print-shared';

export function createPhoneActions(c: StoreApi): Pick<AppState, 'loadPhone' | 'setPhone' | 'setPhoneLan' | 'newPhoneLink'> {
  const { set, get } = c;
  async function run(call: () => Promise<PhoneInfo>): Promise<void> {
    if (typeof window === 'undefined' || typeof window.api?.phoneInfo !== 'function') return;
    try {
      set({ phone: await call() });
      sendPhoneState(get());
    } catch (err) {
      set({ notice: { kind: 'error', text: errText(err) } });
    }
  }
  return {
    loadPhone: () => run(() => window.api.phoneInfo()),
    setPhone: (on) => run(() => window.api.phoneSet(on)),
    setPhoneLan: (allow) => run(() => window.api.phoneSetLan(allow)),
    newPhoneLink: () => run(() => window.api.phoneNewLink()),
  };
}

/** Give the phone view the newest printer state. Does nothing while it is off. */
export function sendPhoneState(st: AppState): void {
  if (!st.phone?.on || typeof window === 'undefined' || typeof window.api?.phoneSync !== 'function') return;
  const alerts: Record<string, string> = {};
  for (const p of st.printers) {
    const watch = st.failureNotes[p.id];
    const text = [st.printAlerts[p.id], watch && watch.tone !== 'ok' ? watch.text : ''].filter(Boolean).join(' ');
    if (text) alerts[p.id] = text;
  }
  window.api.phoneSync({ printers: st.printers, statuses: st.printerStatuses, alerts, queued: st.printQueue.length });
}
