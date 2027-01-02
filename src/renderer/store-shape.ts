// Store actions that change the surface of a mesh and check models before slicing.
import { Vector3 } from 'three';
import type { Vec3 } from '../core/types';
import { changeSupportPaint } from '../core/paint';
import { checkModels } from './mesh-client';
import { mat4For, worldManifold, worldTrianglePositions } from './scene';
import type { AppState, SceneObject } from './store-types';
import type { StoreApi } from './store-core';

export function createShapeActions(
  c: StoreApi,
): Pick<AppState, 'smooth' | 'simplify' | 'runPreflight' | 'setPreflightMap' | 'setCheckLayer' | 'makeOverhangsPrintable'> {
  const { set, get, editObjects, replaceWorld } = c;
  const selectedObject = (): SceneObject | undefined => {
    const st = get();
    return st.objects.find((o) => o.id === st.selectedId);
  };
  return {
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

    runPreflight: async () => {
      const st = get();
      const models = st.objects
        .filter((o) => o.visible && !o.blocker && !o.negative && !o.modifier)
        .map((o) => ({ id: o.id, name: o.name, positions: worldTrianglePositions(o) }));
      const { lineWidth, layerHeight, supportOverhangAngle, support, gapFill, adhesion, brimWidth } = st.settings;
      const settings = { lineWidth, layerHeight, supportOverhangAngle, support, gapFill, adhesion, brimWidth };
      const { preflight, map } = await checkModels(models, settings, st.preflightMap);
      // Something changed during the check, so this result is old. The panel checks again after a change.
      const now = get();
      if (now.objects !== st.objects || now.settings !== st.settings || now.preflightMap !== st.preflightMap) return;
      set({
        preflight,
        preflightMarkers: preflight.issues.flatMap((issue) =>
          issue.points.map((point) => ({ kind: issue.kind, point: [point[0], point[1], point[2]] as Vec3 })),
        ),
        preflightMapData: map,
      });
    },

    setPreflightMap: (kind) => {
      set({ preflightMap: kind, preflightMapData: null });
      if (kind !== 'none') void get().runPreflight();
    },

    setCheckLayer: (layer) => set({ checkLayer: layer }),

    makeOverhangsPrintable: (id) =>
      set((st) => {
        const obj = st.objects.find((o) => o.id === id);
        if (!obj || obj.blocker || obj.negative || obj.modifier) return {};
        const angle = (Math.max(0, Math.min(85, st.settings.supportOverhangAngle)) * Math.PI) / 180;
        const limit = -Math.sin(angle);
        const tris = worldTrianglePositions(obj);
        const inv = mat4For(obj).clone().invert();
        const v = new Vector3();
        const selected: number[] = [];
        const toLocal = (x: number, y: number, z: number): [number, number, number] => {
          v.set(x, y, z).applyMatrix4(inv);
          return [v.x, v.y, v.z];
        };
        let faces = 0;
        for (let i = 0; i + 8 < tris.length; i += 9) {
          const ax = tris[i],
            ay = tris[i + 1],
            az = tris[i + 2];
          const bx = tris[i + 3],
            by = tris[i + 4],
            bz = tris[i + 5];
          const cx = tris[i + 6],
            cy = tris[i + 7],
            cz = tris[i + 8];
          const ux = bx - ax,
            uy = by - ay,
            uz = bz - az;
          const vx = cx - ax,
            vy = cy - ay,
            vz = cz - az;
          const nx = uy * vz - uz * vy;
          const ny = uz * vx - ux * vz;
          const nz = ux * vy - uy * vx;
          const len = Math.hypot(nx, ny, nz);
          if (len < 1e-9) continue;
          const height = (az + bz + cz) / 3;
          if (nz / len >= limit || height <= 0.05) continue;
          for (const [x, y, z] of [
            [ax, ay, az],
            [bx, by, bz],
            [cx, cy, cz],
          ]) {
            const p = toLocal(x, y, z);
            selected.push(p[0], p[1], p[2]);
          }
          faces++;
        }
        if (faces === 0) {
          return {
            notice: {
              kind: 'info',
              text: `${obj.name}: no downward overhang faces flatter than ${st.settings.supportOverhangAngle}° were found.`,
            },
          };
        }
        const painted = changeSupportPaint(obj.supportPaint, selected, 'enforce');
        if (painted === null) return {};
        return {
          ...editObjects(
            st,
            (o) => {
              if (o.id !== id) return o;
              return painted ? { ...o, supportPaint: painted } : o;
            },
            '',
            { settings: { ...st.settings, support: true } },
          ),
          notice: {
            kind: 'info',
            text: `${obj.name}: ${faces} overhang faces marked to enforce support and support turned on. Slice to see the support under them.`,
          },
        };
      }),
  };
}
