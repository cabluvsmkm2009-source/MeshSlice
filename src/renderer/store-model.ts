// Store actions for model transforms, paint, copy, arrange and simple shape edits.
import { Euler, Quaternion, Vector3 } from 'three';
import type { Manifold } from 'manifold-3d';
import {
  type Vec3,
} from '../core/types';
import { changePaint, changeSupportPaint, normalizeHex, triangleKey, type SupportPaintMode } from '../core/paint';
import { trianglesOfManifold } from '../core/direct';
import { analyzeMesh, meshProblemParts, solidFromTriangles } from '../core/repair';
import { chooseOrientation, preflightMesh, type PreflightIssue, type PreflightReport } from '../core/preflight';
import { cleanRotation, reflectFeature, repairSummary, replayFeatures, uniformScale } from './store-helpers';
import { JOINT_STYLES, splitToFitBed, type BedSplitResult } from '../core/split';
import {
  objectFromWorld,
  worldManifold,
  worldPaint,
  worldSupportPaint,
  worldTrianglePositions,
} from './scene';
import {
  PALETTE,
  uid,
  type AppState,
  type SceneObject,
} from './store-types';
import {
  staleSlice,
  moveFeatureOrigin,
} from './store-helpers';
import type { StoreApi } from './store-core';

export function createModelActions(c: StoreApi): Pick<AppState, 'updateTransform' | 'updateTransforms' | 'setPaintColor' | 'paintTriangles' | 'paintSupportTriangles' | 'clearPaint' | 'toggleVisible' | 'removeMany' | 'remove' | 'duplicateMany' | 'duplicate' | 'dropToBed' | 'centerOnPlate' | 'autoArrange' | 'smooth' | 'simplify' | 'repairMesh' | 'runPreflight' | 'autoOrient' | 'mirror' | 'pattern' | 'splitParts' | 'splitForBed'> {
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

    setPaintColor: (color) =>
      set((st) => ({ paintColor: normalizeHex(color) ?? st.paintColor })),

    paintTriangles: (id, tris, color, erase = false, stroke) =>
      set((st) => {
        const obj = st.objects.find((o) => o.id === id);
        if (!obj || obj.blocker || tris.length < 9 || tris.length % 9 !== 0) return {};
        for (let i = 0; i < tris.length; i++) if (!Number.isFinite(tris[i])) return {};
        const hex = normalizeHex(color);
        // Painting with the base color removes the paint from these triangles.
        const target = erase || !hex || hex === obj.color.toLowerCase() ? null : hex;
        const paint = changePaint(obj.paint, tris, target);
        if (paint === null) return {};
        return editObjects(
          st,
          (o) => {
            if (o.id !== id) return o;
            if (paint) return { ...o, paint };
            const { paint: _paint, ...rest } = o;
            return rest;
          },
          stroke === undefined ? '' : `paint:${id}:${stroke}`,
          {},
          stroke !== undefined,
        );
      }),

    paintSupportTriangles: (id, tris, mode, erase = false, stroke) =>
      set((st) => {
        const obj = st.objects.find((o) => o.id === id);
        if (!obj || obj.blocker || tris.length < 9 || tris.length % 9 !== 0) return {};
        if (mode !== ('enforce' as SupportPaintMode) && mode !== ('block' as SupportPaintMode)) return {};
        for (let i = 0; i < tris.length; i++) if (!Number.isFinite(tris[i])) return {};
        const target: SupportPaintMode | null = erase ? null : mode;
        const supportPaint = changeSupportPaint(obj.supportPaint, tris, target);
        if (supportPaint === null) return {};
        return editObjects(
          st,
          (o) => {
            if (o.id !== id) return o;
            if (supportPaint) return { ...o, supportPaint };
            const { supportPaint: _supportPaint, ...rest } = o;
            return rest;
          },
          stroke === undefined ? '' : `spaint:${id}:${stroke}`,
          {},
          stroke !== undefined,
        );
      }),

    clearPaint: (id) =>
      set((st) => {
        const obj = st.objects.find((o) => o.id === id);
        if (!obj || (!obj.paint?.length && !obj.supportPaint?.length)) return {};
        return editObjects(st, (o) => {
          if (o.id !== id) return o;
          const { paint: _paint, supportPaint: _supportPaint, ...rest } = o;
          return rest;
        });
      }),

    toggleVisible: (id) =>
      set((st) => editObjects(st, (o) => (o.id === id ? { ...o, visible: !o.visible } : o), `vis:${id}`)),

    removeMany: (ids) => {
      if (ids.length === 0) return;
      const removeSet = new Set(ids);
      set((st) => {
        const objects = st.objects.filter((o) => !removeSet.has(o.id));
        const selectedIds = st.selectedIds.filter((x) => !removeSet.has(x));
        const selectedId = selectedIds.length ? selectedIds[selectedIds.length - 1] : null;
        const removedSelected = st.selectedIds.some((x) => removeSet.has(x));
        if (objects.length === st.objects.length) return {};
        return {
          ...hist(st),
          ...staleSlice(st),
          objects,
          selectedIds,
          selectedId,
          tool: removedSelected ? null : st.tool,
          directSelection: st.directSelection && removeSet.has(st.directSelection.objectId) ? null : st.directSelection,
        };
      });
    },

    remove: (id) => get().removeMany([id]),

    duplicateMany: (ids) => {
      const st = get();
      const idSet = new Set(ids);
      const srcs = st.objects.filter((o) => idSet.has(o.id));
      if (srcs.length === 0) return;
      type Box = { minX: number; maxX: number; minY: number; maxY: number };
      const gap = 8;
      const margin = 8;
      const bedX = st.settings.bedX;
      const bedY = st.settings.bedY;
      const occupied: Box[] = st.objects.map((o) => {
        const bb = worldManifold(o).boundingBox();
        return { minX: bb.min[0], maxX: bb.max[0], minY: bb.min[1], maxY: bb.max[1] };
      });
      const hits = (a: Box, b: Box) =>
        a.minX < b.maxX - 1e-6 && a.maxX > b.minX + 1e-6 && a.minY < b.maxY - 1e-6 && a.maxY > b.minY + 1e-6;
      /** Place a copy next to its source: right on the same row, then the next row below, then other rows. */
      const spotFor = (src: SceneObject, w: number, d: number): { dx: number; dy: number } => {
        const sb = worldManifold(src).boundingBox();
        const scx = (sb.min[0] + sb.max[0]) / 2;
        const scy = (sb.min[1] + sb.max[1]) / 2;
        const xs = new Set<number>([sb.max[0] + gap + w / 2, margin + w / 2]);
        for (const o of occupied) xs.add(o.maxX + gap + w / 2);
        const xCandidates = [...xs, ...Array.from(xs, (x) => x + w + gap)];
        const ys = new Set<number>([scy, margin + d / 2, sb.max[1] + gap + d / 2]);
        for (const o of occupied) ys.add(o.maxY + gap + d / 2);
        const below = Array.from(ys)
          .filter((y) => y > scy + 1e-6)
          .sort((a, b) => a - b);
        const restY = Array.from(ys)
          .filter((y) => y < scy - 1e-6)
          .sort((a, b) => a - b);
        const yOrder = [scy, ...below, ...restY];
        const preferredX = sb.max[0] + gap + w / 2;
        const rightEdges = occupied
          .map((o) => o.maxX + gap + w / 2)
          .sort((a, b) => a - b);
        const xOrder = [...new Set([preferredX, ...rightEdges, ...Array.from(xCandidates).sort((a, b) => a - b)])];
        let best: { cx: number; cy: number } | null = null;
        for (const cy of yOrder) {
          if (cy - d / 2 < -1e-6 || cy + d / 2 > bedY + 1e-6) continue;
          for (const cx of xOrder) {
            if (cx - w / 2 < -1e-6 || cx + w / 2 > bedX + 1e-6) continue;
            const box = { minX: cx - w / 2, maxX: cx + w / 2, minY: cy - d / 2, maxY: cy + d / 2 };
            if (occupied.some((o) => hits(box, o))) continue;
            best = { cx, cy };
            break;
          }
          if (best) break;
        }
        if (!best) return { dx: 15, dy: 15 };
        return { dx: best.cx - scx, dy: best.cy - scy };
      };
      const copies: SceneObject[] = srcs.map((src) => {
        const bb = worldManifold(src).boundingBox();
        const w = bb.max[0] - bb.min[0];
        const d = bb.max[1] - bb.min[1];
        const { dx, dy } = spotFor(src, w, d);
        occupied.push({ minX: bb.min[0] + dx, maxX: bb.max[0] + dx, minY: bb.min[1] + dy, maxY: bb.max[1] + dy });
        return {
          ...moveFeatureOrigin(src, dx, dy, 0),
          id: uid(),
          name: `${src.name} copy`,
          manifold: src.manifold,
          position: [src.position[0] + dx, src.position[1] + dy, src.position[2]],
        };
      });
      const last = copies[copies.length - 1];
      set({
        ...hist(st),
        ...staleSlice(st),
        objects: [...st.objects, ...copies],
        selectedIds: copies.map((c) => c.id),
        selectedId: last.id,
        directSelection: null,
        notice: { kind: 'info', text: `Added ${copies.length} ${copies.length === 1 ? 'copy' : 'copies'}.` },
      });
    },

    duplicate: (id) => get().duplicateMany([id]),

    pattern: (opts) => {
      const st = get();
      const src = st.objects.find((o) => o.id === st.selectedId);
      if (!src || src.blocker) return;
      const count = Math.round(opts.count);
      if (!Number.isFinite(opts.count) || count < 2 || count > 50) {
        set({ notice: { kind: 'error', text: 'Enter a count of 2 to 50 items.' } });
        return;
      }
      const copies: SceneObject[] = [];
      if (opts.mode === 'linear') {
        const dx = opts.dx, dy = opts.dy, dz = opts.dz;
        if (![dx, dy, dz].every(Number.isFinite) || (dx === 0 && dy === 0 && dz === 0)) {
          set({ notice: { kind: 'error', text: 'Enter a spacing that is not zero.' } });
          return;
        }
        for (let i = 1; i < count; i++) {
          copies.push({
            ...moveFeatureOrigin(src, dx * i, dy * i, dz * i),
            id: uid(),
            name: `${src.name} ${i + 1}`,
            manifold: src.manifold,
            position: [src.position[0] + dx * i, src.position[1] + dy * i, src.position[2] + dz * i] as Vec3,
            rotation: [...src.rotation] as Vec3,
            scale: [...src.scale] as Vec3,
          });
        }
      } else {
        // Spacing is the angle between two copies. 360 / count fills a full circle.
        const step = opts.angle;
        if (!Number.isFinite(step) || step === 0 || Math.abs(step) > 360) {
          set({ notice: { kind: 'error', text: 'Enter a spacing angle from -360 to 360 degrees that is not zero.' } });
          return;
        }
        const cx = opts.cx ?? st.settings.bedX / 2;
        const cy = opts.cy ?? st.settings.bedY / 2;
        if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
          set({ notice: { kind: 'error', text: 'Enter a center point for the circular pattern.' } });
          return;
        }
        const baseQ = new Quaternion().setFromEuler(
          new Euler(src.rotation[0] * (Math.PI / 180), src.rotation[1] * (Math.PI / 180), src.rotation[2] * (Math.PI / 180), 'XYZ'),
        );
        for (let i = 1; i < count; i++) {
          const rad = (step * i) * (Math.PI / 180);
          const cos = Math.cos(rad);
          const sin = Math.sin(rad);
          const ox = src.position[0] - cx;
          const oy = src.position[1] - cy;
          const rx = cx + ox * cos - oy * sin;
          const ry = cy + ox * sin + oy * cos;
          const q = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), rad).multiply(baseQ);
          const e = new Euler().setFromQuaternion(q, 'XYZ');
          const rotation: Vec3 = [e.x * (180 / Math.PI), e.y * (180 / Math.PI), e.z * (180 / Math.PI)];
          // Feature picks are in the local frame, so a turned copy keeps the whole feature list.
          copies.push({
            ...src,
            id: uid(),
            name: `${src.name} ${i + 1}`,
            manifold: src.manifold,
            position: [rx, ry, src.position[2]] as Vec3,
            rotation,
            scale: [...src.scale] as Vec3,
          });
        }
      }
      const last = copies[copies.length - 1];
      set({
        ...hist(st),
        ...staleSlice(st),
        objects: [...st.objects, ...copies],
        selectedIds: copies.map((c) => c.id),
        selectedId: last.id,
        directSelection: null,
        notice: { kind: 'info', text: `Added ${copies.length} ${copies.length === 1 ? 'copy' : 'copies'}.` },
      });
    },

    splitParts: (id) => {
      const st = get();
      const obj = st.objects.find((o) => o.id === id);
      if (!obj || obj.blocker) return;
      let pieces: Manifold[];
      try {
        pieces = worldManifold(obj).decompose();
      } catch {
        set({ notice: { kind: 'error', text: 'Could not split this model.' } });
        return;
      }
      if (pieces.length <= 1) {
        set({ notice: { kind: 'info', text: 'This model is one piece. Nothing to split.' } });
        return;
      }
      const made = pieces.map((p, i) =>
        objectFromWorld(
          i === 0 ? obj.name : `${obj.name} ${i + 1}`,
          p,
          i === 0 ? obj.color : PALETTE[i % PALETTE.length],
          uid(),
        ) as SceneObject,
      );
      // Carry per-object data to the pieces. Paint follows the triangles each piece owns.
      const paintWorld = worldPaint(obj);
      const supportWorld = worldSupportPaint(obj);
      for (const piece of made) {
        piece.visible = obj.visible;
        if (obj.settings) piece.settings = { ...obj.settings };
        if (obj.heightRanges?.length) piece.heightRanges = obj.heightRanges.map((r) => ({ ...r }));
        if (paintWorld.length === 0 && supportWorld.length === 0) continue;
        const keys = new Set<string>();
        const wt = worldTrianglePositions(piece);
        for (let t = 0; t + 8 < wt.length; t += 9) keys.add(triangleKey(wt, t));
        const [cx, cy, cz] = piece.position;
        /** World triangles of a group that belong to this piece, moved into the piece's local space. */
        const localPart = (positions: Float32Array): Float32Array => {
          const out: number[] = [];
          for (let t = 0; t + 8 < positions.length; t += 9) {
            if (!keys.has(triangleKey(positions, t))) continue;
            for (let n = 0; n < 9; n += 3) {
              out.push(positions[t + n] - cx, positions[t + n + 1] - cy, positions[t + n + 2] - cz);
            }
          }
          return Float32Array.from(out);
        };
        const paint = paintWorld
          .map((g) => ({ color: g.color, positions: localPart(g.positions) }))
          .filter((g) => g.positions.length > 0);
        if (paint.length) piece.paint = paint;
        const supportPaint = supportWorld
          .map((g) => ({ mode: g.mode, positions: localPart(g.positions) }))
          .filter((g) => g.positions.length > 0);
        if (supportPaint.length) piece.supportPaint = supportPaint;
      }
      const objects = st.objects.flatMap((o) => (o.id === id ? made : [o]));
      set({
        ...hist(st),
        ...staleSlice(st),
        objects,
        selectedIds: made.map((m) => m.id),
        selectedId: made[made.length - 1].id,
        directSelection: null,
        notice: { kind: 'info', text: `Split into ${made.length} parts.` },
      });
    },

    splitForBed: (id, opts) => {
      const st = get();
      const obj = st.objects.find((o) => o.id === id);
      if (!obj || obj.blocker) return;
      const bed = st.settings;
      let res: BedSplitResult;
      try {
        res = splitToFitBed(worldManifold(obj), {
          bedX: bed.bedX,
          bedY: bed.bedY,
          bedZ: bed.bedZ,
          joint: opts.joint,
          gap: opts.gap,
          jointSize: opts.jointSize,
          cutPosition: opts.cutPosition,
        });
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : 'Could not split this model.' } });
        return;
      }
      if (res.fits) {
        const [sx, sy, sz] = res.size.map((n) => Math.round(n * 10) / 10);
        set({
          notice: {
            kind: 'info',
            text: `${obj.name} already fits the bed (${sx} × ${sy} × ${sz} mm for a ${bed.bedX} × ${bed.bedY} × ${bed.bedZ} mm bed). No split needed.`,
          },
        });
        return;
      }
      // Lay the parts out on the plate in rows, like Auto-arrange. A part is turned 90 degrees
      // when it then fits in the row, so tight plates pack better. The layout starts at the bed
      // edge (the same fit rule as checkPlate), so a tight plate is not flagged as full too soon.
      const gap = 8;
      const limitX = bed.bedX;
      const limitY = bed.bedY;
      let cursorX = 0;
      let cursorY = 0;
      let rowDepth = 0;
      let overflow = false;
      const made: SceneObject[] = res.pieces.map((piece, i) => {
        const color = i === 0 ? obj.color : PALETTE[i % PALETTE.length];
        const madeObj: SceneObject = objectFromWorld(`${obj.name} part ${i + 1}`, piece, color, uid());
        const bb = madeObj.manifold.boundingBox();
        const w = bb.max[0] - bb.min[0];
        const d = bb.max[1] - bb.min[1];
        let rotated = false;
        if (cursorX > 0 && cursorX + w > limitX + 1e-6) {
          if (cursorX + d <= limitX + 1e-6) rotated = true;
          else {
            cursorX = 0;
            cursorY += rowDepth + gap;
            rowDepth = 0;
          }
        }
        if (!rotated && cursorX + w > limitX + 1e-6 && cursorX + d <= limitX + 1e-6) rotated = true;
        const pw = rotated ? d : w;
        const pd = rotated ? w : d;
        if (cursorX + pw > limitX + 1e-6 || cursorY + pd > limitY + 1e-6) overflow = true;
        if (rotated) {
          madeObj.rotation = [0, 0, 90];
          madeObj.position = [cursorX + pw / 2, cursorY + pd / 2, 0];
        } else {
          madeObj.position = [cursorX + w / 2, cursorY + d / 2, 0];
        }
        cursorX += pw + gap;
        rowDepth = Math.max(rowDepth, pd);
        madeObj.visible = obj.visible;
        if (obj.settings) madeObj.settings = { ...obj.settings };
        if (obj.heightRanges?.length) madeObj.heightRanges = obj.heightRanges.map((r) => ({ ...r }));
        return madeObj;
      });
      const paintNote = obj.paint?.length || obj.supportPaint?.length ? ' Paint was removed from the parts.' : '';
      const axisNames = ['X', 'Y', 'Z'];
      const cutsText = res.cuts
        .map((n, a) => (n > 0 ? `${axisNames[a]} into ${n + 1}` : ''))
        .filter(Boolean)
        .join(', ');
      const jointWord =
        opts.joint === 'none'
          ? ''
          : opts.joint === 'pins'
            ? 'pins'
            : opts.joint === 'tabs'
              ? 'tabs'
              : `${(JOINT_STYLES.find((j) => j.id === opts.joint)?.label ?? opts.joint).toLowerCase()}s`;
      const jointText =
        opts.joint === 'none'
          ? 'flat cut faces'
          : res.joints > 0
            ? `${res.joints} ${jointWord}`
            : `${jointWord} did not fit on this model, so the parts have flat cut faces`;
      const objects = st.objects.flatMap((o) => (o.id === id ? made : [o]));
      set({
        ...hist(st),
        ...staleSlice(st),
        objects,
        selectedIds: made.map((m) => m.id),
        selectedId: made[made.length - 1].id,
        directSelection: null,
        notice: overflow
          ? {
              kind: 'info',
              text: `Split into ${made.length} parts (cut ${cutsText}) for the ${bed.bedX} × ${bed.bedY} × ${bed.bedZ} mm bed. Joints: ${jointText}. Each part fits the bed, but not all parts fit on this plate at the same time: move some to another plate or delete the rest.${paintNote}`,
            }
          : {
              kind: 'info',
              text: `Split into ${made.length} parts (cut ${cutsText}) for the ${bed.bedX} × ${bed.bedY} × ${bed.bedZ} mm bed. Joints: ${jointText}. Parts are arranged on the plate.${paintNote}`,
            },
      });
    },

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
      const next = st.objects.map((o) => {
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
        return {
          ...moveFeatureOrigin(o, dx, dy, dz),
          position: [o.position[0] + dx, o.position[1] + dy, o.position[2] + dz] as Vec3,
        };
      });
      set({
        ...hist(st),
        ...staleSlice(st),
        objects: next,
        notice: overflow ? { kind: 'error', text: 'Not all objects fit on the plate. Move them by hand or remove some.' } : null,
      });
    },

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

    repairMesh: (id) => {
      const obj = selectedObject();
      if (!obj || obj.id !== id || obj.blocker) return;
      const positions = trianglesOfManifold(worldManifold(obj));
      const report = analyzeMesh(positions);
      if (report.ok) {
        const pieces = `${report.shells} ${report.shells === 1 ? 'piece' : 'pieces'}`;
        set({
          notice: {
            kind: 'info',
            text: `${obj.name}: mesh is watertight (${report.triangles} triangles, ${pieces}). No repair needed.`,
          },
        });
        return;
      }
      const solid = solidFromTriangles(positions);
      if (!solid) {
        const parts = meshProblemParts(report);
        set({
          notice: {
            kind: 'error',
            text: `${obj.name}: cannot repair the mesh${parts.length ? ` (${parts.join(', ')})` : ''}. Try Simplify or a mesh repair tool for serious damage.`,
          },
        });
        return;
      }
      const summary = repairSummary(solid) || meshProblemParts(report).join(', ');
      replaceWorld(id, solid.manifold);
      set({ notice: { kind: 'info', text: `${obj.name}: mesh repaired — ${summary}.` } });
    },

    runPreflight: () => {
      const st = get();
      const issues: PreflightIssue[] = [];
      let triangles = 0;
      for (const obj of st.objects) {
        if (!obj.visible || obj.blocker) continue;
        const report = preflightMesh(
          worldTrianglePositions(obj),
          {
            lineWidth: st.settings.lineWidth,
            layerHeight: st.settings.layerHeight,
            supportOverhangAngle: st.settings.supportOverhangAngle,
            support: st.settings.support,
            gapFill: st.settings.gapFill,
            adhesion: st.settings.adhesion,
            brimWidth: st.settings.brimWidth,
          },
          obj.id,
          obj.name,
        );
        triangles += report.triangles;
        issues.push(...report.issues);
      }
      const preflight: PreflightReport = {
        ok: issues.length === 0,
        issueCount: issues.reduce((sum, issue) => sum + issue.count, 0),
        issues,
        triangles,
      };
      set({
        preflight,
        preflightMarkers: issues.flatMap((issue) =>
          issue.points.map((point) => ({ kind: issue.kind, point: [point[0], point[1], point[2]] as Vec3 })),
        ),
      });
    },

    autoOrient: (id) => {
      const st = get();
      const obj = st.objects.find((o) => o.id === id);
      if (!obj || obj.blocker) return;
      const choice = chooseOrientation(worldTrianglePositions(obj), st.settings.supportOverhangAngle);
      if (!choice) {
        set({ notice: { kind: 'error', text: 'Could not find a face to rest the model on.' } });
        return;
      }
      // layFlat turns the chosen world face down and drops the model to the bed.
      get().layFlat(id, choice.normal);
      set({
        notice: {
          kind: 'info',
          text: `${obj.name}: turned to the face with the least overhang (${Math.round(choice.overhangArea)} mm² above the bed).`,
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
            const q = new Quaternion().setFromEuler(
              new Euler(obj.rotation[0] * (Math.PI / 180), obj.rotation[1] * (Math.PI / 180), obj.rotation[2] * (Math.PI / 180), 'XYZ'),
            ).invert();
            const v = new Vector3(axisVec[0], axisVec[1], axisVec[2]).applyQuaternion(q);
            nLocal = [v.x, v.y, v.z];
          }
          const bb = obj.manifold.boundingBox();
          const localC: Vec3 = [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, (bb.min[2] + bb.max[2]) / 2];
          const base = obj.base
            .translate([-localC[0], -localC[1], -localC[2]])
            .mirror(nLocal)
            .translate(localC);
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
      const mirrored = world
        .translate([-cx, -cy, -cz])
        .mirror(n)
        .translate([cx, cy, cz]);
      replaceWorld(id, mirrored);
    }
  };
}
