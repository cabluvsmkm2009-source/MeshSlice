import { applyConfiguration, captureConfiguration, drawingSvg, generativeLighten, solveAssemblyJoints } from '../core/engineering';
import { manifoldsToStep } from '../core/step-export';
import { exactStepItem } from './cad-objects';
import { worldDims, worldManifold, worldTrianglePositions } from './scene';
import { exportName, pickExportModels, staleSlice } from './store-helpers';
import { PALETTE, uid, type AppState, type SceneObject } from './store-types';
import type { StoreApi } from './store-core';

export function createEngineeringActions(
  c: StoreApi,
): Pick<
  AppState,
  | 'exportModelStep'
  | 'exportDrawingSvg'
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
    exportModelStep: async () => {
      const st = get();
      const pick = pickExportModels(st, false);
      if (pick.error) {
        set({ notice: { kind: 'error', text: pick.error } });
        return;
      }
      try {
        const facets = (o: SceneObject) => manifoldsToStep([{ name: o.name, manifold: worldManifold(o) }]);
        const exact = pick.list.map(exactStepItem);
        const flat = exact.filter((e) => !e).length;
        let text: string;
        if (flat === exact.length) text = manifoldsToStep(pick.list.map((o) => ({ name: o.name, manifold: worldManifold(o) })));
        else {
          const items = pick.list.map((o, i) => exact[i] ?? { name: o.name, color: o.color, facets: facets(o) });
          const res = await window.api.exportCad(items);
          if (!res.ok || !res.text) throw new Error(res.error ?? 'STEP export failed.');
          text = res.text;
        }
        const saved = await window.api.saveBinary(exportName(pick.chosen, 'step'), text, 'step');
        const note =
          flat === 0
            ? ' with true curves'
            : flat === exact.length
              ? ' with flat faces'
              : `. ${flat} of ${exact.length} models have flat faces, because they are not CAD parts`;
        if (saved) set({ notice: { kind: 'info', text: `Saved ${saved}${note}` } });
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
          ? {
              offset: [ob.position[0] - oa.position[0], ob.position[1] - oa.position[1], ob.position[2] - oa.position[2]] as [
                number,
                number,
                number,
              ],
            }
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
      const config = captureConfiguration(`cfg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`, clean, st.objects);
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
