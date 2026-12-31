import type { Manifold } from 'manifold-3d';
import type { Vec3 } from '../core/types';
import { clearSculptMask as clearGridMask, invertSculptMask as invertGridMask, mirrorDab, sculptMaskedCount } from '../core/sculpt';
import { worldManifold } from './scene';
import {
  applyBrushDab,
  SCULPT_RADIUS_MAX,
  SCULPT_RADIUS_MIN,
  SCULPT_STRENGTH_MAX,
  SCULPT_STRENGTH_MIN,
  SCULPT_VOXEL_MAX,
  SCULPT_VOXEL_MIN,
  sculptGridFromManifold,
  sculptManifoldFromGrid,
  type BrushDab,
  type SculptBrush,
} from '../core/sculpt';
import type { AppState, SceneObject, SculptPointer } from './store-types';
import { staleSlice } from './store-helpers';
import type { StoreApi } from './store-core';
import {
  activeSculptLayers,
  composeSculptGrid,
  currentSculptSession,
  forgetSculptGrids,
  rememberSculptGrid,
  resetSculptBase,
  setSculptSession,
  syncSculptWorking,
} from './sculpt-session';

let layerCounter = 0;

function bboxCenter(m: Manifold): Vec3 {
  const bb = m.boundingBox();
  return [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, (bb.min[2] + bb.max[2]) / 2];
}

/** Swap the world solid of one object after a sculpt change, without a new undo step. */
function sculptedObjects(objects: SceneObject[], id: string, world: Manifold): SceneObject[] {
  return objects.map((o) => {
    if (o.id !== id) return o;
    const bb = world.boundingBox();
    const cx = (bb.min[0] + bb.max[0]) / 2;
    const cy = (bb.min[1] + bb.max[1]) / 2;
    const minZ = bb.min[2];
    // The geometry changed shape, so old paint and stored features no longer fit it.
    const { paint: _paint, supportPaint: _supportPaint, base: _base, features: _features, featureOrigin: _origin, ...rest } = o;
    return {
      ...rest,
      manifold: world.translate([-cx, -cy, -minZ]),
      position: [cx, cy, minZ] as Vec3,
      rotation: [0, 0, 0] as Vec3,
      scale: [1, 1, 1] as Vec3,
    };
  });
}

/** Start sculpting the selected model: it becomes a voxel grid that the brush changes. */
export function startSculpt(c: StoreApi, tool: Extract<NonNullable<AppState['tool']>, { kind: 'sculpt' }>): void {
  const { set, get, hist } = c;
  const st = get();
  if (st.selectedIds.length !== 1) {
    set({ notice: { kind: 'error', text: 'Select one model first, then start sculpt.' } });
    return;
  }
  const target = st.objects.find((o) => o.id === st.selectedId);
  if (!target || target.blocker) {
    set({ notice: { kind: 'error', text: 'Select a model first, then start sculpt.' } });
    return;
  }
  // Only a model you can see can be clicked with a brush.
  if (!target.visible) {
    set({ notice: { kind: 'error', text: 'Show the model first, then start sculpt.' } });
    return;
  }
  try {
    const world = worldManifold(target);
    const grid = sculptGridFromManifold(world, st.sculptVoxel);
    const remeshed = sculptManifoldFromGrid(grid);
    if (remeshed.isEmpty()) throw new Error('Voxel remesh failed on this model.');
    setSculptSession({
      objectId: target.id,
      grid,
      lastPoint: null,
      strokeOpen: false,
      baseValues: grid.values.slice(),
      working: new Float32Array(grid.values.length),
      layers: [],
      symmetryCenter: bboxCenter(remeshed),
    });
    // One undo step for the remesh. Each stroke then adds its own step.
    set((cur) => ({
      ...staleSlice(cur),
      ...hist(cur),
      objects: sculptedObjects(cur.objects, target.id, remeshed),
      selectedId: target.id,
      selectedIds: [target.id],
      tool,
      mode: 'model',
      directSelection: null,
      sculptLayers: [],
      sculptMasked: 0,
      notice: { kind: 'info', text: `Sculpt is on with a ${st.sculptVoxel} mm voxel size.` },
    }));
  } catch (err) {
    setSculptSession(null);
    set({
      tool: null,
      notice: { kind: 'error', text: err instanceof Error ? err.message : 'Voxel remesh failed on this model.' },
    });
  }
}

export function createSculptActions(
  c: StoreApi,
): Pick<
  AppState,
  | 'setSculptBrush'
  | 'setSculptRadius'
  | 'setSculptStrength'
  | 'setSculptVoxel'
  | 'setSculptSymmetry'
  | 'setSculptDynamic'
  | 'clearSculptMask'
  | 'invertSculptMask'
  | 'remeshSculpt'
  | 'sculptPointer'
> {
  const { set, get, snapshotOf } = c;

  return {
    setSculptBrush: (brush) => {
      if (
        ['grab', 'inflate', 'draw', 'clay', 'flatten', 'smooth', 'pinch', 'crease', 'scrape', 'twist', 'texture', 'mask'].includes(brush)
      ) {
        set({ sculptBrush: brush });
      }
    },

    setSculptRadius: (v) => {
      if (Number.isFinite(v)) {
        set({ sculptRadius: Math.min(SCULPT_RADIUS_MAX, Math.max(SCULPT_RADIUS_MIN, Math.round(v * 10) / 10)) });
      }
    },

    setSculptStrength: (v) => {
      if (Number.isFinite(v)) {
        set({ sculptStrength: Math.min(SCULPT_STRENGTH_MAX, Math.max(SCULPT_STRENGTH_MIN, Math.round(v * 100) / 100)) });
      }
    },

    setSculptVoxel: (v) => {
      if (Number.isFinite(v)) {
        set({ sculptVoxel: Math.min(SCULPT_VOXEL_MAX, Math.max(SCULPT_VOXEL_MIN, Math.round(v * 10) / 10)) });
      }
    },

    setSculptSymmetry: (axis) => {
      if (axis === 'off' || axis === 'x' || axis === 'y' || axis === 'z') set({ sculptSymmetry: axis });
    },

    setSculptDynamic: (on) => set({ sculptDynamic: !!on }),

    clearSculptMask: () => {
      const session = currentSculptSession();
      if (!session) return;
      clearGridMask(session.grid);
      set({ sculptMasked: 0, notice: { kind: 'info', text: 'Cleared the sculpt mask.' } });
    },

    invertSculptMask: () => {
      const session = currentSculptSession();
      if (!session) return;
      invertGridMask(session.grid);
      set({ sculptMasked: sculptMaskedCount(session.grid), notice: { kind: 'info', text: 'Inverted the sculpt mask.' } });
    },

    remeshSculpt: () => {
      const st = get();
      const session = currentSculptSession();
      if (st.tool?.kind !== 'sculpt' || !session) return;
      const obj = st.objects.find((o) => o.id === session.objectId);
      if (!obj) return;
      try {
        const grid = sculptGridFromManifold(worldManifold(obj), st.sculptVoxel);
        const world = sculptManifoldFromGrid(grid);
        if (world.isEmpty()) throw new Error('Voxel remesh failed on this model.');
        resetSculptBase(session, grid, bboxCenter(world), true);
        set((cur) => ({
          ...staleSlice(cur),
          objects: sculptedObjects(cur.objects, obj.id, world),
          sculptLayers: [],
          sculptMasked: sculptMaskedCount(grid),
          notice: { kind: 'info', text: `Voxel remesh done with a ${st.sculptVoxel} mm voxel size.` },
        }));
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : 'Voxel remesh failed on this model.' } });
      }
    },

    sculptPointer: (p: SculptPointer) => {
      const st = get();
      const session = currentSculptSession();
      if (st.tool?.kind !== 'sculpt' || !session || !st.objects.some((o) => o.id === session.objectId)) return;
      if (p.phase === 'end' || !p.point || !p.normal) {
        if (p.phase === 'end') {
          const didStroke = session.strokeOpen;
          session.lastPoint = null;
          session.strokeOpen = false;
          // Dynamic topology: refine the voxel grid at the end of a stroke when the brush is smaller than the grid.
          if (didStroke && st.sculptDynamic) {
            const target = Math.round(Math.max(SCULPT_VOXEL_MIN, Math.min(st.sculptVoxel, st.sculptRadius / 3)) * 10) / 10;
            if (target < st.sculptVoxel - 0.05) {
              const obj = st.objects.find((o) => o.id === session.objectId);
              if (obj) {
                try {
                  const grid = sculptGridFromManifold(worldManifold(obj), target);
                  const world = sculptManifoldFromGrid(grid);
                  if (!world.isEmpty()) {
                    resetSculptBase(session, grid, bboxCenter(world), true);
                    forgetSculptGrids();
                    set((cur) => ({
                      ...staleSlice(cur),
                      objects: sculptedObjects(cur.objects, obj.id, world),
                      sculptLayers: [],
                      sculptMasked: sculptMaskedCount(grid),
                      notice: { kind: 'info', text: `Dynamic topology refined the sculpt to ${target} mm voxels.` },
                    }));
                  }
                } catch {
                  // The finer grid would be too large; keep the current voxel size.
                }
              }
            }
          }
        }
        return;
      }
      const brush: SculptBrush = st.sculptBrush;
      const point = p.point;
      const normal = p.normal;
      let dab: BrushDab;
      if (brush === 'grab') {
        if (!p.delta) return;
        dab = { brush, center: point, normal, radius: st.sculptRadius, strength: st.sculptStrength, delta: p.delta };
      } else {
        // Space out dabs along a drag so the stroke stays even.
        const last = session.lastPoint;
        if (p.phase === 'move' && last) {
          const gap = Math.hypot(point[0] - last[0], point[1] - last[1], point[2] - last[2]);
          if (gap < Math.max(0.4, st.sculptRadius * 0.25)) return;
        }
        dab = { brush, center: point, normal, radius: st.sculptRadius, strength: st.sculptStrength };
      }
      const symmetry = st.sculptSymmetry;
      const axis = symmetry === 'x' ? 0 : symmetry === 'y' ? 1 : symmetry === 'z' ? 2 : -1;
      const dabs: BrushDab[] = [dab];
      const sc = session.symmetryCenter;
      const farFromPlane =
        axis === 0
          ? Math.abs(dab.center[0] - sc[0]) > 1e-4
          : axis === 1
            ? Math.abs(dab.center[1] - sc[1]) > 1e-4
            : axis === 2
              ? Math.abs(dab.center[2] - sc[2]) > 1e-4
              : false;
      if (axis >= 0 && farFromPlane) dabs.push(mirrorDab(dab, axis as 0 | 1 | 2, sc));
      if (p.phase === 'move' && brush !== 'grab') session.lastPoint = point;
      else if (p.phase === 'start') session.lastPoint = point;

      if (brush === 'mask') {
        let changed = false;
        for (const d of dabs) if (applyBrushDab(session.grid, d)) changed = true;
        if (changed) set({ sculptMasked: sculptMaskedCount(session.grid) });
        return;
      }

      // Remember the grid before the first changed dab of a stroke, so one Undo removes that stroke only.
      const beforeGrid = session.strokeOpen ? null : session.grid.values.slice();
      const preDab = session.strokeOpen ? session.grid.values.slice() : null;
      let changed = false;
      for (const d of dabs) if (applyBrushDab(session.grid, d)) changed = true;
      if (!changed) return;
      syncSculptWorking(session);
      const world = sculptManifoldFromGrid(session.grid);
      if (world.isEmpty()) {
        if (preDab) session.grid.values.set(preDab);
        else if (beforeGrid) session.grid.values.set(beforeGrid);
        syncSculptWorking(session);
        return;
      }
      if (beforeGrid) {
        const before = snapshotOf(st);
        const past = [...st.past, before];
        if (past.length > 60) past.shift();
        rememberSculptGrid(before, beforeGrid);
        session.strokeOpen = true;
        set((cur) => ({
          ...staleSlice(cur),
          past,
          future: [],
          dirty: true,
          objects: sculptedObjects(cur.objects, session.objectId, world),
        }));
        return;
      }
      set((cur) => ({
        ...staleSlice(cur),
        objects: sculptedObjects(cur.objects, session.objectId, world),
      }));
    },
  };
}

export function createSculptLayerActions(
  c: StoreApi,
): Pick<AppState, 'captureSculptLayer' | 'setSculptLayerVisible' | 'setSculptLayerOpacity' | 'removeSculptLayer'> {
  const { set } = c;

  return {
    captureSculptLayer: () => {
      const session = currentSculptSession();
      if (!session) return;
      let nonzero = false;
      for (let i = 0; i < session.working.length; i++) {
        if (Math.abs(session.working[i]) > 1e-5) {
          nonzero = true;
          break;
        }
      }
      if (!nonzero) {
        set({ notice: { kind: 'error', text: 'Sculpt something before you save a detail layer.' } });
        return;
      }
      session.layers.push({
        id: `layer_${++layerCounter}_${Date.now().toString(36)}`,
        name: `Detail ${session.layers.length + 1}`,
        visible: true,
        opacity: 1,
        delta: session.working.slice(),
      });
      session.working.fill(0);
      set({
        sculptLayers: activeSculptLayers(),
        notice: { kind: 'info', text: `Saved detail layer ${session.layers.length}.` },
      });
    },

    setSculptLayerVisible: (id, visible) => {
      const session = currentSculptSession();
      if (!session) return;
      const layer = session.layers.find((l) => l.id === id);
      if (!layer) return;
      const old = layer.visible;
      layer.visible = visible;
      composeSculptGrid(session);
      try {
        const world = sculptManifoldFromGrid(session.grid);
        if (world.isEmpty()) throw new Error('Empty');
        set((cur) => ({
          ...staleSlice(cur),
          dirty: true,
          objects: sculptedObjects(cur.objects, session.objectId, world),
          sculptLayers: activeSculptLayers(),
          notice: { kind: 'info', text: `${layer.name} ${visible ? 'shown' : 'hidden'}.` },
        }));
      } catch {
        layer.visible = old;
        composeSculptGrid(session);
        set({ notice: { kind: 'error', text: 'That layer change made an empty model. It was not applied.' } });
      }
    },

    setSculptLayerOpacity: (id, opacity) => {
      const session = currentSculptSession();
      if (!session) return;
      const layer = session.layers.find((l) => l.id === id);
      if (!layer || !Number.isFinite(opacity)) return;
      const old = layer.opacity;
      layer.opacity = Math.max(0, Math.min(1, Math.round(opacity * 100) / 100));
      composeSculptGrid(session);
      try {
        const world = sculptManifoldFromGrid(session.grid);
        if (world.isEmpty()) throw new Error('Empty');
        set((cur) => ({
          ...staleSlice(cur),
          dirty: true,
          objects: sculptedObjects(cur.objects, session.objectId, world),
          sculptLayers: activeSculptLayers(),
        }));
      } catch {
        layer.opacity = old;
        composeSculptGrid(session);
        set({ notice: { kind: 'error', text: 'That opacity made an empty model. It was not applied.' } });
      }
    },

    removeSculptLayer: (id) => {
      const session = currentSculptSession();
      if (!session) return;
      const idx = session.layers.findIndex((l) => l.id === id);
      if (idx < 0) return;
      const [removed] = session.layers.splice(idx, 1);
      composeSculptGrid(session);
      try {
        const world = sculptManifoldFromGrid(session.grid);
        if (world.isEmpty()) throw new Error('Empty');
        set((cur) => ({
          ...staleSlice(cur),
          dirty: true,
          objects: sculptedObjects(cur.objects, session.objectId, world),
          sculptLayers: activeSculptLayers(),
          notice: { kind: 'info', text: `Removed ${removed.name}.` },
        }));
      } catch {
        session.layers.splice(idx, 0, removed);
        composeSculptGrid(session);
        set({ notice: { kind: 'error', text: 'That layer cannot be removed now. It would leave an empty model.' } });
      }
    },
  };
}
