// Store actions for tools: starting and ending one, paint settings, lay flat, measure and sketch.
import { Euler, Quaternion, Vector3 } from 'three';
import { getKernel } from '../core/kernel';
import type { Vec3 } from '../core/types';
import { objectFromWorld, worldManifold } from './scene';
import { PALETTE, DEG, uid, type AppState, type SceneObject } from './store-types';
import { stripFeatureFields } from './store-helpers';
import type { StoreApi } from './store-core';
import { clearSculptSession } from './sculpt-session';
import { startSculpt } from './store-sculpt';

export function createToolsActions(
  c: StoreApi,
): Pick<
  AppState,
  | 'startTool'
  | 'cancelTool'
  | 'setPending'
  | 'layFlat'
  | 'setBoxUv'
  | 'setPaintErase'
  | 'setPaintSupport'
  | 'setPaintFeature'
  | 'setPaintRadius'
  | 'setSketchHeight'
  | 'addMeasurePoint'
  | 'clearMeasure'
  | 'addSketchPoint'
  | 'undoSketchPoint'
  | 'extrudeSketch'
> {
  const { set, get, hist, addObjects, editObjects } = c;

  return {
    startTool: (tool) => {
      const st = get();
      // Any new tool ends a running sculpt session. The sculpted shape stays; one Undo reverts it.
      if (st.tool?.kind === 'sculpt' && tool?.kind !== 'sculpt') clearSculptSession();
      if (tool === null) {
        set({ tool: null, directSelection: null });
        return;
      }
      if (tool.kind === 'paint') {
        if (!st.objects.some((o) => !o.blocker && o.visible)) {
          set({ notice: { kind: 'error', text: 'Add or show a model first, then paint it.' } });
          return;
        }
        const support = tool.support ?? null;
        set({
          tool: support ? { kind: 'paint', erase: tool.erase, support } : { kind: 'paint', erase: tool.erase },
          mode: 'model',
          notice: null,
          directSelection: null,
          paintErase: tool.erase,
          paintSupport: support,
        });
        return;
      }
      if (tool.kind === 'direct') {
        if (!st.objects.some((o) => !o.blocker && o.visible)) {
          set({ notice: { kind: 'error', text: 'Add or show a model first, then pick a face or edge.' } });
          return;
        }
        set({ tool, mode: 'model', notice: null, directSelection: null });
        return;
      }
      if (tool.kind === 'select') {
        set({ tool, mode: 'model', notice: null, directSelection: null, selectMode: tool.mode });
        return;
      }
      if (tool.kind === 'sculpt') {
        startSculpt(c, tool);
        return;
      }
      if (tool.kind === 'layflat' || tool.kind === 'measure' || tool.kind === 'sketch') {
        if (tool.kind === 'layflat' && !st.objects.some((o) => !o.blocker && o.visible)) {
          set({ notice: { kind: 'error', text: 'Add or show a model first, then lay it flat.' } });
          return;
        }
        set({
          tool,
          mode: 'model',
          notice: null,
          directSelection: null,
          measurePoints: tool.kind === 'measure' ? [] : st.measurePoints,
          sketchPoints: tool.kind === 'sketch' ? [] : st.sketchPoints,
        });
        return;
      }
      if (st.selectedIds.length > 1) {
        set({ notice: { kind: 'error', text: 'Select one object first, then choose the tool.' } });
        return;
      }
      const obj = st.objects.find((o) => o.id === st.selectedId);
      if (!obj) {
        set({ notice: { kind: 'error', text: 'Select an object first, then choose the tool.' } });
        return;
      }
      if (tool.kind === 'boolean' && tool.operandId) {
        const operand = st.objects.find((o) => o.id === tool.operandId);
        if (!operand || operand.blocker || !operand.visible) {
          set({ notice: { kind: 'error', text: 'Pick a visible model as the second object.' } });
          return;
        }
        if (operand.id === obj.id) {
          set({ notice: { kind: 'error', text: 'Pick a different model as the second object.' } });
          return;
        }
      }
      // A cut plane starts through the centre of the selected object, horizontal by default.
      const startsFlat = tool.kind === 'boolean' || tool.kind === 'blocker';
      const rotation: Vec3 = startsFlat ? [0, 0, 0] : [90, 0, 0];
      set({
        tool,
        mode: 'model',
        directSelection: null,
        pending: { position: [...obj.position] as Vec3, rotation, scale: [1, 1, 1] },
        gizmoMode: 'translate',
      });
    },

    cancelTool: () => {
      clearSculptSession();
      set(() => ({ tool: null, sketchPoints: [], measurePoints: [], directSelection: null }));
    },

    setPending: (p) => set((st) => ({ pending: { ...st.pending, ...p } })),

    layFlat: (id, normal) => {
      const st = get();
      const obj = st.objects.find((o) => o.id === id);
      if (!obj || obj.blocker) return;
      const len = Math.hypot(normal[0], normal[1], normal[2]);
      if (!Number.isFinite(len) || len < 1e-6) {
        set({ notice: { kind: 'error', text: 'Could not read that face. Try another face.' } });
        return;
      }
      const from = new Vector3(normal[0] / len, normal[1] / len, normal[2] / len);
      const align = new Quaternion().setFromUnitVectors(from, new Vector3(0, 0, -1));
      const oldQ = new Quaternion().setFromEuler(new Euler(obj.rotation[0] * DEG, obj.rotation[1] * DEG, obj.rotation[2] * DEG, 'XYZ'));
      const nextQ = align.multiply(oldQ);
      const e = new Euler().setFromQuaternion(nextQ, 'XYZ');
      const rotation: Vec3 = [e.x / DEG, e.y / DEG, e.z / DEG];
      const before = worldManifold(obj).boundingBox();
      const after = worldManifold({ ...obj, rotation }).boundingBox();
      const dx = (before.min[0] + before.max[0]) / 2 - (after.min[0] + after.max[0]) / 2;
      const dy = (before.min[1] + before.max[1]) / 2 - (after.min[1] + after.max[1]) / 2;
      const dz = -after.min[2];
      const position: Vec3 = [obj.position[0] + dx, obj.position[1] + dy, obj.position[2] + dz];
      set(
        editObjects(st, (o) => (o.id === id ? { ...stripFeatureFields(o), rotation, position } : o), '', {
          tool: null,
          notice: { kind: 'info', text: `${obj.name} now rests on the face you clicked.` },
        }),
      );
    },

    setBoxUv: (on) => {
      const st = get();
      const id = st.selectedId;
      const obj = st.objects.find((o) => o.id === id);
      if (!obj || obj.blocker) {
        set({ notice: { kind: 'error', text: 'Select one model first.' } });
        return;
      }
      set((cur) => ({
        ...hist(cur),
        objects: cur.objects.map((o) => {
          if (o.id !== id) return o;
          if (on) return { ...o, uv: 'box' as const };
          const { uv: _uv, ...rest } = o;
          return rest;
        }),
        notice: { kind: 'info', text: on ? 'Box UV coordinates saved for OBJ export.' : 'UV coordinates removed.' },
      }));
    },

    setPaintErase: (erase) =>
      set((st) => {
        const paintSupport = erase ? null : st.paintSupport;
        const paintFeature = erase ? null : st.paintFeature;
        return st.tool?.kind === 'paint'
          ? {
              paintErase: erase,
              paintSupport,
              paintFeature,
              tool: {
                kind: 'paint',
                erase,
                ...(paintSupport ? { support: paintSupport } : {}),
                ...(paintFeature ? { feature: paintFeature } : {}),
              },
            }
          : { paintErase: erase, ...(erase ? { paintSupport: null, paintFeature: null } : {}) };
      }),

    setPaintSupport: (mode) =>
      set((st) => {
        const paintErase = mode === null ? st.paintErase : false;
        const paintFeature = mode === null ? st.paintFeature : null;
        return st.tool?.kind === 'paint'
          ? {
              paintSupport: mode,
              paintErase,
              paintFeature,
              tool: {
                kind: 'paint',
                erase: paintErase,
                ...(mode ? { support: mode } : {}),
                ...(paintFeature ? { feature: paintFeature } : {}),
              },
            }
          : { paintSupport: mode, paintErase, ...(mode ? { paintFeature: null } : {}) };
      }),

    setPaintFeature: (feature) =>
      set((st) => {
        const paintErase = feature === null ? st.paintErase : false;
        const paintSupport = feature === null ? st.paintSupport : null;
        return st.tool?.kind === 'paint'
          ? {
              paintFeature: feature,
              paintErase,
              paintSupport,
              tool: {
                kind: 'paint',
                erase: paintErase,
                ...(paintSupport ? { support: paintSupport } : {}),
                ...(feature ? { feature } : {}),
              },
            }
          : { paintFeature: feature, paintErase, ...(feature ? { paintSupport: null } : {}) };
      }),

    setPaintRadius: (v) => {
      if (Number.isFinite(v)) set({ paintRadius: Math.max(0, Math.min(50, Math.round(v * 10) / 10)) });
    },

    setSketchHeight: (v) => {
      if (Number.isFinite(v)) set({ sketchHeight: Math.max(0.2, Math.min(1000, v)) });
    },

    addMeasurePoint: (point) => {
      const p: Vec3 = [point[0], point[1], point[2]];
      set((st) => ({ measurePoints: st.measurePoints.length >= 2 ? [p] : [...st.measurePoints, p] }));
    },

    clearMeasure: () => set({ measurePoints: [] }),

    addSketchPoint: (p) => set((st) => ({ sketchPoints: [...st.sketchPoints, [p[0], p[1]] as [number, number]] })),

    undoSketchPoint: () => set((st) => ({ sketchPoints: st.sketchPoints.slice(0, -1) })),

    extrudeSketch: (height) => {
      const st = get();
      if (!Number.isFinite(height) || height <= 0) {
        set({ notice: { kind: 'error', text: 'Sketch height must be greater than zero.' } });
        return;
      }
      const pts: [number, number][] = [];
      for (const p of st.sketchPoints) {
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-4) pts.push([p[0], p[1]]);
      }
      if (pts.length > 2) {
        const first = pts[0];
        const last = pts[pts.length - 1];
        if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-4) pts.pop();
      }
      if (pts.length < 3) {
        set({ notice: { kind: 'error', text: 'A sketch needs at least 3 corners.' } });
        return;
      }
      // Signed area: the kernel wants one winding direction. Reverse clockwise sketches.
      let signedArea = 0;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        signedArea += a[0] * b[1] - b[0] * a[1];
      }
      if (Math.abs(signedArea) < 1e-6) {
        set({ notice: { kind: 'error', text: 'The sketch has no area. Add corners that are not all in one line.' } });
        return;
      }
      const ordered = signedArea < 0 ? [...pts].reverse() : pts;
      try {
        const { CrossSection } = getKernel();
        const solid = new CrossSection([ordered]).extrude(height);
        if (!solid || solid.isEmpty() || solid.volume() <= 0) throw new Error('The sketch has no area.');
        const color = PALETTE[st.objects.length % PALETTE.length];
        const obj: SceneObject = objectFromWorld('Sketch', solid, color, uid());
        addObjects(st, [obj], { tool: null, sketchPoints: [], notice: null });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unknown error';
        set({ notice: { kind: 'error', text: `Sketch failed: ${msg}` } });
      }
    },
  };
}
