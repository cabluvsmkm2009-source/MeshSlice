import type { Vec3 } from '../core/types';
import { cadIsCurrent, roundFaceAt } from './cad-objects';
import { coplanarFace, triangleKey } from '../core/paint';
import { curvedFacet, edgeChain, faceSummary, nearestSharpEdge, type SharpEdge } from '../core/direct';
import { worldTrianglePositions, sharpEdgesForObject } from './scene';
import type { AppState, FlatFacePick } from './store-types';
import type { StoreApi } from './store-core';

export function createDirectPickActions(
  c: StoreApi,
): Pick<
  AppState,
  | 'pickDirect'
  | 'selectFaces'
  | 'selectEdges'
  | 'clearDirectSelection'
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
> {
  const { set, get, nextDirectToken } = c;

  return {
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
        const token = nextDirectToken();
        const refuse = () =>
          set({
            directSelection: null,
            notice: { kind: 'error', text: 'Curved surfaces are not flat faces. Pick a flat face or a straight edge.' },
          });
        if (st.tool.kind !== 'direct' || !cadIsCurrent(obj)) return refuse();
        // A round face of a CAD part can take a thread.
        set({ directSelection: null, notice: null });
        void roundFaceAt(obj, point)
          .catch(() => null)
          .then((round) => {
            const cur = get();
            const same = cur.objects.find((o) => o.id === objectId) === obj;
            if (!same || cur.directSelection || cur.tool?.kind !== 'direct') return;
            if (!round) return refuse();
            set({
              directSelection: { token, objectId, objectName: obj.name, kind: 'round', ...round },
              selectedId: obj.id,
              selectedIds: [obj.id],
            });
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
      if (st.tool?.kind !== 'select' || st.tool.mode !== 'faces') return;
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
      if (st.tool?.kind !== 'select' || st.tool.mode !== 'edges') return;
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
  };
}
