// Store actions for model transforms, paint, copy, arrange and simple shape edits.
import {
  type Vec3,
} from '../core/types';
import { changePaint, normalizeHex } from '../core/paint';
import {
  worldManifold,
} from './scene';
import {
  uid,
  type AppState,
  type SceneObject,
} from './store-types';
import {
  staleSlice,
  stripFeatureFields,
  moveFeatureOrigin,
} from './store-helpers';
import type { StoreApi } from './store-core';

export function createModelActions(c: StoreApi): Pick<AppState, 'updateTransform' | 'updateTransforms' | 'setPaintColor' | 'paintTriangles' | 'clearPaint' | 'toggleVisible' | 'removeMany' | 'remove' | 'duplicateMany' | 'duplicate' | 'dropToBed' | 'centerOnPlate' | 'autoArrange' | 'smooth' | 'simplify' | 'mirror'> {
  const { set, get, hist, editObjects, replaceWorld } = c;
  const selectedObject = (): SceneObject | undefined => {
    const st = get();
    return st.objects.find((o) => o.id === st.selectedId);
  };
  return {
    updateTransform: (id, patch) =>
      set((st) =>
        editObjects(
          st,
          (o) => {
            if (o.id !== id) return o;
            // A turn or a scale makes the stored picks invalid; a move shifts the base origin.
            if (patch.rotation || patch.scale) return { ...stripFeatureFields(o), ...patch };
            if (patch.position) {
              const moved = moveFeatureOrigin(
                o,
                patch.position[0] - o.position[0],
                patch.position[1] - o.position[1],
                patch.position[2] - o.position[2],
              );
              return { ...moved, ...patch };
            }
            return { ...o, ...patch };
          },
          `xf:${id}`,
        ),
      ),

    updateTransforms: (updates) => {
      if (updates.length === 0) return;
      const map = new Map(updates.map((u) => [u.id, u]));
      set((st) =>
        editObjects(
          st,
          (o) => {
            const u = map.get(o.id);
            if (!u) return o;
            if (u.rotation || u.scale) {
              return {
                ...stripFeatureFields(o),
                ...(u.position ? { position: u.position } : {}),
                ...(u.rotation ? { rotation: u.rotation } : {}),
                ...(u.scale ? { scale: u.scale } : {}),
              };
            }
            const moved = u.position
              ? moveFeatureOrigin(o, u.position[0] - o.position[0], u.position[1] - o.position[1], u.position[2] - o.position[2])
              : o;
            return { ...moved, ...(u.position ? { position: u.position } : {}) };
          },
          `xf:${updates.map((u) => u.id).join(',')}`,
        ),
      );
    },

    setPaintColor: (color) =>
      set((st) => ({ paintColor: normalizeHex(color) ?? st.paintColor })),

    paintTriangles: (id, tris, color, erase = false, stroke) =>
      set((st) => {
        const obj = st.objects.find((o) => o.id === id);
        if (!obj || obj.blocker || tris.length < 9 || tris.length % 9 !== 0) return {};
        for (let i = 0; i < tris.length; i++) if (!Number.isFinite(tris[i])) return {};
        const hex = normalizeHex(color);
        // Painting with the base color removes the paint from these triangles.
        const target = erase || !hex || hex === obj.color.toLowerCase() ? null : hex;
        const paint = changePaint(obj.paint, tris, target);
        if (paint === null) return {};
        return editObjects(
          st,
          (o) => {
            if (o.id !== id) return o;
            if (paint) return { ...o, paint };
            const { paint: _paint, ...rest } = o;
            return rest;
          },
          stroke === undefined ? '' : `paint:${id}:${stroke}`,
          {},
          stroke !== undefined,
        );
      }),

    clearPaint: (id) =>
      set((st) => {
        const obj = st.objects.find((o) => o.id === id);
        if (!obj || !obj.paint?.length) return {};
        return editObjects(st, (o) => {
          if (o.id !== id) return o;
          const { paint: _paint, ...rest } = o;
          return rest;
        });
      }),

    toggleVisible: (id) =>
      set((st) => editObjects(st, (o) => (o.id === id ? { ...o, visible: !o.visible } : o), `vis:${id}`)),

    removeMany: (ids) => {
      if (ids.length === 0) return;
      const removeSet = new Set(ids);
      set((st) => {
        const objects = st.objects.filter((o) => !removeSet.has(o.id));
        const selectedIds = st.selectedIds.filter((x) => !removeSet.has(x));
        const selectedId = selectedIds.length ? selectedIds[selectedIds.length - 1] : null;
        const removedSelected = st.selectedIds.some((x) => removeSet.has(x));
        if (objects.length === st.objects.length) return {};
        return {
          ...hist(st),
          ...staleSlice(st),
          objects,
          selectedIds,
          selectedId,
          tool: removedSelected ? null : st.tool,
          directSelection: st.directSelection && removeSet.has(st.directSelection.objectId) ? null : st.directSelection,
        };
      });
    },

    remove: (id) => get().removeMany([id]),

    duplicateMany: (ids) => {
      const st = get();
      const idSet = new Set(ids);
      const srcs = st.objects.filter((o) => idSet.has(o.id));
      if (srcs.length === 0) return;
      const copies: SceneObject[] = srcs.map((src) => ({
        ...moveFeatureOrigin(src, 15, 15, 0),
        id: uid(),
        name: `${src.name} copy`,
        manifold: src.manifold,
        position: [src.position[0] + 15, src.position[1] + 15, src.position[2]],
      }));
      const last = copies[copies.length - 1];
      set({
        ...hist(st),
        ...staleSlice(st),
        objects: [...st.objects, ...copies],
        selectedIds: copies.map((c) => c.id),
        selectedId: last.id,
        directSelection: null,
      });
    },

    duplicate: (id) => get().duplicateMany([id]),

    dropToBed: (id) => {
      const obj = selectedObject();
      if (!obj || obj.id !== id) return;
      const world = worldManifold(obj);
      const minZ = world.boundingBox().min[2];
      get().updateTransform(id, { position: [obj.position[0], obj.position[1], obj.position[2] - minZ] });
    },

    centerOnPlate: (id) => {
      const st = get();
      const obj = st.objects.find((o) => o.id === id);
      if (!obj) return;
      const world = worldManifold(obj);
      const bb = world.boundingBox();
      const cx = (bb.min[0] + bb.max[0]) / 2;
      const cy = (bb.min[1] + bb.max[1]) / 2;
      get().updateTransform(id, {
        position: [obj.position[0] + st.settings.bedX / 2 - cx, obj.position[1] + st.settings.bedY / 2 - cy, obj.position[2]],
      });
    },

    autoArrange: () => {
      const st = get();
      if (st.objects.length === 0) return;
      const margin = 8;
      const gap = 8;
      const bedX = st.settings.bedX;
      const bedY = st.settings.bedY;
      let cursorX = margin;
      let cursorY = margin;
      let rowDepth = 0;
      let overflow = false;
      const next = st.objects.map((o) => {
        const world = worldManifold(o);
        const bb = world.boundingBox();
        const w = bb.max[0] - bb.min[0];
        const d = bb.max[1] - bb.min[1];
        if (cursorX + w > bedX - margin + 1e-6 && cursorX > margin) {
          cursorX = margin;
          cursorY += rowDepth + gap;
          rowDepth = 0;
        }
        if (cursorX + w > bedX - margin + 1e-6 || cursorY + d > bedY - margin + 1e-6) {
          overflow = true;
        }
        const dx = cursorX - bb.min[0];
        const dy = cursorY - bb.min[1];
        const dz = -bb.min[2];
        cursorX += w + gap;
        rowDepth = Math.max(rowDepth, d);
        return {
          ...moveFeatureOrigin(o, dx, dy, dz),
          position: [o.position[0] + dx, o.position[1] + dy, o.position[2] + dz] as Vec3,
        };
      });
      set({
        ...hist(st),
        ...staleSlice(st),
        objects: next,
        notice: overflow ? { kind: 'error', text: 'Not all objects fit on the plate. Move them by hand or remove some.' } : null,
      });
    },

    smooth: (id) => {
      const obj = selectedObject();
      if (!obj || obj.id !== id) return;
      const world = worldManifold(obj);
      const res = world.smoothOut(60, 0.5).smoothOut(60, 0.5);
      if (res.isEmpty()) {
        set({ notice: { kind: 'error', text: 'Smooth failed on this mesh.' } });
        return;
      }
      replaceWorld(id, res);
    },

    simplify: (id) => {
      const obj = selectedObject();
      if (!obj || obj.id !== id) return;
      const world = worldManifold(obj);
      const res = world.simplify(0.08);
      if (res.isEmpty()) {
        set({ notice: { kind: 'error', text: 'Simplify failed on this mesh.' } });
        return;
      }
      replaceWorld(id, res);
    },

    mirror: (id, axis) => {
      const obj = selectedObject();
      if (!obj || obj.id !== id) return;
      const world = worldManifold(obj);
      const n: Vec3 = axis === 0 ? [-1, 0, 0] : axis === 1 ? [0, -1, 0] : [0, 0, -1];
      // Mirror around the object's own centre.
      const c = world.boundingBox();
      const cx = (c.min[0] + c.max[0]) / 2;
      const cy = (c.min[1] + c.max[1]) / 2;
      const cz = (c.min[2] + c.max[2]) / 2;
      const mirrored = world
        .translate([-cx, -cy, -cz])
        .mirror(n)
        .translate([cx, cy, cz]);
      replaceWorld(id, mirrored);
    }
  };
}
