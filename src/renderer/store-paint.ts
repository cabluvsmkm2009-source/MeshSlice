import { changeMaskPaint, changePaint, changeSupportPaint, normalizeHex, type SupportPaintMode } from '../core/paint';
import type { AppState, SceneObject } from './store-types';
import type { StoreApi } from './store-core';

export function createPaintActions(
  c: StoreApi,
): Pick<
  AppState,
  'setPaintColor' | 'paintTriangles' | 'paintSupportTriangles' | 'clearPaint' | 'paintFeatureTriangles' | 'erasePaintTriangles'
> {
  const { set, editObjects } = c;

  return {
    setPaintColor: (color) => set((st) => ({ paintColor: normalizeHex(color) ?? st.paintColor })),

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
        if (!obj || (!obj.paint?.length && !obj.supportPaint?.length && !(obj.seamPaint?.length ?? 0) && !(obj.fuzzyPaint?.length ?? 0)))
          return {};
        return editObjects(st, (o) => {
          if (o.id !== id) return o;
          const { paint: _paint, supportPaint: _supportPaint, seamPaint: _seam, fuzzyPaint: _fuzzy, ...rest } = o;
          return rest;
        });
      }),

    paintFeatureTriangles: (id, tris, feature, erase = false, stroke) =>
      set((st) => {
        const obj = st.objects.find((o) => o.id === id);
        if (!obj || obj.blocker || (feature !== 'seam' && feature !== 'fuzzy')) return {};
        if (tris.length < 9 || tris.length % 9 !== 0) return {};
        for (let i = 0; i < tris.length; i++) if (!Number.isFinite(tris[i])) return {};
        const field: 'seamPaint' | 'fuzzyPaint' = feature === 'seam' ? 'seamPaint' : 'fuzzyPaint';
        const next = changeMaskPaint(obj[field], tris, !erase);
        if (next === null) return {};
        return editObjects(
          st,
          (o) => {
            if (o.id !== id) return o;
            if (next) return { ...o, [field]: next };
            const { seamPaint: _seam, fuzzyPaint: _fuzzy, ...rest } = o;
            return rest;
          },
          stroke === undefined ? '' : `f${field}:${id}:${stroke}`,
          {},
          stroke !== undefined,
        );
      }),

    erasePaintTriangles: (id, tris, stroke) =>
      set((st) => {
        const obj = st.objects.find((o) => o.id === id);
        if (!obj || obj.blocker || tris.length < 9 || tris.length % 9 !== 0) return {};
        for (let i = 0; i < tris.length; i++) if (!Number.isFinite(tris[i])) return {};
        const paint = obj.paint?.length ? changePaint(obj.paint, tris, null) : null;
        const support = obj.supportPaint?.length ? changeSupportPaint(obj.supportPaint, tris, null) : null;
        const seam = obj.seamPaint?.length ? changeMaskPaint(obj.seamPaint, tris, false) : null;
        const fuzzy = obj.fuzzyPaint?.length ? changeMaskPaint(obj.fuzzyPaint, tris, false) : null;
        if (paint === null && support === null && seam === null && fuzzy === null) return {};
        return editObjects(
          st,
          (o) => {
            if (o.id !== id) return o;
            const next: SceneObject = { ...o };
            if (paint !== null) {
              if (paint?.length) next.paint = paint;
              else delete next.paint;
            }
            if (support !== null) {
              if (support?.length) next.supportPaint = support;
              else delete next.supportPaint;
            }
            if (seam !== null) {
              if (seam?.length) next.seamPaint = seam;
              else delete next.seamPaint;
            }
            if (fuzzy !== null) {
              if (fuzzy?.length) next.fuzzyPaint = fuzzy;
              else delete next.fuzzyPaint;
            }
            return next;
          },
          stroke === undefined ? '' : `erase:${id}:${stroke}`,
          {},
          stroke !== undefined,
        );
      }),
  };
}
