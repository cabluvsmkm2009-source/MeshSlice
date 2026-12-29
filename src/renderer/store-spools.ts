// Store actions for the filament spools kept in MeshSlice.
import { cleanSpool, MAX_SPOOLS } from '../core/spools';
import type { AppState } from './store-types';
import type { StoreApi } from './store-core';

export function createSpoolActions(c: StoreApi): Pick<AppState, 'saveSpool' | 'deleteSpool' | 'setPrinterSpool'> {
  const { set, get } = c;
  return {
    saveSpool: (raw) => {
      const spool = cleanSpool(raw);
      if (!spool) {
        set({ notice: { kind: 'error', text: 'Give the weight of a full spool and the filament left, in grams.' } });
        return false;
      }
      const known = get().spools.some((s) => s.id === spool.id);
      if (!known && get().spools.length >= MAX_SPOOLS) {
        set({ notice: { kind: 'error', text: `MeshSlice Studio keeps up to ${MAX_SPOOLS} spools. Delete an empty one first.` } });
        return false;
      }
      set((st) => ({ spools: known ? st.spools.map((s) => (s.id === spool.id ? spool : s)) : [...st.spools, spool] }));
      return true;
    },

    deleteSpool: (id) =>
      set((st) => ({
        spools: st.spools.filter((s) => s.id !== id),
        printers: st.printers.map((p) => (p.spoolId === id ? { ...p, spoolId: '' } : p)),
      })),

    setPrinterSpool: (printerId, spoolId) =>
      set((st) => ({
        printers: st.printers.map((p) => {
          if (p.id === printerId) return { ...p, spoolId };
          // One spool sits in one printer at a time.
          return spoolId && p.spoolId === spoolId ? { ...p, spoolId: '' } : p;
        }),
      })),
  };
}
