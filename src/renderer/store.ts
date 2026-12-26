// MeshSlice store: initial state, action groups and start-up wiring.
import { create } from 'zustand';
import { DEFAULT_SETTINGS } from '../core/types';
import { MATERIAL_PRESETS, PRINTER_PRESETS } from '../core/presets';
import { slicerBusyText } from '../shared/slicer';
import { DEFAULT_UPDATE_FEED_URL } from '../shared/update';
import { loadStoredState, saveStoredState } from './persist';
import { plateUid, SIM_OFF, type AppState } from './store-types';
import { attachRecoveryAutosave, setRecoveryStore } from './recovery';
import { createStoreCore } from './store-core';
import { setPrintStatusHandler } from './store-print-runtime';
import { createSettingsActions } from './store-settings';
import { createImportActions } from './store-import';
import { createModelActions } from './store-model';
import { createToolsActions } from './store-tools';
import { createPartsActions } from './store-parts';
import { createPlatesActions } from './store-plates';
import { createSliceActions } from './store-slice';
import { createExportActions } from './store-export';
import { createProjectActions } from './store-project';
import { createAppActions } from './store-app';
import { createPrintActions } from './store-print';
export {
  basePrimitive,
  formatDims,
  mat4For,
  objectFromWorld,
  worldDims,
  worldManifold,
  worldPaint,
  worldSupportPaint,
  worldTrianglePositions,
  SHAPE_DIMS,
  SHAPE_LABELS,
} from './scene';
export type { ShapeKind } from './scene';
export type { AppState, BoolOp, DirectFeature, DirectEditOp, DirectSelection, CutKeep, GizmoMode, Notice, PatternOptions, PendingXform, PlateRecord, SceneObject, Snapshot, Tool, TransformUpdate } from './store-types';
export { PALETTE, DEG, uid, plateUid } from './store-types';
export { pickExportModels } from './store-helpers';
export { scheduleRecoverySave, cancelRecoverySave, flushRecoverySave, attachRecoveryAutosave } from './recovery';
const stored = loadStoredState();
const defaultPrinterId = PRINTER_PRESETS[0].id;
const defaultMaterialId = MATERIAL_PRESETS[0].id;

// The store joins action groups from sibling modules. Shared helpers (undo, object edits,
// export and project loading) live in store-core.ts; each group gets that context.
export const useStore = create<AppState>((set, get) => {
  const core = createStoreCore(set, get);
  return {
    objects: [],
    selectedId: null,
    selectedIds: [],
    mode: 'model',
    settings: stored.settings ?? { ...DEFAULT_SETTINGS },
    tool: null,
    pending: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    gizmoMode: 'translate',
    gizmoSpeed: 1,
    preview: null,
    previewLayer: 0,
    hiddenFeatures: [],
    showGhost: true,
    ...SIM_OFF,
    simSpeed: 60,
    gcode: null,
    sliceStats: null,
    sliceSource: null,
    busy: false,
    busyText: '',
    notice: null,
    detectedSlicers: [],
    slicerDownloads: [],
    slicerProgress: null,
    printers: stored.printers ?? [],
    activePrinterId: stored.activePrinterId ?? stored.printers?.[0]?.id ?? '',
    userFonts: stored.userFonts ?? [],
    textFontId: stored.textFontId ?? 'block',
    openScadPath: stored.openScadPath ?? '',
    openScadParams: stored.openScadParams ?? '',
    openScadVersion: '',
    openScadChecked: false,
    updateFeedUrl: stored.updateFeedUrl || DEFAULT_UPDATE_FEED_URL,
    updateAutoCheck: stored.updateAutoCheck ?? true,
    updateInfo: null,
    updateChecking: false,
    updateDownloading: false,
    updateProgress: null,
    downloadedUpdate: null,
    updateInstallMessage: '',
    updatePrompt: null,
    filamentPricePerKg: stored.filamentPricePerKg ?? 20,
    printHistory: stored.printHistory ?? [],
    printStatus: null,
    printWatching: false,
    projectName: 'project',
    dirty: false,
    recovery: null,
    past: [],
    future: [],
    printerPreset: stored.printerPreset ?? defaultPrinterId,
    materialPreset: stored.materialPreset ?? defaultMaterialId,
    userPrinterPresets: stored.userPrinterPresets ?? [],
    userMaterialPresets: stored.userMaterialPresets ?? [],
    recentPrinterPresets: stored.recentPrinterPresets ?? [],
    recentProjects: stored.recentProjects ?? [],
    otherPlates: [],
    activePlateId: plateUid(),
    activePlateName: 'Plate 1',
    measurePoints: [],
    sketchPoints: [],
    paintColor: '#e5484d',
    paintErase: false,
    paintSupport: null,
    sketchHeight: 10,
    directDist: 5,
    directSize: 2,
    directSegments: 6,
    directAngle: 36,
    sculptBrush: 'inflate',
    sculptRadius: 8,
    sculptStrength: 0.5,
    sculptVoxel: 2,
    directSelection: null,

    ...createSettingsActions(core),
    ...createImportActions(core),
    ...createModelActions(core),
    ...createToolsActions(core),
    ...createPartsActions(core),
    ...createPlatesActions(core),
    ...createSliceActions(core),
    ...createExportActions(core),
    ...createProjectActions(core),
    ...createAppActions(core),
    ...createPrintActions(core),
  };
});
// ---- Printer status polling and notifications ----

setPrintStatusHandler(() => {
  void useStore.getState().refreshPrinterStatus();
});

// Save settings, presets and recent projects between starts.
if (typeof localStorage !== 'undefined') {
  useStore.subscribe((s, prev) => {
    if (
      s.settings !== prev.settings ||
      s.printerPreset !== prev.printerPreset ||
      s.materialPreset !== prev.materialPreset ||
      s.userPrinterPresets !== prev.userPrinterPresets ||
      s.userMaterialPresets !== prev.userMaterialPresets ||
      s.recentPrinterPresets !== prev.recentPrinterPresets ||
      s.recentProjects !== prev.recentProjects ||
      s.printers !== prev.printers ||
      s.activePrinterId !== prev.activePrinterId ||
      s.userFonts !== prev.userFonts ||
      s.textFontId !== prev.textFontId ||
      s.openScadPath !== prev.openScadPath ||
      s.openScadParams !== prev.openScadParams ||
      s.updateFeedUrl !== prev.updateFeedUrl ||
      s.updateAutoCheck !== prev.updateAutoCheck ||
      s.filamentPricePerKg !== prev.filamentPricePerKg ||
      s.printHistory !== prev.printHistory
    ) {
      saveStoredState({
        settings: s.settings,
        printerPreset: s.printerPreset,
        materialPreset: s.materialPreset,
        userPrinterPresets: s.userPrinterPresets,
        userMaterialPresets: s.userMaterialPresets,
        recentPrinterPresets: s.recentPrinterPresets,
        recentProjects: s.recentProjects,
        printers: s.printers,
        activePrinterId: s.activePrinterId,
        userFonts: s.userFonts,
        textFontId: s.textFontId,
        filamentPricePerKg: s.filamentPricePerKg,
        printHistory: s.printHistory,
        openScadPath: s.openScadPath,
        openScadParams: s.openScadParams,
        updateFeedUrl: s.updateFeedUrl,
        updateAutoCheck: s.updateAutoCheck,
      });
    }
  });
}

// Show slicer download progress in the busy overlay and the settings button.
if (typeof window !== 'undefined' && window.api && typeof window.api.onSlicerProgress === 'function') {
  window.api.onSlicerProgress((p) => {
    const st = useStore.getState();
    if (!st.busy || !st.slicerProgress || st.slicerProgress.engine !== p.engine) return;
    useStore.setState({ slicerProgress: p, busyText: slicerBusyText(p) });
  });
}

// The main process owns the update feed address. Show the address it saved.
if (typeof window !== 'undefined' && window.api && typeof window.api.updateFeedGet === 'function') {
  void window.api
    .updateFeedGet()
    .then((url) => {
      if (typeof url === 'string' && url) useStore.setState({ updateFeedUrl: url });
    })
    .catch(() => {});
}

// Show update download progress while a download runs.
if (typeof window !== 'undefined' && window.api && typeof window.api.onUpdateProgress === 'function') {
  window.api.onUpdateProgress((p) => {
    if (useStore.getState().updateDownloading) useStore.setState({ updateProgress: p });
  });
}

// Tell the main process when there are unsaved changes, so it can warn before closing.
if (typeof window !== 'undefined' && window.api && typeof window.api.setDirty === 'function') {
  useStore.subscribe((s, prev) => {
    if (s.dirty !== prev.dirty) window.api.setDirty(s.dirty);
  });
}

// Keep a recovery copy of unsaved work in the background, so an unexpected close loses nothing.
setRecoveryStore(useStore);
if (typeof window !== 'undefined' && window.api && typeof window.api.recoverySave === 'function') {
  attachRecoveryAutosave();
}

