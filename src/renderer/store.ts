// MeshSlice store: initial state, action groups and start-up wiring.
import { create } from 'zustand';
import { DEFAULT_SETTINGS } from '../core/types';
import { isPlateWarning, plateWarningNotice } from './plate-warning';
import { SIM_START_SPEED } from '../core/simulate';
import { MATERIAL_PRESETS, PRINTER_PRESETS } from '../core/presets';
import { slicerBusyText } from '../shared/slicer';
import { DEFAULT_UPDATE_FEED_URL } from '../shared/update';
import { loadStoredState, saveStoredState, whenSaveFails, setLegacyTokenPageStorage } from './persist';
import { migratePrinterSecrets } from './printer-secrets';
import type { PrinterSecrets } from '../shared/api';
import { plateUid, SIM_OFF, type AppState } from './store-types';
import { attachRecoveryAutosave, setRecoveryStore } from './recovery';
import { createStoreCore } from './store-core';
import { setPrintStatusHandler } from './store-print-runtime';
import { createPrintHelpers } from './store-print-shared';
import { trayStatusOf } from './print-status';
import { createSettingsActions } from './store-settings';
import { createPresetActions } from './store-presets';
import { createImportActions } from './store-import';
import { createAddActions } from './store-import-project';
import { createModelActions } from './store-model';
import { createPaintActions } from './store-paint';
import { createCopyActions } from './store-copy';
import { createSplitActions } from './store-split';
import { createShapeActions } from './store-shape';
import { createRepairActions } from './store-repair';
import { createNoticeFixActions } from './store-notice-fix';
import { createToolsActions } from './store-tools';
import { createSculptActions, createSculptLayerActions } from './store-sculpt';
import { createDirectPickActions } from './store-direct-pick';
import { createDirectEditActions, createDirectStepActions } from './store-direct';
import { createCutActions } from './store-cut';
import { createPartsActions } from './store-parts';
import { createPlatesActions } from './store-plates';
import { createSliceActions } from './store-slice';
import { createPreviewActions } from './store-preview';
import { createExportActions } from './store-export';
import { createProjectActions } from './store-project';
import { createAppActions } from './store-app';
import { createOrcaActions } from './store-orca';
import { createPrintActions } from './store-print';
import { createQueueActions } from './store-queue';
import { createLibraryActions } from './store-library';
import { createRetryActions } from './store-retry';
import { createFarmControlActions } from './store-farm-controls';
import { createOutcomeActions } from './store-outcomes';
import { createSpoolActions } from './store-spools';
import { createFailureActions } from './store-failure';
import { createCareActions } from './store-care';
import { createPhoneActions, sendPhoneState } from './store-phone';
import { createCadActions } from './store-cad';
import { createEngineeringActions } from './store-engineering';
import { defaultCadOperation } from '../core/cad';
import { rectangleSketch } from '../core/sketch';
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
export type {
  AppState,
  BoolOp,
  DirectFeature,
  DirectEditOp,
  DirectSelection,
  CutKeep,
  GizmoMode,
  Notice,
  PatternOptions,
  PendingXform,
  PlateRecord,
  SceneObject,
  Snapshot,
  Tool,
  TransformUpdate,
} from './store-types';
export { PALETTE, DEG, uid, plateUid } from './store-types';
export { pickExportModels } from './store-helpers';
import { storedPart, storedPartChanged } from './store-stored';
export { scheduleRecoverySave, cancelRecoverySave, flushRecoverySave, attachRecoveryAutosave } from './recovery';
const stored = loadStoredState();
const defaultPrinterId = PRINTER_PRESETS[0].id;
const defaultMaterialId = MATERIAL_PRESETS[0].id;

// The store joins action groups from sibling modules. Shared helpers (undo, object edits,
// export and project loading) live in store-core.ts; each group gets that context.
export const useStore = create<AppState>((set, get) => {
  const core = createStoreCore(set, get);
  const print = createPrintHelpers(core);
  return {
    objects: [],
    selectedId: null,
    selectedIds: [],
    mode: 'model',
    settings: stored.settings ?? { ...DEFAULT_SETTINGS },
    tool: null,
    pending: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    gizmoMode: 'translate',
    gizmoSpeed: stored.gizmoSpeed ?? 1,
    preview: null,
    previewLayer: 0,
    hiddenFeatures: [],
    showGhost: true,
    ...SIM_OFF,
    simSpeed: SIM_START_SPEED,
    gcode: null,
    plateSlices: {},
    question: null,
    orcaSettings: null,
    orcaSettingsError: '',
    showAllSettings: false,
    resinJob: null,
    sliceStats: null,
    sliceSource: null,
    sliceWarnings: [],
    showSeams: true,
    setupOpen: false,
    setupSeen: stored.setupSeen ?? false,
    theme: stored.theme ?? 'dark',
    orcaPrinters: null,
    orcaOptions: null,
    orcaBusy: false,
    orcaError: '',
    busy: false,
    busyText: '',
    canCancelSlice: false,
    sliceProgress: null,
    notice: null,
    plateWarningDismissed: false,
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
    printerStatuses: {},
    seenBusy: {},
    printQueue: stored.printQueue ?? [],
    sendingJob: null,
    autoDispatch: stored.autoDispatch ?? false,
    bedClear: {},
    clearing: {},
    spools: stored.spools ?? [],
    failureNotes: {},
    failureModel: null,
    failureModelPart: null,
    phone: null,
    phoneAlerts: null,
    care: stored.care ?? {},
    printLibrary: [],
    printAlerts: {},
    printStatus: null,
    printWatching: false,
    printOutcomes: [],
    printWebcamFrame: null,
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
    preflight: null,
    preflightMarkers: [],
    preflightMap: 'none',
    preflightMapData: null,
    checkLayer: null,
    repairStatus: null,
    sliceCompare: null,
    gcodeCompare: null,
    sketchPoints: [],
    paintColor: '#e5484d',
    paintErase: false,
    paintSupport: null,
    paintFeature: null,
    paintRadius: 3,
    cutJoint: 'none',
    cutGap: 0.25,
    cutJointSize: 6,
    sketchHeight: 10,
    directDist: 5,
    directSize: 2,
    directSegments: 6,
    faceTiltX: 0,
    faceTiltY: 0,
    holeDiameter: 8,
    holeDepth: 10,
    holeThrough: true,
    varRadiusStart: 1,
    varRadiusEnd: 4,
    sculptSymmetry: 'off',
    sculptDynamic: false,
    sculptLayers: [],
    sculptMasked: 0,
    sketch: rectangleSketch(),
    cadOp: defaultCadOperation('extrude'),
    cadDraft: null,
    cadBusy: false,
    cadError: null,
    joints: [],
    configurations: [],
    directAngle: 36,
    sculptBrush: 'inflate',
    sculptRadius: 8,
    sculptStrength: 0.5,
    sculptVoxel: 2,
    directSelection: null,
    selectMode: 'objects',

    ...createSettingsActions(core),
    ...createPresetActions(core),
    ...createImportActions(core),
    ...createAddActions(core),
    ...createModelActions(core),
    ...createPaintActions(core),
    ...createCopyActions(core),
    ...createSplitActions(core),
    ...createShapeActions(core),
    ...createRepairActions(core),
    ...createNoticeFixActions(core),
    ...createToolsActions(core),
    ...createSculptActions(core),
    ...createSculptLayerActions(core),
    ...createDirectPickActions(core),
    ...createDirectEditActions(core),
    ...createDirectStepActions(core),
    ...createCutActions(core),
    ...createPartsActions(core),
    ...createPlatesActions(core),
    ...createSliceActions(core),
    ...createPreviewActions(core),
    ...createExportActions(core),
    ...createProjectActions(core),
    ...createAppActions(core),
    ...createOrcaActions(core),
    ...createPrintActions(core, print),
    ...createQueueActions(core, print),
    ...createLibraryActions(core, print),
    ...createRetryActions(core, print),
    ...createFarmControlActions(core),
    ...createOutcomeActions(core),
    ...createSpoolActions(core),
    ...createFailureActions(core),
    ...createPhoneActions(core),
    ...createCareActions(core),
    ...createCadActions(core),
    ...createEngineeringActions(core),
  };
});
// A pre-slice check result belongs to the plate it was run on. Clear it when the plate or settings change.
useStore.subscribe((s, prev) => {
  if (s.objects !== prev.objects || s.settings !== prev.settings) {
    if (s.preflight) useStore.setState({ preflight: null, preflightMarkers: [], preflightMapData: null });
  }
  if (s.sliceCompare && (s.objects !== prev.objects || s.settings !== prev.settings)) {
    useStore.setState({ sliceCompare: null, gcodeCompare: null });
  }
});

// Warn at once when a model is moved off the print plate, and clear the warning when the models fit again.
useStore.subscribe((s, prev) => {
  const moved = s.objects !== prev.objects || s.settings !== prev.settings;
  const warning = isPlateWarning(s.notice);
  if (!moved) {
    // After another message closes, show the plate warning again if it still applies and was not closed by the user.
    if (s.notice !== null || prev.notice === null || isPlateWarning(prev.notice) || s.plateWarningDismissed) return;
    const next = plateWarningNotice(s.objects, s.settings);
    if (next) useStore.setState({ notice: next });
    return;
  }
  if (s.plateWarningDismissed) useStore.setState({ plateWarningDismissed: false });
  const next = plateWarningNotice(s.objects, s.settings);
  if (warning) {
    if (!next) useStore.setState({ notice: null });
    else if (next.text !== s.notice?.text) useStore.setState({ notice: next });
  } else if (next && (!s.notice || s.notice === prev.notice)) {
    // Show the warning at once and replace an old message that no longer applies. A message
    // that an action set together with the moved model (for example Auto-arrange) stays on top.
    useStore.setState({ notice: next });
  }
});

// ---- Printer status polling and notifications ----

setPrintStatusHandler(() => {
  void useStore.getState().refreshPrinterStatus();
});

// Background printer watch: start at app start when a printer is set up, and keep going
// while the window is closed. Tokens come from the OS keychain (main process).
function startBackgroundPrintWatch(): void {
  const st = useStore.getState();
  if (st.printers.some((p) => p.id === st.activePrinterId)) st.startPrintWatch();
}

// Keep the Moonraker WebSocket push connections matched to the printer list.
function syncPrinterPush(): void {
  if (typeof window === 'undefined' || typeof window.api?.printerPushWatch !== 'function') return;
  try {
    window.api.printerPushWatch(useStore.getState().printers);
  } catch {
    // Push is optional; polling still runs.
  }
}

// Rewrite page storage without tokens. Used after old page tokens move to the keychain.
function scrubPageTokens(): void {
  if (typeof localStorage === 'undefined') return;
  saveStoredState(storedPart(useStore.getState()));
}

if (typeof window !== 'undefined' && window.api && typeof window.api.secretsLoad === 'function') {
  void (async () => {
    const st = useStore.getState();
    const pagePrinters = st.printers;
    const hasLegacyTokens = pagePrinters.some((p) => !!(p.apiKey || p.obicoToken));
    let loaded: Record<string, unknown> | null = null;
    try {
      loaded = (await window.api.secretsLoad()) as Record<string, unknown>;
    } catch {
      loaded = null;
      if (hasLegacyTokens) {
        setLegacyTokenPageStorage(true);
        useStore.setState({
          notice: {
            kind: 'error',
            text: 'The operating system keychain could not be read. Old printer tokens stay in page storage for now; unlock the keychain and save the printer again.',
          },
        });
      }
      startBackgroundPrintWatch();
      syncPrinterPush();
      return;
    }
    const save =
      typeof window.api.secretsSave === 'function'
        ? (id: string, secrets: { apiKey?: string; obicoToken?: string }) => window.api.secretsSave(id, secrets)
        : undefined;
    const res = await migratePrinterSecrets(pagePrinters, loaded as Record<string, { apiKey?: string; obicoToken?: string }> | null, save);
    if (!res.migrated) {
      // Keep the page tokens in memory and in page storage; a later start can try again.
      setLegacyTokenPageStorage(true);
      useStore.setState({
        notice: { kind: 'error', text: res.error ?? 'The printer token was not saved in the operating system keychain.' },
      });
    } else {
      setLegacyTokenPageStorage(false);
      if (res.printers.length) useStore.setState({ printers: res.printers });
      // Page storage must not keep a copy of any old token after a good migration.
      if (res.needsScrub) scrubPageTokens();
      const locked = res.printers.filter((p) => (loaded as Record<string, PrinterSecrets>)[p.id]?.unreadable && !p.apiKey && !p.obicoToken);
      if (locked.length) {
        useStore.setState({
          notice: {
            kind: 'error',
            text: `The saved keys of ${locked.map((p) => p.name).join(', ')} could not be read, because the keychain of your system did not open them. They are still saved. Unlock the keychain and start MeshSlice Studio again, or type the key again in the printer settings.`,
          },
        });
      }
    }
    startBackgroundPrintWatch();
    syncPrinterPush();
  })();
} else {
  startBackgroundPrintWatch();
  syncPrinterPush();
}

if (typeof window !== 'undefined' && window.api) {
  void useStore.getState().loadLibrary();
  void useStore.getState().loadPhone();
  void useStore.getState().loadFailureModel();
  // The phone view shows what the window knows. Every status check makes a new statuses object.
  useStore.subscribe((s, prev) => {
    if (
      s.printerStatuses !== prev.printerStatuses ||
      s.printers !== prev.printers ||
      s.printAlerts !== prev.printAlerts ||
      s.failureNotes !== prev.failureNotes ||
      s.printQueue !== prev.printQueue
    ) {
      sendPhoneState(s);
    }
  });
  if (typeof window.api.onPrinterPush === 'function') {
    let pushTimer: ReturnType<typeof setTimeout> | null = null;
    window.api.onPrinterPush(() => {
      // A burst of Moonraker messages causes one coalesced status read.
      if (pushTimer) return;
      pushTimer = setTimeout(() => {
        pushTimer = null;
        void useStore.getState().refreshPrinterStatus();
      }, 200);
    });
  }
  useStore.subscribe((s, prev) => {
    if (s.printers !== prev.printers) syncPrinterPush();
  });
}

// Tell the main process what the tray indicator should show.
if (typeof window !== 'undefined' && window.api && typeof window.api.trayStatus === 'function') {
  let lastTray = '';
  const sendTrayStatus = () => {
    const st = useStore.getState();
    const printer = st.printers.find((p) => p.id === st.activePrinterId);
    const status = trayStatusOf(printer, st.printStatus, st.printWatching && !!printer);
    const key = JSON.stringify(status);
    if (key === lastTray) return;
    lastTray = key;
    try {
      window.api.trayStatus(status);
    } catch {
      // The tray is optional (a browser preview has no main process).
    }
  };
  useStore.subscribe(sendTrayStatus);
  sendTrayStatus();
}

// Save settings, presets and recent projects between starts.
if (typeof localStorage !== 'undefined') {
  whenSaveFails(() =>
    // The save runs inside a store change, so the message waits for its end.
    queueMicrotask(() =>
      useStore.setState({
        notice: {
          kind: 'error',
          text: 'MeshSlice Studio could not save your settings, printers and queue. Changes from now on are lost when you close it.',
        },
      }),
    ),
  );
  useStore.subscribe((s, prev) => {
    if (storedPartChanged(s, prev)) saveStoredState(storedPart(s));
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
