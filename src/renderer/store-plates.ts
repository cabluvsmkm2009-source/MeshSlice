// Store actions for plates.
import { plateUid, type AppState, type PlateRecord } from './store-types';
import { staleSlice } from './store-helpers';
import { plateSliceOf, showSlice } from './store-slice';
import type { StoreApi } from './store-core';

export function createPlatesActions(c: StoreApi): Pick<AppState, 'addPlate' | 'switchPlate' | 'renamePlate' | 'deletePlate'> {
  const { set, get, hist, plateFields } = c;
  const currentPlate = (st: AppState): PlateRecord => ({
    id: st.activePlateId,
    name: st.activePlateName,
    objects: st.objects,
    settings: st.settings,
  });
  const deletedNotice = { kind: 'info' as const, text: 'Deleted a plate. Undo can bring it back.' };
  return {
    addPlate: () => {
      const st = get();
      if (st.busy) return;
      const names = new Set([st.activePlateName, ...st.otherPlates.map((p) => p.name)]);
      let n = st.otherPlates.length + 2;
      while (names.has(`Plate ${n}`)) n++;
      set({
        ...hist(st),
        ...staleSlice(st),
        otherPlates: [...st.otherPlates, currentPlate(st)],
        activePlateId: plateUid(),
        activePlateName: `Plate ${n}`,
        ...plateFields({ objects: [], settings: { ...st.settings } }),
        notice: null,
      });
    },

    switchPlate: (id) => {
      const st = get();
      if (id === st.activePlateId || st.busy) return;
      const target = st.otherPlates.find((p) => p.id === id);
      if (!target) return;
      const ready = plateSliceOf(st.plateSlices, target);
      // Switching a plate is only a view change: no undo step and no "unsaved changes" mark.
      set({
        ...staleSlice(st),
        otherPlates: st.otherPlates.map((p) => (p.id === id ? currentPlate(st) : p)),
        activePlateId: target.id,
        activePlateName: target.name,
        ...plateFields(target),
        // A plate that was sliced and not changed since shows its layers again when Preview opens.
        ...(ready ? { ...showSlice(ready), mode: 'model' as const } : {}),
        notice: null,
      });
    },

    renamePlate: (name) => set((st) => ({ ...hist(st, 'plate-name'), activePlateName: String(name ?? '').slice(0, 60) })),

    deletePlate: (id) => {
      const st = get();
      if (st.busy) return;
      if (id === st.activePlateId) {
        if (st.otherPlates.length === 0) {
          set({ notice: { kind: 'error', text: 'You cannot delete the only plate.' } });
          return;
        }
        const next = st.otherPlates[0];
        set({
          ...hist(st),
          ...staleSlice(st),
          otherPlates: st.otherPlates.slice(1),
          activePlateId: next.id,
          activePlateName: next.name,
          ...plateFields(next),
          notice: deletedNotice,
        });
        return;
      }
      if (!st.otherPlates.some((p) => p.id === id)) return;
      set({
        ...hist(st),
        ...staleSlice(st),
        otherPlates: st.otherPlates.filter((p) => p.id !== id),
        notice: deletedNotice,
      });
    },
  };
}
