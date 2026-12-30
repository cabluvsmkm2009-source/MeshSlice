// Store actions for Face & edge: make an edit, and change or remove an earlier one.
import { Euler, Quaternion, Vector3 } from 'three';
import type { Manifold } from 'manifold-3d';
import type { Vec3 } from '../core/types';
import { faceSummary, type SharpEdge } from '../core/direct';
import { mat4For } from './scene';
import { DEG, type AppState, type DirectFeature, type SceneObject } from './store-types';
import { staleSlice, stripFeatureFields, applyFeature, replayFeatures, newFeatureId, splitAfterReplay } from './store-helpers';
import { cadIsCurrent } from './cad-objects';
import type { StoreApi } from './store-core';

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

export function createDirectEditActions(c: StoreApi): Pick<AppState, 'applyDirectEdit'> {
  const { set, get, hist } = c;

  return {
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
  };
}

export function createDirectStepActions(c: StoreApi): Pick<AppState, 'updateDirectFeature' | 'patchDirectFeature' | 'removeDirectFeature'> {
  const { set, get, hist } = c;

  return {
    updateDirectFeature: (objectId, featureId, amount) => {
      const st = get();
      const obj = st.objects.find((o) => o.id === objectId);
      if (!obj?.base || !obj.features?.length) return;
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
      if (!obj?.base || !obj.features?.length) return;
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
      if (!obj?.base || !obj.features?.length) return;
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
  };
}
