// Store actions for the place, role and visibility of models.
import { Euler, Quaternion, Vector3 } from 'three';
import type { Vec3 } from '../core/types';
import { chooseOrientation } from '../core/preflight';
import { cleanRotation, reflectFeature, replayFeatures, uniformScale } from './store-helpers';
import { worldManifold, worldTrianglePositions } from './scene';
import type { AppState, SceneObject } from './store-types';
import { staleSlice, moveFeatureOrigin } from './store-helpers';
import type { StoreApi } from './store-core';

export function createModelActions(
  c: StoreApi,
): Pick<
  AppState,
  | 'updateTransform'
  | 'updateTransforms'
  | 'setObjectRole'
  | 'toggleVisible'
  | 'dropToBed'
  | 'centerOnPlate'
  | 'autoArrange'
  | 'autoOrient'
  | 'mirror'
> {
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
            // Feature picks are stored in the object's local frame, so turn, scale and move all keep them.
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
            return {
              ...o,
              ...(u.position ? { position: u.position } : {}),
              ...(u.rotation ? { rotation: u.rotation } : {}),
              ...(u.scale ? { scale: u.scale } : {}),
            };
          },
          `xf:${updates.map((u) => u.id).join(',')}`,
        ),
      );
    },

    setObjectRole: (id, role) =>
      set((st) => {
        const obj = st.objects.find((o) => o.id === id);
        if (!obj || obj.blocker) return {};
        const current: 'model' | 'negative' | 'modifier' = obj.negative ? 'negative' : obj.modifier ? 'modifier' : 'model';
        if (current === role) return {};
        // A negative or modifier part belongs to one printed model: the one it overlaps,
        // or the nearest printed model. A plain model has no host.
        let hostId = role === 'model' ? undefined : obj.hostId;
        if (role !== 'model') {
          const kept = hostId && st.objects.some((o) => o.id === hostId && !o.blocker && !o.negative && !o.modifier);
          if (!kept) {
            const bb = worldManifold(obj).boundingBox();
            let best: string | undefined;
            let bestD = Infinity;
            for (const o of st.objects) {
              if (o.id === id || o.blocker || o.negative || o.modifier) continue;
              const pb = worldManifold(o).boundingBox();
              const hit =
                bb.min[0] < pb.max[0] + 1e-6 &&
                bb.max[0] > pb.min[0] - 1e-6 &&
                bb.min[1] < pb.max[1] + 1e-6 &&
                bb.max[1] > pb.min[1] - 1e-6 &&
                bb.min[2] < pb.max[2] + 1e-6 &&
                bb.max[2] > pb.min[2] - 1e-6;
              const d = hit
                ? -1
                : Math.hypot((bb.min[0] + bb.max[0] - pb.min[0] - pb.max[0]) / 2, (bb.min[1] + bb.max[1] - pb.min[1] - pb.max[1]) / 2);
              if (d < bestD) {
                bestD = d;
                best = o.id;
              }
            }
            hostId = best;
          }
        }
        return {
          ...hist(st),
          ...staleSlice(st),
          objects: st.objects.map((o) => {
            if (o.id !== id) return o;
            const { negative: _negative, modifier: _modifier, hostId: _hostId, ...rest } = o;
            const next: SceneObject = { ...rest };
            if (role === 'negative') next.negative = true;
            else if (role === 'modifier') next.modifier = true;
            if (role !== 'model' && hostId) next.hostId = hostId;
            return next;
          }),
        };
      }),

    toggleVisible: (id) => set((st) => editObjects(st, (o) => (o.id === id ? { ...o, visible: !o.visible } : o), `vis:${id}`)),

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
      const hostDelta = new Map<string, Vec3>();
      const laid = st.objects.map((o) => {
        // Negative and modifier parts stay with their host; they do not take a layout slot.
        if (o.negative || o.modifier) return o;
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
        hostDelta.set(o.id, [dx, dy, dz]);
        return {
          ...moveFeatureOrigin(o, dx, dy, dz),
          position: [o.position[0] + dx, o.position[1] + dy, o.position[2] + dz] as Vec3,
        };
      });
      const next = laid.map((o) => {
        if (!o.negative && !o.modifier) return o;
        const d = o.hostId ? hostDelta.get(o.hostId) : undefined;
        if (!d) return o;
        return { ...o, position: [o.position[0] + d[0], o.position[1] + d[1], o.position[2] + d[2]] as Vec3 };
      });
      set({
        ...hist(st),
        ...staleSlice(st),
        objects: next,
        notice: overflow ? { kind: 'error', text: 'Not all objects fit on the plate. Move them by hand or remove some.' } : null,
      });
    },

    autoOrient: (id) => {
      const st = get();
      const obj = st.objects.find((o) => o.id === id);
      if (!obj || obj.blocker) return;
      const choice = chooseOrientation(worldTrianglePositions(obj), st.settings.supportOverhangAngle, st.settings.bedZ);
      if (!choice) {
        set({ notice: { kind: 'error', text: 'Could not find a face to rest the model on.' } });
        return;
      }
      // layFlat turns the chosen world face down and drops the model to the bed.
      get().layFlat(id, choice.normal);
      set({
        notice: {
          kind: 'info',
          text: `${obj.name}: turned to the steady face that needs the least support (${Math.round(choice.overhangArea)} mm² of overhang).`,
        },
      });
    },

    mirror: (id, axis) => {
      const obj = selectedObject();
      if (!obj || obj.id !== id) return;
      // When the feature list is active, mirror the base and every pick in local space so the list stays editable.
      // This is exact for no rotation (any scale) or one even scale (any turn); a turned, squashed model falls back below.
      if (obj.base && obj.features?.length && (cleanRotation(obj) || uniformScale(obj))) {
        try {
          const axisVec: Vec3 = axis === 0 ? [1, 0, 0] : axis === 1 ? [0, 1, 0] : [0, 0, 1];
          let nLocal: Vec3 = axisVec;
          if (!cleanRotation(obj)) {
            const q = new Quaternion()
              .setFromEuler(
                new Euler(obj.rotation[0] * (Math.PI / 180), obj.rotation[1] * (Math.PI / 180), obj.rotation[2] * (Math.PI / 180), 'XYZ'),
              )
              .invert();
            const v = new Vector3(axisVec[0], axisVec[1], axisVec[2]).applyQuaternion(q);
            nLocal = [v.x, v.y, v.z];
          }
          const bb = obj.manifold.boundingBox();
          const localC: Vec3 = [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, (bb.min[2] + bb.max[2]) / 2];
          const base = obj.base.translate([-localC[0], -localC[1], -localC[2]]).mirror(nLocal).translate(localC);
          const features = obj.features.map((f) => reflectFeature(f, localC, nLocal));
          const solid = replayFeatures(base, features);
          if (!solid.isEmpty()) {
            set((st) => ({
              ...staleSlice(st),
              ...hist(st),
              directSelection: null,
              objects: st.objects.map((o) => {
                if (o.id !== id) return o;
                const { paint: _paint, supportPaint: _supportPaint, ...rest } = o;
                return { ...rest, manifold: solid, base, features, featureOrigin: [...o.position] as Vec3 };
              }),
              notice: { kind: 'info', text: 'Mirrored the model and kept its edit history.' },
            }));
            return;
          }
        } catch {
          // Fall back to a direct world mirror below.
        }
      }
      const world = worldManifold(obj);
      const n: Vec3 = axis === 0 ? [-1, 0, 0] : axis === 1 ? [0, -1, 0] : [0, 0, -1];
      // Mirror around the object's own centre.
      const c = world.boundingBox();
      const cx = (c.min[0] + c.max[0]) / 2;
      const cy = (c.min[1] + c.max[1]) / 2;
      const cz = (c.min[2] + c.max[2]) / 2;
      const mirrored = world.translate([-cx, -cy, -cz]).mirror(n).translate([cx, cy, cz]);
      replaceWorld(id, mirrored);
    },
  };
}
