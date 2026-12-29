// Store actions for saved print outcomes ("Fix this print").
import type { PrintOutcomeInput } from '../shared/api';
import type { AppState } from './store-types';
import type { StoreApi } from './store-core';

const MAX_OUTCOMES = 40;

export function createOutcomeActions(c: StoreApi): Pick<AppState, 'loadPrintOutcomes' | 'savePrintOutcome' | 'deletePrintOutcome'> {
  const { set } = c;
  return {
    loadPrintOutcomes: async () => {
      if (typeof window === 'undefined' || !window.api || typeof window.api.outcomesList !== 'function') return;
      try {
        const res = await window.api.outcomesList();
        if (res && Array.isArray(res.outcomes)) set({ printOutcomes: res.outcomes });
        if (res && res.error) set({ notice: { kind: 'error', text: res.error } });
      } catch {
        // The outcome list is optional when the main process is not there (browser preview).
      }
    },

    savePrintOutcome: async (input: PrintOutcomeInput) => {
      if (typeof window === 'undefined' || !window.api || typeof window.api.outcomesSave !== 'function') return null;
      try {
        const res = await window.api.outcomesSave(input);
        if (!res || !res.ok || !res.outcome) {
          set({ notice: { kind: 'error', text: res?.error ?? 'The print outcome was not saved.' } });
          return null;
        }
        const outcome = res.outcome;
        set((st) => ({
          printOutcomes: [outcome, ...st.printOutcomes.filter((o) => o.id !== outcome.id)].slice(0, MAX_OUTCOMES),
        }));
        return outcome;
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : String(err) } });
        return null;
      }
    },

    deletePrintOutcome: async (id: string) => {
      if (typeof window === 'undefined' || !window.api || typeof window.api.outcomesDelete !== 'function') return;
      try {
        await window.api.outcomesDelete(id);
      } catch {
        // Removing the entry from the list below still works in this session.
      }
      set((st) => ({ printOutcomes: st.printOutcomes.filter((o) => o.id !== id) }));
    },
  };
}

