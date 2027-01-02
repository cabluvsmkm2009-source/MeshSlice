// Shared store context: undo snapshots, object edits, replacement and project load.
// Helpers that only one action group uses live in that group's module.
import type { StateCreator } from 'zustand';
import type { Manifold } from 'manifold-3d';
import type { LoadedProject } from '../core/project';
import type { Vec3 } from '../core/types';
import { addRecent } from './persist';
import { plateUid, type AppState, type DirectFeature, type PlateRecord, type SceneObject, type Snapshot, SIM_OFF } from './store-types';
import { staleSlice } from './store-helpers';
import { clearSculptSession } from './store-sculpt';
import { rectangleSketch, type Sketch } from '../core/sketch';
import { defaultCadOperation, type CadOperation } from '../core/cad';
import type { AssemblyJoint, Configuration } from '../core/engineering';
import { trimUndo } from './undo-budget';

type CreateFn = StateCreator<AppState, [], [], AppState>;
type StoreSet = Parameters<CreateFn>[0];
type StoreGet = Parameters<CreateFn>[1];

export type StoreApi = ReturnType<typeof createStoreCore>;

/** An object with a new world-space solid in its place: centered on X/Y, the bottom at the solid's lowest point. Old paint no longer fits and is removed. */
export function seatedObject(o: SceneObject, world: Manifold): SceneObject {
  const bb = world.boundingBox();
  const cx = (bb.min[0] + bb.max[0]) / 2;
  const cy = (bb.min[1] + bb.max[1]) / 2;
  const minZ = bb.min[2];
  const { paint: _paint, supportPaint: _supportPaint, base: _base, features: _features, featureOrigin: _origin, ...rest } = o;
  return {
    ...rest,
    manifold: world.translate([-cx, -cy, -minZ]),
    position: [cx, cy, minZ] as Vec3,
    rotation: [0, 0, 0] as Vec3,
    scale: [1, 1, 1] as Vec3,
  };
}

export function createStoreCore(set: StoreSet, get: StoreGet) {
  // ---- Undo history ----
  // Snapshots share Manifold objects: every model edit makes a new solid.
  let lastCoalesce = { key: '', time: 0 };
  // Changes on every face or edge pick, so the 3D view knows to redraw the highlight.
  let directToken = 0;
  const resetCoalesce = () => {
    lastCoalesce = { key: '', time: 0 };
  };
  const nextDirectToken = () => ++directToken;
  const snapshotOf = (st: AppState): Snapshot => ({
    objects: st.objects,
    settings: st.settings,
    selectedId: st.selectedId,
    selectedIds: st.selectedIds,
    printerPreset: st.printerPreset,
    materialPreset: st.materialPreset,
    otherPlates: st.otherPlates,
    activePlateId: st.activePlateId,
    activePlateName: st.activePlateName,
    joints: st.joints,
    configurations: st.configurations,
  });

  /** Copy the fields of an undo snapshot back into the state. */
  const restoreOf = (s: Snapshot): Partial<AppState> => ({
    objects: s.objects,
    settings: s.settings,
    selectedId: s.selectedId,
    selectedIds: s.selectedIds,
    printerPreset: s.printerPreset,
    materialPreset: s.materialPreset,
    otherPlates: s.otherPlates,
    activePlateId: s.activePlateId,
    activePlateName: s.activePlateName,
    joints: s.joints ?? [],
    configurations: s.configurations ?? [],
  });

  /** Place a new object near the plate centre, shifting for each existing object. */
  const placeAtCenter = (st: AppState, n: number): Vec3 => {
    const offX = ((n % 3) - 1) * Math.min(40, st.settings.bedX * 0.25);
    const offY = ((Math.floor(n / 3) % 3) - 1) * Math.min(40, st.settings.bedY * 0.25);
    return [st.settings.bedX / 2 + offX, st.settings.bedY / 2 + offY, 0];
  };

  /** History patch for an edit that is about to start. Rapid edits with the same key (a drag, typing) become one step. */
  const hist = (st: AppState, key = '', hold = false): Partial<AppState> => {
    const now = Date.now();
    // A held key (one paint stroke) stays one undo step, even when the pointer rests for a while.
    if (key && lastCoalesce.key === key && (hold || now - lastCoalesce.time < 700)) {
      lastCoalesce.time = now;
      return { dirty: true };
    }
    const past = trimUndo([...st.past, snapshotOf(st)]);
    lastCoalesce = { key, time: now };
    return { past, future: [], dirty: true };
  };

  /** Add objects to the active plate, select the last one and record one undo step. */
  const addObjects = (st: AppState, added: SceneObject[], extra: Partial<AppState> = {}) => {
    const last = added[added.length - 1];
    set({
      ...hist(st),
      ...staleSlice(st),
      objects: [...st.objects, ...added],
      selectedId: last.id,
      selectedIds: [last.id],
      mode: 'model',
      ...extra,
    });
  };

  /** Change objects on the active plate, record one undo step and drop stale slice output. */
  const editObjects = (
    st: AppState,
    fn: (o: SceneObject) => SceneObject,
    key = '',
    extra: Partial<AppState> = {},
    hold = false,
  ): Partial<AppState> => ({
    ...hist(st, key, hold),
    ...staleSlice(st),
    objects: st.objects.map(fn),
    directSelection: null,
    ...extra,
  });

  /** State fields for a plate that becomes active. */
  const plateFields = (plate: Pick<PlateRecord, 'objects' | 'settings'>): Partial<AppState> => ({
    objects: plate.objects,
    settings: plate.settings,
    selectedId: null,
    selectedIds: [],
    tool: null,
    directSelection: null,
    sketchPoints: [],
    measurePoints: [],
    cadDraft: null,
    cadError: null,
    mode: 'model',
    checkLayer: null,
    repairStatus: null,
  });

  /**
   * Replace an object's solid with a new world-space solid, keeping it in place.
   * keep carries the feature list for a direct edit (rebuilt from its base shape).
   */
  const replaceWorld = (id: string, world: Manifold, keep?: { base: Manifold; features: DirectFeature[]; origin: Vec3 }) => {
    if (world.isEmpty()) {
      set({ notice: { kind: 'error', text: 'The result is empty. The shape removed everything.' } });
      return;
    }
    set((st) => ({
      ...staleSlice(st),
      ...hist(st),
      directSelection: null,
      objects: st.objects.map((o) => {
        if (o.id !== id) return o;
        const placed = seatedObject(o, world);
        return keep ? { ...placed, base: keep.base, features: keep.features, featureOrigin: keep.origin } : placed;
      }),
    }));
  };

  /** Put a loaded project into the store and reset undo, tools and slice output. */
  const applyLoaded = (
    loaded: {
      objects: LoadedProject['objects'];
      settings: AppState['settings'];
      otherPlates: LoadedProject['otherPlates'] | AppState['otherPlates'];
      activePlate?: { id: string; name: string };
      sketch?: unknown;
      cadOp?: unknown;
      joints?: unknown[];
      configurations?: unknown[];
    },
    info: { projectName: string; dirty: boolean; notice: string; recentPath?: string },
  ): void => {
    const objects = loaded.objects as SceneObject[];
    // The slicer and its program path belong to this computer, not to the project. This holds for every plate.
    const { engine, externalPath } = get().settings;
    const settings = { ...loaded.settings, engine, externalPath };
    const otherPlates = (loaded.otherPlates as PlateRecord[]).map((p) => ({ ...p, settings: { ...p.settings, engine, externalPath } }));
    const activePlateId = loaded.activePlate?.id ?? plateUid();
    const activePlateName = loaded.activePlate?.name ?? 'Plate 1';
    resetCoalesce();
    clearSculptSession();
    const firstId = objects.length ? objects[0].id : null;
    set({
      objects,
      settings,
      otherPlates,
      activePlateId,
      activePlateName,
      sketch: (loaded.sketch as Sketch) ?? rectangleSketch(),
      cadOp: (loaded.cadOp as CadOperation) ?? defaultCadOperation('extrude'),
      cadDraft: null,
      cadError: null,
      joints: (loaded.joints as AssemblyJoint[]) ?? [],
      configurations: (loaded.configurations as Configuration[]) ?? [],
      sketchPoints: [],
      measurePoints: [],
      past: [],
      future: [],
      selectedId: firstId,
      selectedIds: firstId ? [firstId] : [],
      tool: null,
      directSelection: null,
      mode: 'model',
      checkLayer: null,
      repairStatus: null,
      preview: null,
      previewLayer: 0,
      ...SIM_OFF,
      gcode: null,
      plateSlices: {},
      sliceStats: null,
      sliceSource: null,
      sliceWarnings: [],
      busy: false,
      busyText: '',
      sliceProgress: null,
      dirty: info.dirty,
      projectName: info.projectName,
      recentProjects: info.recentPath ? addRecent(get().recentProjects, info.recentPath) : get().recentProjects,
      recovery: null,
      plateWarningDismissed: false,
      notice: { kind: 'info', text: info.notice },
    });
  };

  return {
    set,
    get,
    snapshotOf,
    restoreOf,
    placeAtCenter,
    hist,
    addObjects,
    editObjects,
    plateFields,
    replaceWorld,
    applyLoaded,
    resetCoalesce,
    nextDirectToken,
  };
}
