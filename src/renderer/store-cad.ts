// Store actions for CAD sketches, STEP/drawing/CAM export, assembly joints, configurations and generative design.
import { buildFromSketch, defaultCadOperation, shellManifold, threadedPart } from '../core/cad';
import {
  applyConfiguration,
  camGcode,
  captureConfiguration,
  drawingSvg,
  generativeLighten,
  solveAssemblyJoints,
} from '../core/engineering';
import { manifoldsToStep } from '../core/step-export';
import { solveSketch } from '../core/sketch';
import { worldDims, worldManifold, worldTrianglePositions } from './scene';
import { exportName, pickExportModels, staleSlice } from './store-helpers';
import { PALETTE, uid, type AppState, type SceneObject } from './store-types';
import type { StoreApi } from './store-core';

function cloneData<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function createCadActions(c: StoreApi): Pick<
  AppState,
  | 'setSketch'
  | 'setCadOp'
  | 'setCadKind'
  | 'buildCad'
  | 'loadCadFromSelected'
  | 'shellSelected'
  | 'addThread'
  | 'exportModelStep'
  | 'exportDrawingSvg'
  | 'exportCamGcode'
  | 'addJoint'
  | 'removeJoint'
  | 'solveJoints'
  | 'captureConfig'
  | 'applyConfig'
  | 'removeConfig'
  | 'generativeDesign'
> {
  const { set, get, hist, addObjects } = c;

  const applyJointPose = (st: AppState, joints: AppState['joints'], message: string): Partial<AppState> => {
    const solved = solveAssemblyJoints(st.objects, joints);
    const moved = new Map(solved.map((o) => [o.id, o]));
    return {
      ...hist(st),
      ...staleSlice(st),
      joints,
      objects: st.objects.map((o) => {
        const s = moved.get(o.id);
        return s ? { ...o, position: s.position, rotation: s.rotation } : o;
      }),
      notice: { kind: 'info', text: message },
    };
  };

  return {
    setSketch: (sketch) => {
      try {
        set({ sketch: solveSketch(sketch), dirty: true });
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : 'The sketch solver failed.' } });
      }
    },

    setCadOp: (op) => set({ cadOp: op, dirty: true }),

    setCadKind: (kind) => set({ cadOp: defaultCadOperation(kind), dirty: true }),

    buildCad: (update = false) => {
      const st = get();
      try {
        const solid = buildFromSketch(st.sketch, st.cadOp);
        if (solid.isEmpty()) throw new Error('The CAD operation made an empty solid.');
        const bb = solid.boundingBox();
        const cx = (bb.min[0] + bb.max[0]) / 2;
        const cy = (bb.min[1] + bb.max[1]) / 2;
        const minZ = bb.min[2];
        const geom = solid.translate([-cx, -cy, -minZ]);
        const cad = { sketch: cloneData(st.sketch), op: cloneData(st.cadOp) };
        if (update) {
          const obj = st.objects.find((o) => o.id === st.selectedId);
          if (!obj || obj.blocker) {
            set({ notice: { kind: 'error', text: 'Select a model to update, or build a new one.' } });
            return;
          }
          set((cur) => ({
            ...hist(cur),
            ...staleSlice(cur),
            objects: cur.objects.map((o) => {
              if (o.id !== obj.id) return o;
              const { base: _b, features: _f, featureOrigin: _o, paint: _p, supportPaint: _sp, ...rest } = o;
              // Keep the model where it is and keep its turn and size; only the local shape changes.
              return { ...rest, manifold: geom, cad };
            }),
            notice: { kind: 'info', text: 'Updated the CAD model from the sketch.' },
          }));
          return;
        }
        const model: SceneObject = {
          id: uid(),
          name: `${st.cadOp.kind[0].toUpperCase()}${st.cadOp.kind.slice(1)} model`,
          color: PALETTE[st.objects.length % PALETTE.length],
          manifold: geom,
          position: [cx, cy, minZ],
          rotation: [0, 0, 0],
          scale: [1, 1, 1],
          visible: true,
          cad,
        };
        addObjects(st, [model], { notice: { kind: 'info', text: `Built a CAD model with ${st.cadOp.kind}.` } });
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : 'The CAD build failed.' } });
      }
    },

    loadCadFromSelected: () => {
      const st = get();
      const obj = st.objects.find((o) => o.id === st.selectedId);
      if (!obj?.cad) {
        set({ notice: { kind: 'error', text: 'The selected model has no saved CAD sketch.' } });
        return;
      }
      set({ sketch: cloneData(obj.cad.sketch), cadOp: cloneData(obj.cad.op), notice: { kind: 'info', text: 'Loaded the CAD sketch of the selected model.' } });
    },

    shellSelected: (wall, openTop) => {
      const st = get();
      const obj = st.objects.find((o) => o.id === st.selectedId);
      if (!obj || obj.blocker) {
        set({ notice: { kind: 'error', text: 'Select one model to shell.' } });
        return;
      }
      try {
        const result = shellManifold(obj.manifold, wall, openTop);
        if (result.isEmpty()) throw new Error('The shell made an empty model. Use a smaller wall.');
        set((cur) => ({
          ...hist(cur),
          ...staleSlice(cur),
          objects: cur.objects.map((o) => {
            if (o.id !== obj.id) return o;
            const { base: _b, features: _f, featureOrigin: _o, paint: _p, supportPaint: _sp, cad: _cad, ...rest } = o;
            return { ...rest, manifold: result };
          }),
          notice: { kind: 'info', text: `Shelled the model with a ${wall} mm wall${openTop ? ', open top' : ''}.` },
        }));
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : 'Shell failed on this model.' } });
      }
    },

    addThread: (opts) => {
      const st = get();
      try {
        const solid = threadedPart(opts);
        if (solid.isEmpty()) throw new Error('The thread settings made an empty part. Check the size and wall.');
        const bb = solid.boundingBox();
        const cx = (bb.min[0] + bb.max[0]) / 2;
        const cy = (bb.min[1] + bb.max[1]) / 2;
        const minZ = bb.min[2];
        const model: SceneObject = {
          id: uid(),
          name: opts.internal ? 'Threaded nut' : 'Threaded rod',
          color: PALETTE[st.objects.length % PALETTE.length],
          manifold: solid.translate([-cx, -cy, -minZ]),
          position: [cx, cy, minZ],
          rotation: [0, 0, 0],
          scale: [1, 1, 1],
          visible: true,
        };
        addObjects(st, [model], {
          notice: {
            kind: 'info',
            text: `Added a threaded ${opts.internal ? 'nut' : 'rod'}: ${opts.diameter} mm, ${opts.pitch} mm pitch.`,
          },
        });
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : 'Could not make the thread.' } });
      }
    },

    exportModelStep: async () => {
      const st = get();
      const pick = pickExportModels(st, false);
      if (pick.error) {
        set({ notice: { kind: 'error', text: pick.error } });
        return;
      }
      try {
        const text = manifoldsToStep(pick.list.map((o) => ({ name: o.name, manifold: worldManifold(o) })));
        const saved = await window.api.saveBinary(exportName(pick.chosen, 'step'), text, 'step');
        if (saved) set({ notice: { kind: 'info', text: `Saved ${saved}` } });
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : 'STEP export failed.' } });
      }
    },

    exportDrawingSvg: async () => {
      const st = get();
      const pick = pickExportModels(st, false);
      if (pick.error) {
        set({ notice: { kind: 'error', text: pick.error } });
        return;
      }
      try {
        const parts = pick.list.map((o) => ({ name: o.name, triangles: worldTrianglePositions(o) }));
        const svg = drawingSvg(parts, st.projectName || 'MeshSlice drawing');
        const saved = await window.api.saveBinary(exportName(pick.chosen, 'svg'), svg, 'svg');
        if (saved) set({ notice: { kind: 'info', text: `Saved ${saved}` } });
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : 'Drawing export failed.' } });
      }
    },

    exportCamGcode: async (opts) => {
      const st = get();
      const pick = pickExportModels(st, false);
      if (pick.error) {
        set({ notice: { kind: 'error', text: pick.error } });
        return;
      }
      try {
        let total = 0;
        const chunks = pick.list.map((o) => {
          const t = worldTrianglePositions(o);
          total += t.length;
          return t;
        });
        const tris = new Float32Array(total);
        let off = 0;
        for (const c of chunks) {
          tris.set(c, off);
          off += c.length;
        }
        const gcode = camGcode(tris, opts);
        if (!gcode) throw new Error('No contours found for CAM.');
        const saved = await window.api.saveBinary(exportName(pick.chosen, 'nc'), gcode, 'nc');
        if (saved) set({ notice: { kind: 'info', text: `Saved ${saved}` } });
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : 'CAM export failed.' } });
      }
    },

    addJoint: (kind, a, b, value) => {
      const st = get();
      if (!a || !b || a === b) {
        set({ notice: { kind: 'error', text: 'Pick two different models for the joint.' } });
        return;
      }
      const oa = st.objects.find((o) => o.id === a);
      const ob = st.objects.find((o) => o.id === b);
      if (!oa || !ob) {
        set({ notice: { kind: 'error', text: 'Pick two models for the joint.' } });
        return;
      }
      if (kind === 'distance' && (!Number.isFinite(value) || value <= 0)) {
        set({ notice: { kind: 'error', text: 'Enter a distance greater than zero.' } });
        return;
      }
      const joint = {
        id: `joint_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        kind,
        a,
        b,
        value: Number.isFinite(value) ? value : 0,
        ...(kind === 'fixed'
          ? { offset: [ob.position[0] - oa.position[0], ob.position[1] - oa.position[1], ob.position[2] - oa.position[2]] as [number, number, number] }
          : {}),
      };
      set(applyJointPose(st, [...st.joints, joint], `Added a ${kind} joint.`));
    },

    removeJoint: (id) => {
      const st = get();
      const joints = st.joints.filter((j) => j.id !== id);
      set({ ...hist(st), joints, notice: { kind: 'info', text: 'Removed the joint.' } });
    },

    solveJoints: () => {
      const st = get();
      if (st.joints.length === 0) {
        set({ notice: { kind: 'info', text: 'There are no joints to solve.' } });
        return;
      }
      set(applyJointPose(st, st.joints, 'Solved the assembly joints.'));
    },

    captureConfig: (name) => {
      const st = get();
      const clean = name.trim() || `Config ${st.configurations.length + 1}`;
      const config = captureConfiguration(
        `cfg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        clean,
        st.objects,
      );
      set((cur) => ({
        ...hist(cur),
        configurations: [...cur.configurations, config],
        notice: { kind: 'info', text: `Saved configuration "${clean}".` },
      }));
    },

    applyConfig: (id) => {
      const st = get();
      const config = st.configurations.find((c) => c.id === id);
      if (!config) return;
      set((cur) => ({
        ...hist(cur),
        ...staleSlice(cur),
        objects: applyConfiguration(cur.objects, config),
        directSelection: null,
        notice: { kind: 'info', text: `Applied configuration "${config.name}".` },
      }));
    },

    removeConfig: (id) => {
      set((cur) => ({
        ...hist(cur),
        configurations: cur.configurations.filter((c) => c.id !== id),
        notice: { kind: 'info', text: 'Removed the configuration.' },
      }));
    },

    generativeDesign: (opts) => {
      const st = get();
      const obj = st.objects.find((o) => o.id === st.selectedId);
      if (!obj || obj.blocker) {
        set({ notice: { kind: 'error', text: 'Select one model for generative design.' } });
        return;
      }
      try {
        const result = generativeLighten(obj.manifold, opts);
        if (result.isEmpty()) throw new Error('Generative design made an empty result. Use a smaller hole size or spacing.');
        const dims = worldDims(obj);
        const copy: SceneObject = {
          id: uid(),
          name: `${obj.name} light`,
          color: PALETTE[st.objects.length % PALETTE.length],
          manifold: result,
          position: [obj.position[0] + dims[0] + 10, obj.position[1], obj.position[2]],
          rotation: [...obj.rotation],
          scale: [...obj.scale],
          visible: true,
        };
        const before = obj.manifold.volume();
        const after = result.volume();
        const cut = before > 0 ? Math.round((1 - after / before) * 100) : 0;
        addObjects(st, [copy], {
          notice: { kind: 'info', text: `Made a lightened concept with ${cut}% less material.` },
        });
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : 'Generative design failed.' } });
      }
    },
  };
}

