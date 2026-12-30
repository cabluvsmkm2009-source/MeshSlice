// Store actions for tools: boolean and cut operands, lay flat, Face & edge, measure and sketch.
import { Euler, Quaternion, Vector3 } from 'three';
import type { Manifold, Mat4 } from 'manifold-3d';
import { getKernel } from '../core/kernel';
import { type Vec3 } from '../core/types';
import { coplanarFace, triangleKey } from '../core/paint';
import { curvedFacet, edgeChain, faceSummary, nearestSharpEdge, type SharpEdge } from '../core/direct';
import {
  clearSculptMask as clearGridMask,
  invertSculptMask as invertGridMask,
  mirrorDab,
  resampleSculptMask,
  sculptMaskedCount,
  SCULPT_MAX_CELLS,
} from '../core/sculpt';
import {
  basePrimitive,
  mat4For,
  objectFromWorld,
  transferPaintFromWorld,
  worldManifold,
  worldPaintData,
  worldTrianglePositions,
  sharpEdgesForObject,
} from './scene';
import { splitPlaneWithJoints } from '../core/split';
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
  type FlatFacePick,
  type Notice,
  type SceneObject,
  type CutKeep,
  type DirectEditOp,
  type SculptDetailLayer,
  type SculptPointer,
  type Snapshot,
} from './store-types';
import { staleSlice, stripFeatureFields, applyFeature, replayFeatures, newFeatureId, splitAfterReplay } from './store-helpers';
import { cadIsCurrent } from './cad-objects';
import type { StoreApi } from './store-core';

/** One captured detail layer: the grid difference that the layer adds to the base shape. */
interface SculptDetailState {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
  delta: Float32Array;
}

/** Live sculpt session: the voxel grid, layers and the model it belongs to. Null when sculpt is off. */
interface SculptSession {
  objectId: string;
  grid: SculptGrid;
  lastPoint: Vec3 | null;
  /** True from the first changed dab of a stroke until the pointer lifts. */
  strokeOpen: boolean;
  /** Grid values at the start of the session (or after the last remesh). */
  baseValues: Float32Array;
  /** Current shape minus the base and the visible detail layers. */
  working: Float32Array;
  layers: SculptDetailState[];
  /** Centre of the symmetry planes in plate coordinates. */
  symmetryCenter: Vec3;
}

let sculptSession: SculptSession | null = null;
let layerCounter = 0;

/** Recompute the working shape difference after a stroke or an undo. */
function syncSculptWorking(session: SculptSession): void {
  const { grid, baseValues, layers, working } = session;
  const visible = layers.filter((l) => l.visible);
  for (let i = 0; i < grid.values.length; i++) {
    let v = grid.values[i] - baseValues[i];
    for (const l of visible) v -= l.delta[i] * l.opacity;
    working[i] = v;
  }
}

/** Rebuild grid values from base + working + visible detail layers. */
function composeSculptGrid(session: SculptSession): void {
  const { grid, baseValues, layers, working } = session;
  const cap = 4 * grid.voxel;
  const visible = layers.filter((l) => l.visible);
  for (let i = 0; i < grid.values.length; i++) {
    let v = baseValues[i] + working[i];
    for (const l of visible) v += l.delta[i] * l.opacity;
    grid.values[i] = Math.max(-cap, Math.min(cap, v));
  }
}

/** Make a fresh session grid from a remeshed solid and keep any mask paint. */
function resetSculptBase(session: SculptSession, grid: SculptGrid, center: Vec3, keepMask: boolean): void {
  if (keepMask) resampleSculptMask(session.grid, grid);
  session.grid = grid;
  session.baseValues = grid.values.slice();
  session.working = new Float32Array(grid.values.length);
  session.layers = [];
  session.symmetryCenter = center;
  session.lastPoint = null;
  session.strokeOpen = false;
}

function bboxCenter(m: Manifold): Vec3 {
  const bb = m.boundingBox();
  return [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, (bb.min[2] + bb.max[2]) / 2];
}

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

/** Current sculpt layer list for the UI, or an empty list when sculpt is off. */
export function activeSculptLayers(): { id: string; name: string; visible: boolean; opacity: number }[] {
  return (sculptSession?.layers ?? []).map(({ id, name, visible, opacity }) => ({ id, name, visible, opacity }));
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
  if (!grid || grid.length !== session.grid.values.length) return false;
  session.grid.values.set(grid);
  // Undo steps do not carry layer data. Start a fresh base at the restored shape and drop the layer list.
  session.baseValues = session.grid.values.slice();
  session.working = new Float32Array(session.grid.values.length);
  session.layers = [];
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

/** Rotation and scale helpers to turn plate-space picks into object-local picks. */
function objectRotation(obj: { rotation: Vec3 }): Quaternion {
  return new Quaternion().setFromEuler(new Euler(obj.rotation[0] * DEG, obj.rotation[1] * DEG, obj.rotation[2] * DEG, 'XYZ'));
}

function localPoints(obj: SceneObject, pts: ArrayLike<number>): Float32Array {
  const inv = mat4For(obj).invert();
  const out = new Float32Array(pts.length);
  const v = new Vector3();
  for (let i = 0; i + 2 < pts.length; i += 3) {
    v.set(pts[i], pts[i + 1], pts[i + 2]).applyMatrix4(inv);
    out[i] = v.x;
    out[i + 1] = v.y;
    out[i + 2] = v.z;
  }
  return out;
}

/** Turn one plate-space edge into the object's local frame. */
function localEdge(obj: SceneObject, edge: SharpEdge): SharpEdge {
  const inv = mat4For(obj).invert();
  const qInv = objectRotation(obj).invert();
  const s = obj.scale;
  const pt = (p: Vec3): Vec3 => {
    const v = new Vector3(p[0], p[1], p[2]).applyMatrix4(inv);
    return [v.x, v.y, v.z];
  };
  const tangent = (d: Vec3): Vec3 => {
    const v = new Vector3(d[0], d[1], d[2]).applyQuaternion(qInv);
    const l = Math.hypot(v.x / s[0], v.y / s[1], v.z / s[2]);
    return l > 1e-12 ? [v.x / s[0] / l, v.y / s[1] / l, v.z / s[2] / l] : [0, 0, 0];
  };
  const normal = (d: Vec3): Vec3 => {
    const v = new Vector3(d[0], d[1], d[2]).applyQuaternion(qInv);
    const l = Math.hypot(v.x * s[0], v.y * s[1], v.z * s[2]);
    return l > 1e-12 ? [(v.x * s[0]) / l, (v.y * s[1]) / l, (v.z * s[2]) / l] : [0, 0, 0];
  };
  const a = pt(edge.a);
  const b = pt(edge.b);
  return {
    a,
    b,
    length: Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]),
    n1: normal(edge.n1),
    n2: normal(edge.n2),
    e1: tangent(edge.e1),
    e2: tangent(edge.e2),
    convex: edge.convex,
  };
}

/** Convert a world distance along a world normal into the local distance along the local normal. */
function localAmount(obj: SceneObject, worldNormal: Vec3, localNormal: Vec3, amount: number): number {
  const qInv = objectRotation(obj).invert();
  const v = new Vector3(worldNormal[0], worldNormal[1], worldNormal[2]).multiplyScalar(amount).applyQuaternion(qInv);
  const dx = v.x / obj.scale[0];
  const dy = v.y / obj.scale[1];
  const dz = v.z / obj.scale[2];
  return dx * localNormal[0] + dy * localNormal[1] + dz * localNormal[2];
}

function localPoint(obj: SceneObject, p: Vec3): Vec3 {
  const v = new Vector3(p[0], p[1], p[2]).applyMatrix4(mat4For(obj).invert());
  return [v.x, v.y, v.z];
}

/** Error text for a bad amount in a direct edit or a feature change. */
function amountError(kind: DirectFeature['kind']): string {
  if (kind === 'extrude') return 'Enter an extrude distance that is not zero. Positive goes out, negative goes in.';
  if (kind === 'round' || kind === 'vround') return 'Enter a radius greater than zero.';
  if (kind === 'hole') return 'Enter a hole diameter greater than 0.2 mm.';
  if (kind === 'replaceFace') return 'Enter a face offset or tilt that is not zero.';
  return 'Enter a chamfer size greater than zero.';
}

function featureAmountOk(f: DirectFeature, amount: number): boolean {
  if (!Number.isFinite(amount)) return false;
  if (f.kind === 'extrude') return Math.round(amount * 100) !== 0;
  if (f.kind === 'hole') return amount > 0.2;
  if (f.kind === 'replaceFace') return amount !== 0 || f.tiltX !== 0 || f.tiltY !== 0;
  return amount > 0;
}

function withFeatureAmount(f: DirectFeature, amount: number): DirectFeature {
  return { ...f, amount } as DirectFeature;
}

export function createToolsActions(
  c: StoreApi,
): Pick<
  AppState,
  | 'startTool'
  | 'cancelTool'
  | 'setPending'
  | 'applyTool'
  | 'layFlat'
  | 'pickDirect'
  | 'selectFaces'
  | 'selectEdges'
  | 'clearDirectSelection'
  | 'applyDirectEdit'
  | 'updateDirectFeature'
  | 'patchDirectFeature'
  | 'removeDirectFeature'
  | 'setCutKeep'
  | 'setCutJoint'
  | 'setCutGap'
  | 'setCutJointSize'
  | 'setPaintErase'
  | 'setPaintSupport'
  | 'setPaintFeature'
  | 'setPaintRadius'
  | 'setSketchHeight'
  | 'setDirectDist'
  | 'setDirectSize'
  | 'setDirectSegments'
  | 'setDirectAngle'
  | 'setFaceTiltX'
  | 'setFaceTiltY'
  | 'setHoleDiameter'
  | 'setHoleDepth'
  | 'setHoleThrough'
  | 'setVarRadiusStart'
  | 'setVarRadiusEnd'
  | 'setSculptBrush'
  | 'setSculptRadius'
  | 'setSculptStrength'
  | 'setSculptVoxel'
  | 'setSculptSymmetry'
  | 'setSculptDynamic'
  | 'captureSculptLayer'
  | 'setSculptLayerVisible'
  | 'setSculptLayerOpacity'
  | 'removeSculptLayer'
  | 'clearSculptMask'
  | 'invertSculptMask'
  | 'setBoxUv'
  | 'remeshSculpt'
  | 'sculptPointer'
  | 'addMeasurePoint'
  | 'clearMeasure'
  | 'addSketchPoint'
  | 'undoSketchPoint'
  | 'extrudeSketch'
> {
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
      if (tool.kind === 'select') {
        set({ tool, mode: 'model', notice: null, directSelection: null, selectMode: tool.mode });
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
          sculptSession = {
            objectId: target.id,
            grid,
            lastPoint: null,
            strokeOpen: false,
            baseValues: grid.values.slice(),
            working: new Float32Array(grid.values.length),
            layers: [],
            symmetryCenter: bboxCenter(remeshed),
          };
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
      if (
        tool.kind === 'layflat' ||
        tool.kind === 'measure' ||
        tool.kind === 'sketch' ||
        tool.kind === 'paint' ||
        tool.kind === 'direct' ||
        tool.kind === 'select'
      )
        return;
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
          other = basePrimitive(tool.shape).transform(Array.from(mat4For(st.pending).elements) as unknown as Mat4);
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
      const keep: CutKeep = tool.kind === 'cut' ? (tool.keep ?? 'both') : 'both';
      const q = new Quaternion().setFromEuler(
        new Euler(st.pending.rotation[0] * DEG, st.pending.rotation[1] * DEG, st.pending.rotation[2] * DEG, 'XYZ'),
      );
      const normal = new Vector3(0, 0, 1).applyQuaternion(q).normalize();
      const p = new Vector3(...st.pending.position);
      const offset = normal.dot(p);
      const wantJoint = keep === 'both' && st.cutJoint !== 'none' && !sel.negative && !sel.modifier;
      let posSide: Manifold;
      let negSide: Manifold;
      let dowels: Manifold[] = [];
      let joints = 0;
      if (wantJoint) {
        const cut = splitPlaneWithJoints(world, [normal.x, normal.y, normal.z], offset, {
          joint: st.cutJoint,
          gap: st.cutGap,
          jointSize: st.cutJointSize,
        });
        posSide = cut.pos;
        negSide = cut.neg;
        dowels = cut.dowels;
        joints = cut.joints;
      } else {
        [posSide, negSide] = world.splitByPlane([normal.x, normal.y, normal.z], offset);
      }
      // Rounding can leave a sliver when the plane lies on a face. Less than 0.001 mm³ is no part.
      const hasPos = posSide.volume() > 1e-3;
      const hasNeg = negSide.volume() > 1e-3;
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
      // Paint (color, support, seam and fuzzy skin) follows the triangles of each half.
      const sourcePaint = worldPaintData(sel);
      const makePiece = (name: string, side: Manifold, color: string, id: string): SceneObject => {
        const piece = objectFromWorld(name, side, color, id) as SceneObject;
        piece.visible = sel.visible;
        if (sel.settings) piece.settings = { ...sel.settings };
        if (sel.heightRanges?.length) piece.heightRanges = sel.heightRanges.map((r) => ({ ...r }));
        if (sel.negative) piece.negative = true;
        if (sel.modifier) piece.modifier = true;
        transferPaintFromWorld(piece, sourcePaint);
        return piece;
      };
      const others = st.objects.filter((o) => o.id !== sel.id);
      const newObjects: SceneObject[] = [...others];
      let newSelected: string | null = null;
      if (keepPos) {
        const a = makePiece(sel.name, posSide, sel.color, sel.id);
        newObjects.push(a);
        newSelected = a.id;
      }
      if (keepNeg) {
        const b = keepPos
          ? makePiece(`${sel.name} (B)`, negSide, PALETTE[newObjects.length % PALETTE.length], uid())
          : makePiece(sel.name, negSide, sel.color, sel.id);
        newObjects.push(b);
        if (!keepPos) newSelected = b.id;
      }
      for (let i = 0; i < dowels.length; i++) {
        const d = objectFromWorld(`${sel.name} dowel ${i + 1}`, dowels[i], '#94a3b8', uid()) as SceneObject;
        d.visible = sel.visible;
        newObjects.push(d);
      }
      let cutNotice: Notice | null = null;
      if (wantJoint) {
        cutNotice =
          joints > 0
            ? {
                kind: 'info',
                text: `Cut complete: ${joints} connector${joints === 1 ? '' : 's'} added${dowels.length ? ` and ${dowels.length} loose dowel${dowels.length === 1 ? '' : 's'}` : ''}.`,
              }
            : { kind: 'info', text: 'Cut complete. Connectors did not fit on this cut face, so the halves have flat faces.' };
      } else if (keep !== 'both' && st.cutJoint !== 'none' && !sel.negative && !sel.modifier) {
        cutNotice = { kind: 'info', text: 'Cut complete. Connectors need both halves: kept one side with a flat cut.' };
      }
      set({
        ...hist(st),
        ...staleSlice(st),
        objects: newObjects,
        selectedId: newSelected,
        selectedIds: newSelected ? [newSelected] : [],
        tool: null,
        notice: cutNotice,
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

    pickDirect: (objectId, faceIndex, point, preferEdge, additive = false) => {
      const st = get();
      if (!st.tool || (st.tool.kind !== 'direct' && st.tool.kind !== 'select')) return;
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
          const samePoint = (a: Vec3, b: Vec3) =>
            Math.abs(a[0] - b[0]) <= 1e-3 && Math.abs(a[1] - b[1]) <= 1e-3 && Math.abs(a[2] - b[2]) <= 1e-3;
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
          point: [point[0], point[1], point[2]],
          area: summary.area,
        },
        selectedId: obj.id,
        selectedIds: [obj.id],
        notice: null,
      });
    },

    selectFaces: (objectId, faceIndices, additive = false) => {
      const st = get();
      if (!st.tool || st.tool.kind !== 'select' || st.tool.mode !== 'faces') return;
      if (!objectId) {
        if (!additive) set({ directSelection: null });
        return;
      }
      const obj = st.objects.find((o) => o.id === objectId);
      if (!obj || obj.blocker || !obj.visible) {
        if (!additive) set({ directSelection: null });
        return;
      }
      const tris = worldTrianglePositions(obj);
      interface FaceGroup {
        normal: Vec3;
        tris: number[][];
        keys: Set<string>;
      }
      const groups: FaceGroup[] = [];
      const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const addFace = (normal: Vec3, src: ArrayLike<number>) => {
        let group = groups.find((g) => dot(g.normal, normal) > 0.999);
        if (!group) {
          group = { normal, tris: [], keys: new Set() };
          groups.push(group);
        }
        for (let o = 0; o + 8 < src.length; o += 9) {
          const t = [src[o], src[o + 1], src[o + 2], src[o + 3], src[o + 4], src[o + 5], src[o + 6], src[o + 7], src[o + 8]];
          const key = triangleKey(t);
          if (group.keys.has(key)) continue;
          group.keys.add(key);
          group.tris.push(t);
        }
      };
      // Shift-drag adds the new faces to the faces that are already picked on this object.
      if (additive && st.directSelection?.kind === 'face' && st.directSelection.objectId === objectId) {
        const old = st.directSelection.faces ?? [
          { faceTriangles: st.directSelection.faceTriangles, normal: st.directSelection.normal, area: st.directSelection.area },
        ];
        for (const face of old) addFace(face.normal, face.faceTriangles);
      }
      for (const faceIndex of faceIndices) {
        if (!Number.isInteger(faceIndex) || faceIndex < 0 || faceIndex * 9 + 8 >= tris.length) continue;
        if (curvedFacet(tris, faceIndex)) continue;
        const faces = coplanarFace(tris, faceIndex);
        if (faces.length === 0) continue;
        const flat = new Float32Array(faces.length * 9);
        faces.forEach((t, i) => flat.set(t, i * 9));
        const summary = faceSummary(flat);
        if (summary) addFace(summary.normal, flat);
      }
      const picked: FlatFacePick[] = [];
      for (const group of groups) {
        if (group.tris.length === 0) continue;
        const flat = new Float32Array(group.tris.length * 9);
        group.tris.forEach((t, i) => flat.set(t, i * 9));
        const summary = faceSummary(flat);
        picked.push({ faceTriangles: flat, normal: summary?.normal ?? group.normal, area: summary?.area ?? 0 });
      }
      if (picked.length === 0) {
        if (!additive) set({ directSelection: null });
        return;
      }
      const first = picked[0];
      const area = picked.reduce((sum, f) => sum + f.area, 0);
      // Use the centre of the first picked face as the default hole position.
      let px = 0;
      let py = 0;
      let pz = 0;
      let pn = 0;
      for (let i = 0; i + 2 < first.faceTriangles.length; i += 3) {
        px += first.faceTriangles[i];
        py += first.faceTriangles[i + 1];
        pz += first.faceTriangles[i + 2];
        pn++;
      }
      const firstPoint: Vec3 = pn > 0 ? [px / pn, py / pn, pz / pn] : [0, 0, 0];
      set({
        directSelection: {
          token: nextDirectToken(),
          objectId,
          objectName: obj.name,
          kind: 'face',
          faceTriangles: first.faceTriangles,
          normal: first.normal,
          point: firstPoint,
          area,
          ...(picked.length > 1 ? { faces: picked } : {}),
        },
        selectedId: obj.id,
        selectedIds: [obj.id],
        notice: null,
      });
    },

    selectEdges: (objectId, edges, additive = false) => {
      const st = get();
      if (!st.tool || st.tool.kind !== 'select' || st.tool.mode !== 'edges') return;
      if (!objectId) {
        if (!additive) set({ directSelection: null });
        return;
      }
      const obj = st.objects.find((o) => o.id === objectId);
      if (!obj || obj.blocker || !obj.visible) {
        if (!additive) set({ directSelection: null });
        return;
      }
      const samePoint = (a: Vec3, b: Vec3) =>
        Math.abs(a[0] - b[0]) <= 1e-3 && Math.abs(a[1] - b[1]) <= 1e-3 && Math.abs(a[2] - b[2]) <= 1e-3;
      const sameEdge = (a: SharpEdge, b: SharpEdge) =>
        (samePoint(a.a, b.a) && samePoint(a.b, b.b)) || (samePoint(a.a, b.b) && samePoint(a.b, b.a));
      const picked: SharpEdge[] = [];
      if (additive && st.directSelection?.kind === 'edge' && st.directSelection.objectId === objectId) {
        picked.push(...(st.directSelection.edges ?? [st.directSelection.edge]));
      }
      for (const edge of edges) {
        if (!picked.some((e) => sameEdge(e, edge))) picked.push(edge);
      }
      if (picked.length === 0) {
        if (!additive) set({ directSelection: null });
        return;
      }
      set({
        directSelection: {
          token: nextDirectToken(),
          objectId,
          objectName: obj.name,
          kind: 'edge',
          edge: picked[picked.length - 1],
          edges: picked,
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
      if (!st.tool || (st.tool.kind !== 'direct' && st.tool.kind !== 'select') || !sel) return;
      const obj = st.objects.find((o) => o.id === sel.objectId);
      if (!obj || obj.blocker) {
        set({ directSelection: null });
        return;
      }
      const faceOp = op === 'extrude' || op === 'replaceFace' || op === 'hole';
      if (faceOp !== (sel.kind === 'face')) {
        set({
          notice: {
            kind: 'error',
            text: faceOp ? 'Pick a face for this edit.' : 'Pick an edge to chamfer or round.',
          },
        });
        return;
      }
      const num = Math.round(amount * 100) / 100;
      const tx = Math.round(st.faceTiltX * 100) / 100;
      const ty = Math.round(st.faceTiltY * 100) / 100;
      const badAmount =
        !Number.isFinite(amount) ||
        (op === 'extrude' && num === 0) ||
        ((op === 'chamfer' || op === 'round' || op === 'vround') && num <= 0) ||
        (op === 'hole' && num <= 0.2) ||
        (op === 'replaceFace' && num === 0 && tx === 0 && ty === 0);
      if (badAmount) {
        set({ notice: { kind: 'error', text: amountError(op) } });
        return;
      }
      // On a CAD part these edits become exact steps of its history.
      if (cadIsCurrent(obj) && (op === 'chamfer' || op === 'round' || op === 'hole')) {
        void st.addCadStep(
          op === 'hole'
            ? {
                kind: 'hole',
                diameter: num,
                depth: Math.max(0.1, st.holeDepth),
                through: st.holeThrough,
                head: 'plain',
                headDiameter: num * 2,
                headDepth: num,
              }
            : { kind: op === 'round' ? 'round' : 'bevel', size: num },
        );
        return;
      }
      const segs = Math.round(st.directSegments);
      if ((op === 'round' || op === 'vround') && sel.kind === 'edge' && (!Number.isFinite(st.directSegments) || segs < 1 || segs > 32)) {
        set({ notice: { kind: 'error', text: 'Segments must be between 1 and 32.' } });
        return;
      }
      try {
        // Feature picks are kept in the object's local frame. Position, rotation and scale stay separate,
        // so a turn, resize or move keeps the whole feature list valid.
        const baseSolid = obj.base ?? obj.manifold;
        const current = obj.base && obj.features?.length ? replayFeatures(obj.base, obj.features) : baseSolid;
        const added: DirectFeature[] = [];
        let res: Manifold = current;
        const faceFor = (): { tris: Float32Array; normal: Vec3; point: Vec3; worldNormal: Vec3; worldPoint: Vec3 } => {
          if (sel.kind !== 'face') throw new Error('Pick a face for this edit.');
          const tris = localPoints(obj, sel.faceTriangles);
          const summary = faceSummary(tris);
          if (!summary) throw new Error('Could not read that face. Pick another face.');
          return {
            tris,
            normal: summary.normal,
            point: localPoint(obj, sel.point),
            worldNormal: sel.normal,
            worldPoint: sel.point,
          };
        };
        if (op === 'extrude') {
          if (sel.kind !== 'face') return;
          const flatFaces = sel.faces ?? [{ faceTriangles: sel.faceTriangles, normal: sel.normal, area: sel.area }];
          for (const face of flatFaces) {
            const tris = localPoints(obj, face.faceTriangles);
            const summary = faceSummary(tris);
            if (!summary) throw new Error('Could not read that face. Pick another face.');
            const local = localAmount(obj, face.normal, summary.normal, num);
            const localRounded = Math.round(local * 1e4) / 1e4;
            if (Math.abs(localRounded) < 1e-6) throw new Error('The face is too small for this edit. Use a larger distance.');
            const feature: DirectFeature = {
              id: newFeatureId(),
              kind: 'extrude',
              amount: localRounded,
              faceTriangles: tris,
              normal: summary.normal,
            };
            added.push(feature);
            res = applyFeature(res, feature);
          }
        } else if (op === 'replaceFace') {
          const f = faceFor();
          const local = localAmount(obj, f.worldNormal, f.normal, num);
          const feature: DirectFeature = {
            id: newFeatureId(),
            kind: 'replaceFace',
            amount: Math.round(local * 1e4) / 1e4,
            tiltX: tx,
            tiltY: ty,
            faceTriangles: f.tris,
            normal: f.normal,
          };
          added.push(feature);
          res = applyFeature(res, feature);
        } else if (op === 'hole') {
          const f = faceFor();
          const feature: DirectFeature = {
            id: newFeatureId(),
            kind: 'hole',
            amount: num,
            depth: Math.max(0.1, st.holeDepth),
            through: st.holeThrough,
            point: f.point,
            normal: f.normal,
          };
          added.push(feature);
          res = applyFeature(res, feature);
        } else {
          if (sel.kind !== 'edge') return;
          const chain = sel.edges ?? [sel.edge];
          const localEdges = chain.map((e) => localEdge(obj, e));
          let feature: DirectFeature;
          if (op === 'vround') {
            feature = {
              id: newFeatureId(),
              kind: 'vround',
              amount: num,
              startRadius: Math.max(0.1, st.varRadiusStart),
              edges: localEdges,
              segments: segs,
            };
          } else if (op === 'round') {
            feature = { id: newFeatureId(), kind: 'round', amount: num, edges: localEdges, segments: segs };
          } else {
            feature = { id: newFeatureId(), kind: 'chamfer', amount: num, edges: localEdges };
          }
          added.push(feature);
          res = applyFeature(res, feature);
        }
        const features = [...(obj.features ?? []), ...added];
        const edgeCount = sel.kind === 'edge' ? (sel.edges ?? [sel.edge]).length : 0;
        const count = op === 'extrude' ? (sel.kind === 'face' ? (sel.faces?.length ?? 1) : 1) : edgeCount || 1;
        const done =
          op === 'extrude'
            ? count > 1
              ? `Extruded ${count} faces by ${num} mm.`
              : `Extruded the face by ${num} mm.`
            : op === 'chamfer'
              ? count > 1
                ? `Chamfered ${count} edges by ${num} mm.`
                : `Chamfered the edge by ${num} mm.`
              : op === 'round'
                ? count > 1
                  ? `Rounded ${count} edges with radius ${num} mm.`
                  : `Rounded the edge with radius ${num} mm.`
                : op === 'vround'
                  ? `Variable rounded ${count} ${count === 1 ? 'edge' : 'edges'} from ${Math.max(0.1, st.varRadiusStart)} to ${num} mm.`
                  : op === 'replaceFace'
                    ? `Replaced the face (${num} mm offset, tilt ${tx}° / ${ty}°).`
                    : `Cut a ${st.holeThrough ? 'through' : `${Math.max(0.1, st.holeDepth)} mm deep`} hole of ${num} mm.`;
        set((cur) => ({
          ...hist(cur),
          ...staleSlice(cur),
          directSelection: null,
          objects: cur.objects.map((o) => {
            if (o.id !== obj.id) return o;
            const { paint: _paint, supportPaint: _supportPaint, ...rest } = o;
            return { ...rest, manifold: res, base: baseSolid, features, featureOrigin: [...o.position] as Vec3 };
          }),
          notice: { kind: 'info', text: done },
        }));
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
      const changed = withFeatureAmount(target, num);
      if (!featureAmountOk(changed, num)) {
        set({ notice: { kind: 'error', text: amountError(target.kind) } });
        return;
      }
      const features = obj.features.map((f) => (f.id === featureId ? changed : f));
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
        set((cur) => ({
          ...hist(cur),
          ...staleSlice(cur),
          directSelection: null,
          objects: cur.objects.map((o) => (o.id === obj.id ? { ...o, manifold: solid, features } : o)),
          notice: { kind: 'info', text: 'Updated the feature.' },
        }));
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : 'The feature could not be changed.' } });
      }
    },

    patchDirectFeature: (objectId, featureId, patch) => {
      const st = get();
      const obj = st.objects.find((o) => o.id === objectId);
      if (!obj || !obj.base || !obj.features?.length) return;
      const target = obj.features.find((f) => f.id === featureId);
      if (!target) return;
      let changed: DirectFeature = target;
      if (patch.amount !== undefined) {
        changed = { ...changed, amount: Math.round(patch.amount * 100) / 100 } as DirectFeature;
      }
      if (changed.kind === 'vround' && patch.startRadius !== undefined) {
        changed = { ...changed, startRadius: Math.round(patch.startRadius * 100) / 100 };
      }
      if (changed.kind === 'replaceFace') {
        if (patch.tiltX !== undefined) changed = { ...changed, tiltX: Math.round(patch.tiltX * 100) / 100 };
        if (patch.tiltY !== undefined) changed = { ...changed, tiltY: Math.round(patch.tiltY * 100) / 100 };
      }
      if (changed.kind === 'hole') {
        if (patch.depth !== undefined) changed = { ...changed, depth: Math.round(patch.depth * 100) / 100 };
        if (patch.through !== undefined) changed = { ...changed, through: patch.through };
      }
      let ok = featureAmountOk(changed, changed.amount);
      if (changed.kind === 'vround' && changed.startRadius <= 0) ok = false;
      if (changed.kind === 'replaceFace' && (Math.abs(changed.tiltX) >= 80 || Math.abs(changed.tiltY) >= 80)) ok = false;
      if (changed.kind === 'hole' && !changed.through && changed.depth <= 0) ok = false;
      if (!ok) {
        set({ notice: { kind: 'error', text: amountError(changed.kind) } });
        return;
      }
      const features = obj.features.map((f) => (f.id === featureId ? changed : f));
      try {
        const solid = replayFeatures(obj.base, features);
        if (splitAfterReplay(obj.base, solid)) {
          set({ notice: { kind: 'error', text: 'This change would break the model apart. Change a later feature first.' } });
          return;
        }
        set((cur) => ({
          ...hist(cur),
          ...staleSlice(cur),
          directSelection: null,
          objects: cur.objects.map((o) => (o.id === obj.id ? { ...o, manifold: solid, features } : o)),
          notice: { kind: 'info', text: 'Updated the feature.' },
        }));
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : 'The feature could not be changed.' } });
      }
    },

    removeDirectFeature: (objectId, featureId) => {
      const st = get();
      const obj = st.objects.find((o) => o.id === objectId);
      if (!obj || !obj.base || !obj.features?.length) return;
      const remaining = obj.features.filter((f) => f.id !== featureId);
      const baseSolid = obj.base;
      try {
        if (remaining.length === 0) {
          set((s) => ({
            ...hist(s),
            ...staleSlice(s),
            directSelection: null,
            objects: s.objects.map((o) => {
              if (o.id !== objectId) return o;
              return { ...stripFeatureFields(o), manifold: baseSolid };
            }),
            notice: { kind: 'info', text: 'Removed the feature.' },
          }));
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
        set((cur) => ({
          ...hist(cur),
          ...staleSlice(cur),
          directSelection: null,
          objects: cur.objects.map((o) => (o.id === objectId ? { ...o, manifold: solid, features: remaining } : o)),
          notice: { kind: 'info', text: 'Removed the feature.' },
        }));
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : 'The feature could not be removed.' } });
      }
    },

    setCutKeep: (keep) => set((st) => (st.tool?.kind === 'cut' ? { tool: { kind: 'cut', keep } } : {})),

    setCutJoint: (joint) => {
      if (['none', 'pins', 'tabs', 'plug', 'dowel', 'snap', 'dovetail'].includes(joint)) set({ cutJoint: joint });
    },

    setCutGap: (v) => {
      if (Number.isFinite(v)) set({ cutGap: Math.max(0, Math.min(2, Math.round(v * 100) / 100)) });
    },

    setCutJointSize: (v) => {
      if (Number.isFinite(v)) set({ cutJointSize: Math.max(2, Math.min(20, Math.round(v * 10) / 10)) });
    },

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

    captureSculptLayer: () => {
      const session = sculptSession;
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
      const session = sculptSession;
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
      const session = sculptSession;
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
      const session = sculptSession;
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

    clearSculptMask: () => {
      const session = sculptSession;
      if (!session) return;
      clearGridMask(session.grid);
      set({ sculptMasked: 0, notice: { kind: 'info', text: 'Cleared the sculpt mask.' } });
    },

    invertSculptMask: () => {
      const session = sculptSession;
      if (!session) return;
      invertGridMask(session.grid);
      set({ sculptMasked: sculptMaskedCount(session.grid), notice: { kind: 'info', text: 'Inverted the sculpt mask.' } });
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
      const session = sculptSession;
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
                    sculptGrids = new WeakMap();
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

    setFaceTiltX: (v) => {
      if (Number.isFinite(v)) set({ faceTiltX: Math.max(-75, Math.min(75, Math.round(v * 10) / 10)) });
    },

    setFaceTiltY: (v) => {
      if (Number.isFinite(v)) set({ faceTiltY: Math.max(-75, Math.min(75, Math.round(v * 10) / 10)) });
    },

    setHoleDiameter: (v) => {
      if (Number.isFinite(v)) set({ holeDiameter: Math.max(0.5, Math.min(500, Math.round(v * 10) / 10)) });
    },

    setHoleDepth: (v) => {
      if (Number.isFinite(v)) set({ holeDepth: Math.max(0.1, Math.min(1000, Math.round(v * 10) / 10)) });
    },

    setHoleThrough: (v) => set({ holeThrough: !!v }),

    setVarRadiusStart: (v) => {
      if (Number.isFinite(v)) set({ varRadiusStart: Math.max(0.1, Math.min(200, Math.round(v * 10) / 10)) });
    },

    setVarRadiusEnd: (v) => {
      if (Number.isFinite(v)) set({ varRadiusEnd: Math.max(0.1, Math.min(200, Math.round(v * 10) / 10)) });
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
