// Store actions for tools: boolean and cut operands, lay flat, Face & edge, measure and sketch.
import {
  Euler,
  Quaternion,
  Vector3,
} from 'three';
import type { Manifold, Mat4 } from 'manifold-3d';
import { getKernel } from '../core/kernel';
import {
  type Vec3,
} from '../core/types';
import { coplanarFace } from '../core/paint';
import {
  chamferEdges,
  curvedFacet,
  edgeChain,
  extrudeFace,
  faceSummary,
  nearestSharpEdge,
  roundEdges,
  type SharpEdge,
} from '../core/direct';
import {
  basePrimitive,
  mat4For,
  objectFromWorld,
  worldManifold,
  worldTrianglePositions,
  sharpEdgesForObject,
} from './scene';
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
  type SculptGrid,
} from '../core/sculpt';
import {
  PALETTE,
  DEG,
  uid,
  type AppState,
  type DirectFeature,
  type SceneObject,
  type CutKeep,
  type DirectEditOp,
  type SculptPointer,
  type Snapshot,
} from './store-types';
import {
  staleSlice,
  cleanTransform,
  stripFeatureFields,
  shiftFaceDown,
  shiftEdgeDown,
  applyFeature,
  replayFeatures,
  newFeatureId,
  splitAfterReplay,
} from './store-helpers';
import type { StoreApi } from './store-core';

/** Live sculpt session: the voxel grid and the model it belongs to. Null when sculpt is off. */
interface SculptSession {
  objectId: string;
  grid: SculptGrid;
  lastPoint: Vec3 | null;
  /** True from the first changed dab of a stroke until the pointer lifts. */
  strokeOpen: boolean;
}

let sculptSession: SculptSession | null = null;

/**
 * Voxel grid values for undo snapshots made inside a sculpt session.
 * A stroke pushes a snapshot of the model before it; this map holds the matching grid before it.
 * Weak so old history entries do not keep grid copies alive.
 */
let sculptGrids = new WeakMap<Snapshot, Float32Array>();

/** For tests: the active sculpt grid, or null. */
export function activeSculptGrid(): SculptGrid | null {
  return sculptSession?.grid ?? null;
}

/** Drop the live sculpt grid. Call when the tool ends, Undo/Redo leaves sculpt or another project loads. */
export function clearSculptSession(): void {
  sculptSession = null;
  sculptGrids = new WeakMap();
}

/**
 * Undo or Redo step while a sculpt session is live. current gets the grid at that moment;
 * when target has a saved grid, the session grid goes back to it and true is returned.
 * False means the step is outside the strokes of this session (for example the start remesh).
 */
export function sculptHistoryStep(target: Snapshot, current: Snapshot): boolean {
  const session = sculptSession;
  if (!session) return false;
  sculptGrids.set(current, session.grid.values.slice());
  const grid = sculptGrids.get(target);
  if (!grid) return false;
  session.grid.values.set(grid);
  session.lastPoint = null;
  session.strokeOpen = false;
  return true;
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

/** Error text for a bad amount in a direct edit or a feature change. */
function amountError(kind: DirectEditOp): string {
  return kind === 'extrude'
    ? 'Enter an extrude distance that is not zero. Positive goes out, negative goes in.'
    : kind === 'round'
      ? 'Enter a radius greater than zero.'
      : 'Enter a chamfer size greater than zero.';
}

export function createToolsActions(c: StoreApi): Pick<AppState, 'startTool' | 'cancelTool' | 'setPending' | 'applyTool' | 'layFlat' | 'pickDirect' | 'clearDirectSelection' | 'applyDirectEdit' | 'updateDirectFeature' | 'removeDirectFeature' | 'setCutKeep' | 'setPaintErase' | 'setPaintSupport' | 'setSketchHeight' | 'setDirectDist' | 'setDirectSize' | 'setDirectSegments' | 'setDirectAngle' | 'setSculptBrush' | 'setSculptRadius' | 'setSculptStrength' | 'setSculptVoxel' | 'remeshSculpt' | 'sculptPointer' | 'addMeasurePoint' | 'clearMeasure' | 'addSketchPoint' | 'undoSketchPoint' | 'extrudeSketch'> {
  const { set, get, hist, addObjects, editObjects, replaceWorld, nextDirectToken, snapshotOf } = c;
  return {
    startTool: (tool) => {
      const st = get();
      // Any new tool ends a running sculpt session. The sculpted shape stays; one Undo reverts it.
      if (st.tool?.kind === 'sculpt' && tool?.kind !== 'sculpt') sculptSession = null;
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
      if (tool.kind === 'sculpt') {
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
          sculptSession = { objectId: target.id, grid, lastPoint: null, strokeOpen: false };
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
            notice: { kind: 'info', text: `Sculpt is on with a ${st.sculptVoxel} mm voxel size.` },
          }));
        } catch (err) {
          sculptSession = null;
          set({
            tool: null,
            notice: { kind: 'error', text: err instanceof Error ? err.message : 'Voxel remesh failed on this model.' },
          });
        }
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

    applyTool: () => {
      const st = get();
      const tool = st.tool;
      if (!tool) return;
      if (tool.kind === 'layflat' || tool.kind === 'measure' || tool.kind === 'sketch' || tool.kind === 'paint' || tool.kind === 'direct') return;
      const sel = st.objects.find((o) => o.id === st.selectedId);
      if (!sel) {
        set({ notice: { kind: 'error', text: 'Select an object first.' } });
        return;
      }
      if (tool.kind === 'blocker') {
        // A visible box that removes support where it sits. Move, turn or size it with the gizmo.
        const blocker: SceneObject = {
          id: uid(),
          name: 'Support blocker',
          color: '#94a3b8',
          manifold: basePrimitive('box'),
          position: [...st.pending.position] as Vec3,
          rotation: [...st.pending.rotation] as Vec3,
          scale: [...st.pending.scale] as Vec3,
          visible: true,
          blocker: true,
        };
        set({
          ...hist(st),
          ...staleSlice(st),
          objects: [...st.objects, blocker],
          selectedId: blocker.id,
          selectedIds: [blocker.id],
          tool: null,
          notice: null,
        });
        return;
      }
      const world = worldManifold(sel);
      if (tool.kind === 'boolean') {
        // The operand is a shape placed with the gizmo, or a second model on the plate.
        let other: Manifold | null = null;
        let otherId: string | null = null;
        if (tool.operandId) {
          const op = st.objects.find((o) => o.id === tool.operandId);
          if (!op || op.blocker) {
            set({ notice: { kind: 'error', text: 'The second object is gone. Pick another one.' } });
            return;
          }
          if (op.id === sel.id) {
            set({ notice: { kind: 'error', text: 'Pick a different model as the second object.' } });
            return;
          }
          other = worldManifold(op);
          otherId = op.id;
        } else {
          other = basePrimitive(tool.shape).transform(
            Array.from(mat4For(st.pending).elements) as unknown as Mat4,
          );
        }
        let res: Manifold;
        if (tool.op === 'add') res = world.add(other);
        else if (tool.op === 'subtract') res = world.subtract(other);
        else res = world.intersect(other);
        if (res.isEmpty()) {
          set({
            notice: {
              kind: 'error',
              text: otherId ? 'The result is empty. Move or turn the second object.' : 'The result is empty. Move or resize the shape.',
            },
          });
          return;
        }
        replaceWorld(sel.id, res);
        // The second model is used up by the combine: drop it from the plate. One undo brings it back.
        if (otherId) {
          set((s) => ({
            objects: s.objects.filter((o) => o.id !== otherId),
            selectedId: sel.id,
            selectedIds: [sel.id],
            tool: null,
            notice: null,
          }));
        } else {
          set({ tool: null, notice: null });
        }
        return;
      }
      // Plane cut: split in two, keep both halves or only the chosen side (+ is the arrow side).
      const keep: CutKeep = tool.kind === 'cut' ? tool.keep ?? 'both' : 'both';
      const q = new Quaternion().setFromEuler(
        new Euler(st.pending.rotation[0] * DEG, st.pending.rotation[1] * DEG, st.pending.rotation[2] * DEG, 'XYZ'),
      );
      const normal = new Vector3(0, 0, 1).applyQuaternion(q).normalize();
      const p = new Vector3(...st.pending.position);
      const offset = normal.dot(p);
      const [posSide, negSide] = world.splitByPlane([normal.x, normal.y, normal.z], offset);
      const hasPos = !posSide.isEmpty();
      const hasNeg = !negSide.isEmpty();
      if (!hasPos && !hasNeg) {
        set({ notice: { kind: 'error', text: 'The plane misses the object.' } });
        return;
      }
      const keepPos = keep !== 'neg' && hasPos;
      const keepNeg = keep !== 'pos' && hasNeg;
      if (!keepPos && !keepNeg) {
        set({ notice: { kind: 'error', text: 'The plane leaves no part on the side you keep. Move the plane or keep both halves.' } });
        return;
      }
      const others = st.objects.filter((o) => o.id !== sel.id);
      const newObjects: SceneObject[] = [...others];
      let newSelected: string | null = null;
      if (keepPos) {
        const a: SceneObject = objectFromWorld(sel.name, posSide, sel.color, sel.id);
        newObjects.push(a);
        newSelected = a.id;
      }
      if (keepNeg) {
        const b: SceneObject = keepPos
          ? objectFromWorld(`${sel.name} (B)`, negSide, PALETTE[newObjects.length % PALETTE.length], uid())
          : objectFromWorld(sel.name, negSide, sel.color, sel.id);
        newObjects.push(b);
        if (!keepPos) newSelected = b.id;
      }
      set({
        ...hist(st),
        ...staleSlice(st),
        objects: newObjects,
        selectedId: newSelected,
        selectedIds: newSelected ? [newSelected] : [],
        tool: null,
        notice: null,
      });
    },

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
      const oldQ = new Quaternion().setFromEuler(
        new Euler(obj.rotation[0] * DEG, obj.rotation[1] * DEG, obj.rotation[2] * DEG, 'XYZ'),
      );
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

    pickDirect: (objectId, faceIndex, point, preferEdge, additive = false) => {
      const st = get();
      if (!st.tool || st.tool.kind !== 'direct') return;
      if (!objectId) {
        if (!additive) set({ directSelection: null });
        return;
      }
      const obj = st.objects.find((o) => o.id === objectId);
      if (!obj || obj.blocker) {
        if (!additive) set({ directSelection: null });
        return;
      }
      const tris = worldTrianglePositions(obj);
      if (preferEdge) {
        // Edges whose faces meet at a sharper angle than the angle limit count as sharp.
        const all = sharpEdgesForObject(obj, st.directAngle);
        const edge = nearestSharpEdge(all, point);
        if (edge) {
          const chain = edgeChain(all, edge);
          const samePoint = (a: Vec3, b: Vec3) => Math.abs(a[0] - b[0]) <= 1e-3 && Math.abs(a[1] - b[1]) <= 1e-3 && Math.abs(a[2] - b[2]) <= 1e-3;
          const sameEdge = (a: SharpEdge, b: SharpEdge) =>
            (samePoint(a.a, b.a) && samePoint(a.b, b.b)) || (samePoint(a.a, b.b) && samePoint(a.b, b.a));
          // Shift-click adds an edge to the pick, or removes it when it is already picked.
          if (additive && st.directSelection?.kind === 'edge' && st.directSelection.objectId === objectId) {
            const cur = st.directSelection.edges;
            const clicked = cur.some((e) => sameEdge(e, edge));
            let edges: SharpEdge[];
            if (clicked) {
              edges = cur.filter((e) => !chain.some((c) => sameEdge(c, e)));
            } else {
              edges = [...cur];
              for (const c of chain) if (!edges.some((e) => sameEdge(e, c))) edges.push(c);
            }
            if (edges.length === 0) {
              set({ directSelection: null, notice: null });
              return;
            }
            const lastEdge = edges.some((e) => sameEdge(e, edge)) ? edge : edges[edges.length - 1];
            set({
              directSelection: { token: nextDirectToken(), objectId, objectName: obj.name, kind: 'edge', edge: lastEdge, edges },
              selectedId: obj.id,
              selectedIds: [obj.id],
              notice: null,
            });
            return;
          }
          set({
            directSelection: { token: nextDirectToken(), objectId, objectName: obj.name, kind: 'edge', edge, edges: chain },
            selectedId: obj.id,
            selectedIds: [obj.id],
            notice: null,
          });
          return;
        }
        // Shift-click on a face keeps the edge pick as it is.
        if (additive) return;
      }
      const faces = coplanarFace(tris, faceIndex);
      if (curvedFacet(tris, faceIndex)) {
        set({
          directSelection: null,
          notice: { kind: 'error', text: 'Curved surfaces are not flat faces. Pick a flat face or a straight edge.' },
        });
        return;
      }
      const flat = new Float32Array(faces.length * 9);
      faces.forEach((t, i) => flat.set(t, i * 9));
      const summary = faces.length ? faceSummary(flat) : null;
      if (!summary) {
        set({ directSelection: null, notice: { kind: 'error', text: 'Could not read that face. Try another face.' } });
        return;
      }
      set({
        directSelection: {
          token: nextDirectToken(),
          objectId,
          objectName: obj.name,
          kind: 'face',
          faceTriangles: flat,
          normal: summary.normal,
          area: summary.area,
        },
        selectedId: obj.id,
        selectedIds: [obj.id],
        notice: null,
      });
    },

    clearDirectSelection: () => set({ directSelection: null }),

    applyDirectEdit: (op, amount) => {
      const st = get();
      const sel = st.directSelection;
      if (!st.tool || st.tool.kind !== 'direct' || !sel) return;
      const obj = st.objects.find((o) => o.id === sel.objectId);
      if (!obj || obj.blocker) {
        set({ directSelection: null });
        return;
      }
      const needFace = op === 'extrude';
      if (needFace !== (sel.kind === 'face')) {
        set({
          notice: {
            kind: 'error',
            text: needFace ? 'Pick a face to extrude.' : 'Pick an edge to chamfer or round.',
          },
        });
        return;
      }
      // Use the same rounded value for the geometry and for the message.
      const num = Math.round(amount * 100) / 100;
      if (!Number.isFinite(amount) || num === 0 || (op !== 'extrude' && num < 0)) {
        set({ notice: { kind: 'error', text: amountError(op) } });
        return;
      }
      const segs = Math.round(st.directSegments);
      if (op === 'round' && sel.kind === 'edge' && (!Number.isFinite(st.directSegments) || segs < 1 || segs > 32)) {
        set({ notice: { kind: 'error', text: 'Segments must be between 1 and 32.' } });
        return;
      }
      try {
        // With no rotation and unit scale, keep a feature list in the frame of the solid
        // before the first edit. Later edits and amount changes replay from that base.
        const tracking = cleanTransform(obj);
        const origin: Vec3 = obj.featureOrigin ?? ([...obj.position] as Vec3);
        const baseSolid = obj.base ?? obj.manifold;
        const current = tracking && obj.base && obj.features?.length ? replayFeatures(obj.base, obj.features) : baseSolid;
        let feature: DirectFeature | null = null;
        let res: Manifold;
        if (op === 'extrude') {
          if (sel.kind !== 'face') return;
          if (tracking) {
            feature = {
              id: newFeatureId(),
              kind: 'extrude',
              amount: num,
              faceTriangles: shiftFaceDown(sel.faceTriangles, origin),
              normal: sel.normal,
            };
            res = applyFeature(current, feature);
          } else {
            res = extrudeFace(worldManifold(obj), sel.faceTriangles, sel.normal, num);
          }
        } else {
          if (sel.kind !== 'edge') return;
          const chain = sel.edges ?? [sel.edge];
          if (tracking) {
            feature = {
              id: newFeatureId(),
              kind: op,
              amount: num,
              edges: chain.map((e) => shiftEdgeDown(e, origin)),
              ...(op === 'round' ? { segments: segs } : {}),
            };
            res = applyFeature(current, feature);
          } else {
            res =
              op === 'chamfer'
                ? chamferEdges(worldManifold(obj), chain, num)
                : roundEdges(worldManifold(obj), chain, num, segs);
          }
        }
        if (tracking && feature) {
          const features = [...(obj.features ?? []), feature];
          replaceWorld(obj.id, res.translate(origin), { base: baseSolid, features, origin });
        } else {
          replaceWorld(obj.id, res);
        }
        const count = op !== 'extrude' && sel.kind === 'edge' ? (sel.edges ?? [sel.edge]).length : 1;
        const done =
          op === 'extrude'
            ? `Extruded the face by ${num} mm.`
            : op === 'chamfer'
              ? count > 1
                ? `Chamfered ${count} edges by ${num} mm.`
                : `Chamfered the edge by ${num} mm.`
              : count > 1
                ? `Rounded ${count} edges with radius ${num} mm.`
                : `Rounded the edge with radius ${num} mm.`;
        set({ directSelection: null, notice: { kind: 'info', text: done } });
      } catch (err) {
        set({
          notice: { kind: 'error', text: err instanceof Error ? err.message : 'The face or edge edit failed.' },
        });
      }
    },

    updateDirectFeature: (objectId, featureId, amount) => {
      const st = get();
      const obj = st.objects.find((o) => o.id === objectId);
      if (!obj || !obj.base || !obj.features?.length) return;
      const target = obj.features.find((f) => f.id === featureId);
      if (!target) return;
      const num = Math.round(amount * 100) / 100;
      if (!Number.isFinite(amount) || (target.kind === 'extrude' ? num === 0 : num <= 0)) {
        set({ notice: { kind: 'error', text: amountError(target.kind) } });
        return;
      }
      const features = obj.features.map((f) => (f.id === featureId ? { ...f, amount: num } : f));
      const origin: Vec3 = obj.featureOrigin ?? ([0, 0, 0] as Vec3);
      try {
        const solid = replayFeatures(obj.base, features);
        if (splitAfterReplay(obj.base, solid)) {
          set({
            notice: {
              kind: 'error',
              text: 'This amount would break the model apart: a later feature starts on a face that would no longer be there. Change the last feature, or remove the later ones first.',
            },
          });
          return;
        }
        replaceWorld(obj.id, solid.translate(origin), { base: obj.base, features, origin });
        set({ notice: { kind: 'info', text: 'Updated the feature.' } });
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : 'The feature could not be changed.' } });
      }
    },

    removeDirectFeature: (objectId, featureId) => {
      const st = get();
      const obj = st.objects.find((o) => o.id === objectId);
      if (!obj || !obj.base || !obj.features?.length) return;
      const remaining = obj.features.filter((f) => f.id !== featureId);
      const origin: Vec3 = obj.featureOrigin ?? ([0, 0, 0] as Vec3);
      const baseSolid = obj.base;
      try {
        if (remaining.length === 0) {
          set((s) =>
            editObjects(
              s,
              (o) =>
                o.id === objectId
                  ? { ...stripFeatureFields(o), manifold: baseSolid, position: origin, rotation: [0, 0, 0], scale: [1, 1, 1] }
                  : o,
              '',
              { notice: { kind: 'info', text: 'Removed the feature.' } },
            ),
          );
          return;
        }
        const solid = replayFeatures(baseSolid, remaining);
        if (splitAfterReplay(baseSolid, solid)) {
          set({
            notice: {
              kind: 'error',
              text: 'This feature cannot be removed: a later feature would break apart from the model. Remove the later features first.',
            },
          });
          return;
        }
        replaceWorld(objectId, solid.translate(origin), { base: baseSolid, features: remaining, origin });
        set({ notice: { kind: 'info', text: 'Removed the feature.' } });
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : 'The feature could not be removed.' } });
      }
    },

    setCutKeep: (keep) => set((st) => (st.tool?.kind === 'cut' ? { tool: { kind: 'cut', keep } } : {})),

    setSculptBrush: (brush) => {
      if (['grab', 'inflate', 'flatten', 'smooth', 'pinch'].includes(brush)) set({ sculptBrush: brush });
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

    remeshSculpt: () => {
      const st = get();
      const session = sculptSession;
      if (st.tool?.kind !== 'sculpt' || !session) return;
      const obj = st.objects.find((o) => o.id === session.objectId);
      if (!obj) return;
      try {
        const grid = sculptGridFromManifold(worldManifold(obj), st.sculptVoxel);
        const world = sculptManifoldFromGrid(grid);
        if (world.isEmpty()) throw new Error('Voxel remesh failed on this model.');
        session.grid = grid;
        session.lastPoint = null;
        set((cur) => ({
          ...staleSlice(cur),
          objects: sculptedObjects(cur.objects, obj.id, world),
          notice: { kind: 'info', text: `Voxel remesh done with a ${st.sculptVoxel} mm voxel size.` },
        }));
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : 'Voxel remesh failed on this model.' } });
      }
    },

    sculptPointer: (p: SculptPointer) => {
      const st = get();
      const session = sculptSession;
      if (st.tool?.kind !== 'sculpt' || !session || !st.objects.some((o) => o.id === session.objectId)) return;
      if (p.phase === 'end' || !p.point || !p.normal) {
        if (p.phase === 'end') {
          session.lastPoint = null;
          session.strokeOpen = false;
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
      const strokeStart = p.phase === 'start' && session.strokeOpen;
      if (strokeStart) session.strokeOpen = false;
      session.lastPoint = point;
      // Remember the grid before the first changed dab of a stroke, so one Undo removes that stroke only.
      const beforeGrid = session.strokeOpen ? null : session.grid.values.slice();
      if (!applyBrushDab(session.grid, dab)) return;
      const world = sculptManifoldFromGrid(session.grid);
      if (world.isEmpty()) return;
      if (beforeGrid) {
        const before = snapshotOf(st);
        const past = [...st.past, before];
        if (past.length > 60) past.shift();
        sculptGrids.set(before, beforeGrid);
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

    setPaintErase: (erase) =>
      set((st) => {
        const paintSupport = erase ? null : st.paintSupport;
        return st.tool?.kind === 'paint'
          ? {
              paintErase: erase,
              paintSupport,
              tool: { kind: 'paint', erase, ...(paintSupport ? { support: paintSupport } : {}) },
            }
          : { paintErase: erase, ...(erase ? { paintSupport: null } : {}) };
      }),

    setPaintSupport: (mode) =>
      set((st) => {
        const paintErase = mode === null ? st.paintErase : false;
        return st.tool?.kind === 'paint'
          ? {
              paintSupport: mode,
              paintErase,
              tool: { kind: 'paint', erase: paintErase, ...(mode ? { support: mode } : {}) },
            }
          : { paintSupport: mode, paintErase };
      }),

    setSketchHeight: (v) => {
      if (Number.isFinite(v)) set({ sketchHeight: Math.max(0.2, Math.min(1000, v)) });
    },

    setDirectDist: (v) => {
      if (Number.isFinite(v)) set({ directDist: v });
    },

    setDirectSize: (v) => {
      if (Number.isFinite(v)) set({ directSize: Math.max(0.2, v) });
    },

    setDirectSegments: (v) => {
      if (Number.isFinite(v)) set({ directSegments: Math.min(32, Math.max(1, Math.round(v))) });
    },

    setDirectAngle: (v) => {
      if (Number.isFinite(v)) set({ directAngle: Math.min(85, Math.max(5, Math.round(v))) });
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
    }
  };
}
