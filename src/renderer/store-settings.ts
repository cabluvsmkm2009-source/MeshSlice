// Store actions for settings, undo/redo, object settings and selection.
import { FLAVOR_END_GCODE, FLAVOR_START_GCODE, objectSettingsFrom, type HeightRange, type PrintSettings, type Vec3 } from '../core/types';
import { isStockEndGcode, isStockStartGcode } from '../core/presets';
import { engineForPath } from '../shared/slicer';
import { SIM_OFF, type AppState, type Snapshot } from './store-types';
import { activeSculptGrid, activeSculptLayers, clearSculptSession, sculptHistoryStep } from './store-sculpt';
import { sculptMaskedCount } from '../core/sculpt';
import { staleSlice, withLayerClamp } from './store-helpers';
import { worldManifold } from './scene';
import { isPlateWarning } from './plate-warning';
import type { StoreApi } from './store-core';

export function createSettingsActions(
  c: StoreApi,
): Pick<
  AppState,
  | 'setNotice'
  | 'setSettings'
  | 'setFlavor'
  | 'selectEngine'
  | 'undo'
  | 'redo'
  | 'toggleObjectCustom'
  | 'patchObjectSettings'
  | 'addHeightRange'
  | 'patchHeightRange'
  | 'removeHeightRange'
  | 'setMode'
  | 'setGizmoMode'
  | 'setTheme'
  | 'setGizmoSpeed'
  | 'select'
  | 'selectMany'
  | 'setSelectMode'
> {
  const { set, get, snapshotOf, restoreOf, hist, editObjects, resetCoalesce } = c;
  /** State patch for undo or redo: the snapshot fields, the new history and the tool state reset. */
  const restoreHistory = (st: AppState, target: Snapshot, past: Snapshot[], future: Snapshot[], keepSculpt = false): Partial<AppState> => ({
    ...staleSlice(st),
    ...restoreOf(target),
    past,
    future,
    dirty: true,
    tool: keepSculpt ? st.tool : null,
    directSelection: null,
    sketchPoints: [],
    measurePoints: [],
    sculptLayers: activeSculptLayers(),
    sculptMasked: activeSculptGrid() ? sculptMaskedCount(activeSculptGrid()!) : 0,
    notice: null,
    // The object may have changed: the Repair panel checks it again when it has no status.
    repairStatus: null,
  });
  return {
    setNotice: (notice) => {
      const dismissed = notice === null && isPlateWarning(get().notice);
      set({ notice, ...(dismissed ? { plateWarningDismissed: true } : {}) });
    },

    setSettings: (patch) => {
      set((st) => ({ ...hist(st, 'settings'), ...staleSlice(st), settings: withLayerClamp({ ...st.settings, ...patch }) }));
    },

    setFlavor: (flavor) => {
      set((st) => {
        const patch: Partial<PrintSettings> = { flavor };
        // Replace the start/end G-code only when it is still a stock template.
        if (isStockStartGcode(st.settings.startGcode)) {
          patch.startGcode = FLAVOR_START_GCODE[flavor];
        }
        if (isStockEndGcode(st.settings.endGcode)) {
          patch.endGcode = FLAVOR_END_GCODE[flavor];
        }
        return { ...hist(st), ...staleSlice(st), settings: { ...st.settings, ...patch } };
      });
    },

    selectEngine: (engine) => {
      set((st) => {
        if (st.settings.engine === engine) return {};
        const patch: Partial<PrintSettings> = { engine };
        // Do not keep the other engine's program path.
        if (engine !== 'builtin' && engineForPath(st.settings.externalPath) !== engine) {
          patch.externalPath = st.detectedSlicers.find((d) => d.engine === engine)?.path ?? '';
        }
        return { ...hist(st, 'settings'), ...staleSlice(st), settings: { ...st.settings, ...patch } };
      });
    },

    undo: () => {
      const st = get();
      if (st.past.length === 0) return;
      const prev = st.past[st.past.length - 1];
      const current = snapshotOf(st);
      const future = [current, ...st.future].slice(0, 60);
      resetCoalesce();
      // A sculpt stroke undoes alone: the sculpt tool stays on and the grid goes back with the model.
      const keepSculpt = sculptHistoryStep(prev, current);
      if (!keepSculpt) clearSculptSession();
      set(restoreHistory(st, prev, st.past.slice(0, -1), future, keepSculpt));
    },

    redo: () => {
      const st = get();
      if (st.future.length === 0) return;
      const next = st.future[0];
      const current = snapshotOf(st);
      const past = [...st.past, current];
      if (past.length > 60) past.shift();
      resetCoalesce();
      const keepSculpt = sculptHistoryStep(next, current);
      if (!keepSculpt) clearSculptSession();
      set(restoreHistory(st, next, past, st.future.slice(1), keepSculpt));
    },

    toggleObjectCustom: (id, enabled) => {
      set((st) => editObjects(st, (o) => (o.id === id ? { ...o, settings: enabled ? objectSettingsFrom(st.settings) : undefined } : o)));
    },

    patchObjectSettings: (id, patch) => {
      set((st) =>
        editObjects(
          st,
          (o) => {
            if (o.id !== id) return o;
            const base = o.settings ?? objectSettingsFrom(st.settings);
            return { ...o, settings: { ...base, ...patch } };
          },
          `objsettings:${id}`,
        ),
      );
    },

    addHeightRange: (id) => {
      set((st) =>
        editObjects(st, (o) => {
          if (o.id !== id) return o;
          const world = worldManifold(o);
          const top = world.boundingBox().max[2];
          world.delete();
          const base = o.settings ?? objectSettingsFrom(st.settings);
          const range: HeightRange = {
            id: `hr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
            fromZ: 0,
            toZ: Math.max(0.2, Math.round(top * 10) / 10),
            layerHeight: st.settings.layerHeight,
            perimeters: base.perimeters,
            infillDensity: base.infillDensity,
            infillPattern: base.infillPattern,
          };
          return { ...o, heightRanges: [...(o.heightRanges ?? []), range] };
        }),
      );
    },

    patchHeightRange: (id, rangeId, patch) => {
      set((st) =>
        editObjects(
          st,
          (o) => {
            if (o.id !== id || !o.heightRanges) return o;
            return {
              ...o,
              heightRanges: o.heightRanges.map((r) => {
                if (r.id !== rangeId) return r;
                const next = { ...r, ...patch };
                if (patch.fromZ !== undefined) next.fromZ = Math.max(0, patch.fromZ);
                if (patch.toZ !== undefined) next.toZ = Math.max(0, patch.toZ);
                if (patch.layerHeight !== undefined) {
                  next.layerHeight = Math.min(st.settings.layerHeight, Math.max(0.02, patch.layerHeight));
                }
                if (patch.perimeters !== undefined) next.perimeters = Math.min(12, Math.max(0, Math.round(patch.perimeters)));
                if (patch.infillDensity !== undefined) next.infillDensity = Math.min(100, Math.max(0, patch.infillDensity));
                return next;
              }),
            };
          },
          `heightrange:${id}:${rangeId}`,
        ),
      );
    },

    removeHeightRange: (id, rangeId) => {
      set((st) =>
        editObjects(st, (o) => {
          if (o.id !== id || !o.heightRanges) return o;
          const left = o.heightRanges.filter((r) => r.id !== rangeId);
          if (left.length === 0) {
            const { heightRanges: _drop, ...rest } = o;
            return rest;
          }
          return { ...o, heightRanges: left };
        }),
      );
    },

    setMode: (mode) => {
      const st = get();
      // Leaving Preview stops a running print simulation; the full preview shows when you come back.
      if (mode === 'model' && st.simulating) {
        const last = st.preview ? Math.max(0, st.preview.layers.length - 1) : 0;
        set({ mode, ...SIM_OFF, previewLayer: last });
      } else {
        set({ mode });
      }
    },

    setGizmoMode: (gizmoMode) => set({ gizmoMode }),
    setTheme: (theme) => set({ theme }),

    // Custom drag speed: any number from 0.1 to 10; 1 is normal. A bad number resets to 1.
    setGizmoSpeed: (v) => set({ gizmoSpeed: Number.isFinite(v) ? Math.min(10, Math.max(0.1, v)) : 1 }),

    select: (id, additive = false) => {
      const st = get();
      let selectedIds: string[];
      if (!id) selectedIds = [];
      else if (additive) {
        selectedIds = st.selectedIds.includes(id) ? st.selectedIds.filter((x) => x !== id) : [...st.selectedIds, id];
      } else selectedIds = [id];
      const selectedId = selectedIds.length ? selectedIds[selectedIds.length - 1] : null;
      const keepPick = Boolean(st.directSelection && selectedIds.includes(st.directSelection.objectId));
      set({ selectedId, selectedIds, ...(keepPick ? {} : { directSelection: null }) });
      // When a tool is active, keep the operand centred on the new selection.
      if (st.tool && selectedId) {
        const obj = st.objects.find((o) => o.id === selectedId);
        if (obj) set({ pending: { position: [...obj.position] as Vec3, rotation: [0, 0, 0], scale: [1, 1, 1] } });
      }
    },

    selectMany: (ids, additive = false) => {
      const st = get();
      const wanted = ids.filter((id) => st.objects.some((o) => o.id === id));
      let selectedIds: string[];
      if (additive) {
        selectedIds = [...st.selectedIds];
        for (const id of wanted) {
          if (selectedIds.includes(id)) selectedIds = selectedIds.filter((x) => x !== id);
          else selectedIds.push(id);
        }
      } else {
        selectedIds = wanted;
      }
      const selectedId = selectedIds.length ? selectedIds[selectedIds.length - 1] : null;
      const keepPick = Boolean(st.directSelection && selectedIds.includes(st.directSelection.objectId));
      set({ selectedId, selectedIds, ...(keepPick ? {} : { directSelection: null }) });
      if (st.tool && selectedId) {
        const obj = st.objects.find((o) => o.id === selectedId);
        if (obj) set({ pending: { position: [...obj.position] as Vec3, rotation: [0, 0, 0], scale: [1, 1, 1] } });
      }
    },

    setSelectMode: (selectMode) => {
      set((st) => ({
        selectMode,
        ...(st.tool?.kind === 'select' ? { tool: { kind: 'select' as const, mode: selectMode } } : {}),
        directSelection: null,
      }));
    },
  };
}
