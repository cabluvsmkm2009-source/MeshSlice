// Store actions for CAD sketches, STEP/drawing export, assembly joints, configurations and generative design.
import { defaultCadOperation, shellManifold, threadedPart, type CadOperation } from '../core/cad';
import { faceRef, featureLabel, resolvePick, toFrame, type CadFeature, type CadPart, type FaceRef, type FeatureOf } from '../core/cadPart';
import { applyConfiguration, captureConfiguration, drawingSvg, generativeLighten, solveAssemblyJoints } from '../core/engineering';
import { manifoldsToStep } from '../core/step-export';
import { emptySketch, nextId, rectangleSketch, type Pt2 } from '../core/sketch';
import { cadIsCurrent, exactStepItem, faceOutline, partMeshOf, pickedEdges, pickedFace, solidFromPart, withPart } from './cad-objects';
import { worldDims, worldManifold, worldTrianglePositions } from './scene';
import { exportName, pickExportModels, staleSlice } from './store-helpers';
import { PALETTE, uid, type AppState, type SceneObject } from './store-types';
import type { StoreApi } from './store-core';

function cloneData<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

type SketchStep = FeatureOf<'solid'>;
const stepId = () => nextId('f');

export function createCadActions(
  c: StoreApi,
): Pick<
  AppState,
  | 'openSketch'
  | 'setDraft'
  | 'closeSketch'
  | 'finishSketch'
  | 'addCadStep'
  | 'changeCadStep'
  | 'removeCadStep'
  | 'restoreCad'
  | 'shellSelected'
  | 'addThread'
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
  const { set, get, hist, addObjects, placeAtCenter } = c;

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

  /** The selected object, when its CAD history can be changed. */
  const currentPart = (): SceneObject | null => {
    const st = get();
    const obj = st.objects.find((o) => o.id === st.selectedId);
    if (obj && cadIsCurrent(obj)) return obj;
    const text = obj?.cad ? 'This model was changed with another tool. Restore its CAD shape first.' : 'Select a CAD part first.';
    set({ notice: { kind: 'error', text } });
    return null;
  };

  const fail = (err: unknown, fallback: string, objectId: string | null = null, featureId?: string) => {
    const text = err instanceof Error ? err.message : fallback;
    set({ cadError: { objectId, featureId, text }, notice: { kind: 'error', text } });
  };

  /** The change that is being built now. A newer change starts from it and takes its place. */
  let pending: { objectId: string; from: CadPart; features: CadFeature[]; run: number } | null = null;
  let runs = 0;
  const latest = (o: SceneObject): CadFeature[] =>
    pending?.objectId === o.id && pending.from === o.cad ? pending.features : o.cad!.features;

  /** Build a changed history and put the new shape in place. The model stays as it is when the build fails. */
  const rebuild = async (obj: SceneObject, features: CadFeature[], done: string | null, key = ''): Promise<boolean> => {
    const run = ++runs;
    const from = obj.cad!;
    pending = { objectId: obj.id, from, features, run };
    set({ cadBusy: true, cadError: null });
    try {
      const res = await window.api.buildCad(features);
      if (run !== runs) return false;
      if (!res.ok) {
        const step = features.find((f) => f.id === res.featureId);
        fail(new Error(step ? `${featureLabel(step)}: ${res.error}` : res.error), '', obj.id, res.featureId);
        return false;
      }
      const { manifold, origin } = solidFromPart(res.mesh);
      const now = get().objects.find((o) => o.id === obj.id);
      // Undo or another tool changed the model in the meantime.
      if (now?.cad !== from || now.manifold !== obj.manifold) return false;
      set((cur) => ({
        ...hist(cur, key),
        ...staleSlice(cur),
        directSelection: null,
        objects: cur.objects.map((o) => (o.id === obj.id ? withPart(o, { features, origin }, manifold) : o)),
        notice: done ? { kind: 'info', text: done } : null,
      }));
      return true;
    } catch (err) {
      if (run === runs) fail(err, 'The CAD part could not be built.', obj.id);
      return false;
    } finally {
      if (run === runs) {
        pending = null;
        set({ cadBusy: false });
      }
    }
  };

  return {
    openSketch: async (target) => {
      const st = get();
      if (target === 'new') {
        const base = st.cadOp.kind === 'revolve' ? 'XZ' : 'XY';
        const step: SketchStep = { id: stepId(), kind: 'solid', sketch: st.sketch, op: st.cadOp, plane: { base, offset: 0 }, mode: 'add' };
        set({
          cadDraft: { objectId: null, step, edit: false, backdrop: [] },
          cadError: null,
          notice: null,
          tool: null,
          directSelection: null,
        });
        return;
      }
      const obj = currentPart();
      if (!obj) return;
      try {
        if (target === 'face') {
          const mesh = await partMeshOf(obj);
          const picked = pickedFace(obj, mesh, st.directSelection);
          if (!picked) throw new Error('Pick a flat face of the CAD part first, with the Face & edge tool.');
          const step: SketchStep = {
            id: stepId(),
            kind: 'solid',
            sketch: emptySketch(),
            op: { ...defaultCadOperation('extrude'), height: 5 } as CadOperation,
            plane: { on: faceRef(picked.face) },
            mode: 'cut',
          };
          set({
            cadDraft: { objectId: obj.id, step, edit: false, backdrop: faceOutline(mesh, picked.face) },
            cadError: null,
            notice: null,
            tool: null,
            directSelection: null,
          });
          return;
        }
        const features = obj.cad!.features;
        const at = features.findIndex((f) => f.id === target.featureId);
        const step = features[at];
        if (step?.kind !== 'solid') return;
        // Show the face as it is just before this step, because the step itself can change it.
        let backdrop: Pt2[][] = [];
        if ('on' in step.plane) {
          const before = await window.api.buildCad(features.slice(0, at));
          const face = before.ok
            ? resolvePick(
                step.plane.on,
                before.mesh.faces.filter((f) => f.face === (step.plane as { on: FaceRef }).on.face),
              )
            : undefined;
          if (before.ok && face?.frame) backdrop = faceOutline(before.mesh, face);
        }
        set({
          cadDraft: { objectId: obj.id, step: cloneData(step), edit: true, backdrop },
          cadError: null,
          notice: null,
          tool: null,
          directSelection: null,
        });
      } catch (err) {
        fail(err, 'The sketch could not be opened.');
      }
    },

    setDraft: (patch) => {
      const draft = get().cadDraft;
      if (draft) set({ cadDraft: { ...draft, step: { ...draft.step, ...patch } } });
    },

    closeSketch: () => {
      const draft = get().cadDraft;
      if (!draft) return;
      // Unfinished work on a new part is there again the next time.
      const keep = draft.objectId === null ? { sketch: draft.step.sketch, cadOp: draft.step.op, dirty: true } : {};
      set({ cadDraft: null, cadError: null, ...keep });
    },

    finishSketch: async () => {
      const draft = get().cadDraft;
      if (!draft || get().cadBusy) return;
      if (draft.objectId) {
        const obj = get().objects.find((o) => o.id === draft.objectId);
        if (!obj?.cad) {
          set({ cadDraft: null });
          return;
        }
        const list = obj.cad.features;
        const features = draft.edit ? list.map((f) => (f.id === draft.step.id ? draft.step : f)) : [...list, draft.step];
        if (await rebuild(obj, features, draft.edit ? 'Updated the part from its sketch.' : 'Added the sketch step.'))
          set({ cadDraft: null });
        return;
      }
      set({ cadBusy: true, cadError: null });
      try {
        const features: CadFeature[] = [cloneData(draft.step)];
        const res = await window.api.buildCad(features);
        if (!res.ok) throw new Error(res.error);
        const { manifold, origin } = solidFromPart(res.mesh);
        const st = get();
        const model: SceneObject = {
          id: uid(),
          name: 'CAD part',
          color: PALETTE[st.objects.length % PALETTE.length],
          manifold,
          position: placeAtCenter(st, st.objects.length),
          rotation: [0, 0, 0],
          scale: [1, 1, 1],
          visible: true,
          cad: { features, origin },
          cadSolid: manifold,
        };
        addObjects(st, [model], {
          cadDraft: null,
          sketch: rectangleSketch(),
          cadOp: defaultCadOperation('extrude'),
          notice: { kind: 'info', text: 'Made a new CAD part. Its steps are in the CAD panel.' },
        });
      } catch (err) {
        fail(err, 'The CAD part could not be built.');
      } finally {
        set({ cadBusy: false });
      }
    },

    addCadStep: async (req) => {
      const obj = currentPart();
      if (!obj) return;
      try {
        const mesh = await partMeshOf(obj);
        const sel = get().directSelection;
        const id = stepId();
        let step: CadFeature;
        if (req.kind === 'round' || req.kind === 'bevel') {
          const edges = pickedEdges(obj, mesh, sel);
          if (!edges.length) throw new Error('Pick one or more edges of the CAD part first, with the Face & edge tool.');
          step = { id, kind: req.kind, edges, size: req.size };
        } else {
          const picked = pickedFace(obj, mesh, sel);
          const needsFace = req.kind === 'hole' || req.open;
          if (needsFace && !picked) throw new Error('Pick a flat face of the CAD part first, with the Face & edge tool.');
          if (req.kind === 'shell') step = { id, kind: 'shell', open: req.open ? [faceRef(picked!.face)] : [], wall: req.wall };
          else {
            // Whole numbers are easy to change later, so the clicked place is rounded to 0.5 mm.
            const at = toFrame(picked!.face.frame!, picked!.point).map((v) => Math.round(v * 2) / 2) as Pt2;
            step = { id, ...req, face: faceRef(picked!.face), points: [at] };
          }
        }
        await rebuild(obj, [...obj.cad!.features, step], `Added: ${featureLabel(step)}.`);
      } catch (err) {
        fail(err, 'The step could not be added.');
      }
    },

    changeCadStep: async (featureId, patch) => {
      const obj = currentPart();
      if (!obj) return;
      const list = latest(obj);
      const next = list.map((f) => (f.id === featureId ? ({ ...f, ...patch } as CadFeature) : f));
      await rebuild(obj, next, null, `cad:${featureId}:${Object.keys(patch).join()}`);
    },

    removeCadStep: async (featureId) => {
      const obj = currentPart();
      if (!obj) return;
      const left = latest(obj).filter((f) => f.id !== featureId);
      if (!left.some((f) => !f.off)) {
        set({ notice: { kind: 'error', text: 'A part needs at least one active step. Delete the model instead.' } });
        return;
      }
      await rebuild(obj, left, 'Removed the step.');
    },

    restoreCad: async () => {
      const obj = get().objects.find((o) => o.id === get().selectedId);
      if (obj?.cad) await rebuild(obj, obj.cad.features, 'The model has the shape of its CAD steps again.');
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
            const { base: _b, features: _f, featureOrigin: _o, paint: _p, supportPaint: _sp, ...rest } = o;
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
