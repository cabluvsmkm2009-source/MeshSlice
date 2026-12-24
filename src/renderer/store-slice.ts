// Store actions for slicing and preview controls.
import { slice, type SliceStats } from '../core/slicer';
import { parseGcode } from '../core/parseGcode';
import { manifoldPositions, manifoldsToBinarySTL } from '../core/stl';
import { checkPlate, thinWallWarnings } from '../core/plate';
import { postProcessGcode } from '../core/gcode-post';
import { sliceInWorker, WORKER_UNAVAILABLE } from './slice-client';
import {
  worldManifold,
  worldPaint,
} from './scene';
import { type AppState } from './store-types';
import type { StoreApi } from './store-core';

export function createSliceActions(c: StoreApi): Pick<AppState, 'sliceNow' | 'setPreviewLayer' | 'setShowTravel'> {
  const { set, get } = c;
  return {
    sliceNow: async () => {
      const st = get();
      if (st.busy) return;
      set({ busy: true, busyText: '', notice: null });
      await new Promise((r) => setTimeout(r, 40));
      try {
        const visible = get().objects.filter((o) => o.visible);
        const modelObjects = visible.filter((o) => !o.blocker);
        const objs = modelObjects.map((o) => ({
          id: o.id,
          name: o.name,
          manifold: worldManifold(o),
          settings: o.settings,
          color: o.color,
          paint: worldPaint(o),
        }));
        const blockers = visible.filter((o) => o.blocker).map((o) => worldManifold(o));
        if (objs.length === 0) throw new Error('The plate is empty. Add or import a model first.');
        const settings = get().settings;

        // Plate fit check: inside the bed, and no two models overlap.
        const issues = checkPlate(objs, settings.bedX, settings.bedY, settings.bedZ);
        if (issues.length) throw new Error(issues.map((i) => i.text).join(' '));

        let gcode: string;
        let stats: SliceStats | null = null;
        let source = 'Built-in';
        if (settings.engine === 'builtin') {
          // Slice in a worker so the window stays responsive. Fall back to this thread if the worker cannot start.
          const job = {
            objects: objs.map((o) => ({
              id: o.id,
              name: o.name,
              settings: o.settings,
              color: o.color,
              // Copies: the worker takes ownership of these buffers. If the worker fails, the
              // fallback slice still needs the paint of this thread.
              paint: o.paint.map((g) => ({ color: g.color, positions: new Float32Array(g.positions) })),
              ...manifoldPositions(o.manifold),
            })),
            blockers: blockers.map((b) => manifoldPositions(b)),
            settings,
          };
          let res: { gcode: string; stats: SliceStats } | null = null;
          try {
            res = await sliceInWorker(job);
          } catch (err) {
            if (!(err instanceof Error && err.message === WORKER_UNAVAILABLE)) throw err;
          }
          if (!res) {
            const direct = slice(objs, settings, blockers);
            res = { gcode: direct.gcode, stats: direct.stats };
          }
          gcode = res.gcode;
          stats = res.stats;
        } else {
          // Objects stay in plate coordinates (0..bed). The external profiles set a
          // bed that starts at 0,0, and the slicers are told not to rearrange them.
          const objects = objs.map((o) => ({
            name: o.name,
            stl: manifoldsToBinarySTL([o.manifold]),
            settings: o.settings,
            color: o.color,
            paint: o.paint,
          }));
          const resp = await window.api.runSlicer({
            engine: settings.engine,
            path: settings.externalPath,
            objects,
            blockers: blockers.map((b) => manifoldsToBinarySTL([b])),
            settings,
          });
          if (!resp.ok || !resp.gcode) throw new Error(resp.error ?? 'The slicer failed without a message.');
          gcode = resp.gcode;
          source = settings.engine === 'orca' ? 'OrcaSlicer' : 'PrusaSlicer';
        }
        // Post-processing runs on every engine: layer change commands and the pause at Z.
        gcode = postProcessGcode(gcode, settings);
        const parsed = parseGcode(gcode);
        if (parsed.segCount === 0) throw new Error('The slicer output has no extrusion moves.');
        const notes: string[] = [];
        if (settings.engine !== 'builtin') {
          const plateColorSet = new Set<string>();
          for (const o of modelObjects) {
            plateColorSet.add(o.color.toLowerCase());
            for (const g of o.paint ?? []) plateColorSet.add(g.color.toLowerCase());
          }
          if (plateColorSet.size > 1) {
            notes.push(
              'Each color goes to the external slicer as one filament per color (tool changes T0, T1, ...). The printer needs several extruders or a tool-change macro.',
            );
          }
        }
        if (settings.engine !== 'builtin' && settings.adaptiveLayers) {
          notes.push('Adaptive layers work with the Built-in engine only. OrcaSlicer and PrusaSlicer print one layer height.');
        }
        // Thin-wall warning: never blocks the slice.
        notes.push(...thinWallWarnings(objs, settings));
        const externalNote = notes.length ? { kind: 'info' as const, text: notes.join(' ') } : null;
        set({
          gcode,
          preview: parsed,
          sliceStats: stats,
          sliceSource: source,
          mode: 'preview',
          previewLayer: parsed.layers.length - 1,
          busy: false,
          busyText: '',
          notice: externalNote,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        let text = message;
        if (message === 'The slicer output has no extrusion moves.') {
          // A part made only of walls thinner than the line width gives no lines: tell the user why.
          const thin = thinWallWarnings(
            get()
              .objects.filter((o) => o.visible && !o.blocker)
              .map((o) => ({ name: o.name, manifold: worldManifold(o) })),
            get().settings,
          );
          if (thin.length > 0) {
            text = `${thin.join(' ')} The slicer made no lines for this model: its walls are thinner than the line width.`;
          }
        }
        set({
          busy: false,
          busyText: '',
          notice: { kind: 'error', text },
        });
      }
    },

    setPreviewLayer: (previewLayer) => set({ previewLayer }),
    setShowTravel: (showTravel) => set({ showTravel })
  };
}
