// Store actions to copy, repeat and remove models.
import { Euler, Quaternion, Vector3 } from 'three';
import type { Vec3 } from '../core/types';
import { worldManifold } from './scene';
import { uid, type AppState, type SceneObject } from './store-types';
import { staleSlice, moveFeatureOrigin } from './store-helpers';
import type { StoreApi } from './store-core';

export function createCopyActions(c: StoreApi): Pick<AppState, 'removeMany' | 'remove' | 'duplicateMany' | 'duplicate' | 'pattern'> {
  const { set, get, hist } = c;

  return {
    removeMany: (ids) => {
      if (ids.length === 0) return;
      const removeSet = new Set(ids);
      set((st) => {
        const objects = st.objects.filter((o) => !removeSet.has(o.id));
        const selectedIds = st.selectedIds.filter((x) => !removeSet.has(x));
        const selectedId = selectedIds.length ? selectedIds[selectedIds.length - 1] : null;
        const removedSelected = st.selectedIds.some((x) => removeSet.has(x));
        if (objects.length === st.objects.length) return {};
        // Roles whose host was removed go to the first remaining printed model.
        const liveIds = new Set(objects.map((o) => o.id));
        const firstPrinted = objects.find((o) => !o.blocker && !o.negative && !o.modifier)?.id;
        const linked = objects.map((o) => {
          if ((!o.negative && !o.modifier) || !o.hostId || liveIds.has(o.hostId)) return o;
          if (firstPrinted) return { ...o, hostId: firstPrinted };
          const { hostId: _host, ...rest } = o;
          return rest;
        });
        return {
          ...hist(st),
          ...staleSlice(st),
          objects: linked,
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
      const hits = (a: Box, b: Box) => a.minX < b.maxX - 1e-6 && a.maxX > b.minX + 1e-6 && a.minY < b.maxY - 1e-6 && a.maxY > b.minY + 1e-6;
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
        const rightEdges = occupied.map((o) => o.maxX + gap + w / 2).sort((a, b) => a - b);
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
        const dx = opts.dx,
          dy = opts.dy,
          dz = opts.dz;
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
          const rad = step * i * (Math.PI / 180);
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
  };
}
