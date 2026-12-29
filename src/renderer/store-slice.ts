// Store actions for slicing and preview controls.
import { slice, type SliceStats } from '../core/slicer';
import { compareSlices } from '../core/compare';
import type { PrintSettings } from '../core/types';
import { parseGcode, type ParsedGcode } from '../core/parseGcode';
import { getPrintTimeline, layerAtTime, layerStartTime, pickSimSpeed } from '../core/simulate';
import { manifoldPositions, manifoldsToBinarySTL } from '../core/stl';
import { checkPlate, thinWallWarnings } from '../core/plate';
import type { Manifold } from 'manifold-3d';
import { trianglesOfManifold } from '../core/direct';
import { analyzeMesh, meshIssueText, type MeshReport } from '../core/repair';
import { postProcessGcode } from '../core/gcode-post';
import { sliceInWorker, WORKER_UNAVAILABLE } from './slice-client';
import {
  worldManifold,
  worldPaint,
  worldSupportPaint,
} from './scene';
import { SIM_OFF, type AppState } from './store-types';
import type { StoreApi } from './store-core';

/** Time line of a preview scaled to the time estimate when there is one. */
function timelineOf(preview: ParsedGcode | null, stats: SliceStats | null) {
  return preview ? getPrintTimeline(preview, stats?.timeSec) : null;
}

/** Watertight reports per local solid, so external engines do not re-check the mesh on every slice. */
const meshReportCache = new WeakMap<Manifold, MeshReport>();

export function createSliceActions(c: StoreApi): Pick<
  AppState,
  | 'sliceNow'
  | 'runSliceCompare'
  | 'setPreviewLayer'
  | 'toggleFeature'
  | 'setShowGhost'
  | 'startSimulation'
  | 'stopSimulation'
  | 'setSimPlaying'
  | 'setSimSpeed'
  | 'seekSimulation'
  | 'stepSimulation'
  | 'advanceSimulation'
> {
  const { set, get } = c;
  return {
    runSliceCompare: async (patch: Partial<PrintSettings>, label = 'Alternate') => {
      const st = get();
      if (st.busy) return;
      set({ busy: true, busyText: 'Comparing slices…', notice: null });
      await new Promise((r) => setTimeout(r, 40));
      try {
        const visible = get().objects.filter((o) => o.visible);
        const modelObjects = visible.filter((o) => !o.blocker);
        const objs = modelObjects.map((o) => ({
          id: o.id,
          name: o.name,
          manifold: worldManifold(o),
          settings: o.settings,
          heightRanges: o.heightRanges,
          color: o.color,
          paint: worldPaint(o),
          supportPaint: worldSupportPaint(o),
        }));
        const blockers = visible.filter((o) => o.blocker).map((o) => worldManifold(o));
        if (objs.length === 0) throw new Error('The plate is empty. Add or import a model first.');
        const settings = get().settings;
        const issues = checkPlate(objs, settings.bedX, settings.bedY, settings.bedZ);
        if (issues.length) throw new Error(issues.map((i) => i.text).join(' '));
        const result = compareSlices(objs, blockers, settings, patch, label);
        set({ sliceCompare: result, busy: false, busyText: '' });
      } catch (err) {
        set({
          busy: false,
          busyText: '',
          notice: { kind: 'error', text: err instanceof Error ? err.message : String(err) },
        });
      }
    },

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
          heightRanges: o.heightRanges,
          color: o.color,
          paint: worldPaint(o),
          supportPaint: worldSupportPaint(o),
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
              heightRanges: o.heightRanges,
              color: o.color,
              // Copies: the worker takes ownership of these buffers. If the worker fails, the
              // fallback slice still needs the paint of this thread.
              paint: o.paint.map((g) => ({ color: g.color, positions: new Float32Array(g.positions) })),
              supportPaint: o.supportPaint.map((g) => ({ mode: g.mode, positions: new Float32Array(g.positions) })),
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
          // The built-in engine checks watertight in slice() inside the worker. External
          // engines need the check here, with a report cached per local solid.
          const meshErrors: string[] = [];
          for (const o of modelObjects) {
            let report = meshReportCache.get(o.manifold);
            if (!report) {
              report = analyzeMesh(trianglesOfManifold(o.manifold));
              meshReportCache.set(o.manifold, report);
            }
            meshErrors.push(...meshIssueText(o.name, report));
          }
          if (meshErrors.length) throw new Error(meshErrors.join(' '));
          // Objects stay in plate coordinates (0..bed). The external profiles set a
          // bed that starts at 0,0, and the slicers are told not to rearrange them.
          const objects = objs.map((o) => ({
            name: o.name,
            stl: manifoldsToBinarySTL([o.manifold]),
            settings: o.settings,
            color: o.color,
            paint: o.paint,
            supportPaint: o.supportPaint,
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
        const variableOn = settings.variableLayerHeight && settings.layerHeightBands.length > 0;
        const rangeOn = objs.some((o) => (o.heightRanges?.length ?? 0) > 0);
        if (settings.engine !== 'builtin' && (variableOn || rangeOn)) {
          notes.push(
            'Variable layer height and height range modifiers work with the Built-in engine only. OrcaSlicer and PrusaSlicer print the plate layer height.',
          );
        }
        if (settings.engine !== 'builtin') {
          const lost: string[] = [];
          if (settings.primeTower) lost.push('prime tower');
          if (settings.ironing) lost.push('ironing');
          if (settings.monotonicTop) lost.push('monotonic top fill');
          if (settings.support && settings.supportStyle === 'tree') lost.push('tree support style');
          if (lost.length) {
            notes.push(
              `${lost.join(', ')} work${lost.length === 1 ? 's' : ''} with the Built-in engine only and did not transfer to ${source}. Check ${lost.length === 1 ? 'it' : 'them'} in ${source} if you need ${lost.length === 1 ? 'it' : 'them'}.`,
            );
          }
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
          ...SIM_OFF,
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

    setPreviewLayer: (previewLayer) => {
      const st = get();
      if (st.simulating && st.preview) {
        // During the simulation the layer slider jumps the simulated time to that layer.
        const tl = timelineOf(st.preview, st.sliceStats);
        const layer = Math.min(st.preview.layers.length - 1, Math.max(0, Math.round(previewLayer)));
        set({ previewLayer: layer, simTime: tl ? layerStartTime(tl, layer) : 0 });
        return;
      }
      set({ previewLayer });
    },
    toggleFeature: (f) =>
      set((st) => ({
        hiddenFeatures: st.hiddenFeatures.includes(f)
          ? st.hiddenFeatures.filter((x) => x !== f)
          : [...st.hiddenFeatures, f],
      })),
    setShowGhost: (showGhost) => set({ showGhost }),

    startSimulation: () => {
      const st = get();
      if (!st.preview || st.preview.layers.length === 0) return;
      const tl = timelineOf(st.preview, st.sliceStats);
      if (!tl || tl.totalSec <= 0) return;
      // Pick a speed that plays the whole print in about 15 to 30 seconds; the user can change it.
      const speed = pickSimSpeed(tl.totalSec);
      set({
        simulating: true,
        simPlaying: true,
        simTime: 0,
        simTotal: tl.totalSec,
        simSpeed: speed,
        previewLayer: 0,
      });
    },

    stopSimulation: () => {
      const st = get();
      const last = st.preview ? Math.max(0, st.preview.layers.length - 1) : 0;
      set({ ...SIM_OFF, previewLayer: last });
    },

    setSimPlaying: (simPlaying) => {
      const st = get();
      if (!st.simulating) return;
      // Play starts again from the beginning when the print already reached the end.
      if (simPlaying && st.simTotal > 0 && st.simTime >= st.simTotal) set({ simPlaying: true, simTime: 0, previewLayer: 0 });
      else set({ simPlaying });
    },

    setSimSpeed: (simSpeed) => set({ simSpeed: Math.max(0.1, Number.isFinite(simSpeed) ? simSpeed : 60) }),

    seekSimulation: (timeSec) => {
      const st = get();
      if (!st.simulating || !st.preview) return;
      const tl = timelineOf(st.preview, st.sliceStats);
      if (!tl) return;
      const t = Math.min(tl.totalSec, Math.max(0, Number.isFinite(timeSec) ? timeSec : 0));
      set({ simTime: t, previewLayer: layerAtTime(tl, st.preview, t) });
    },

    stepSimulation: (deltaSec) => {
      const st = get();
      if (!st.simulating) return;
      get().seekSimulation(st.simTime + (Number.isFinite(deltaSec) ? deltaSec : 0));
    },

    advanceSimulation: (dtSec) => {
      const st = get();
      if (!st.simulating || !st.simPlaying || !st.preview) return;
      const tl = timelineOf(st.preview, st.sliceStats);
      if (!tl) return;
      const dt = Number.isFinite(dtSec) ? Math.max(0, dtSec) : 0;
      const t = st.simTime + dt * Math.max(0.1, st.simSpeed);
      if (t >= tl.totalSec) {
        set({
          simTime: tl.totalSec,
          previewLayer: Math.max(0, st.preview.layers.length - 1),
          simPlaying: false,
        });
      } else {
        set({ simTime: t, previewLayer: layerAtTime(tl, st.preview, t) });
      }
    }
  };
}
