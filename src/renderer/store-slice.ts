// Store actions for slicing and preview controls.
import { orcaLayerProfile, planLayers, slice, type SliceStats } from '../core/slicer';
import { compareSlices } from '../core/compare';
import { externalStats, summarizeGcode } from '../core/gcodeFile';
import { readOrcaBase } from '../core/orcaCatalog';
import type { PrintSettings } from '../core/types';
import { parseGcode, shiftPreview, type ParsedGcode } from '../core/parseGcode';
import { getPrintTimeline, layerAtTime, layerStartTime, pickSimSpeed } from '../core/simulate';
import { manifoldPositions, manifoldsToBinarySTL } from '../core/stl';
import { checkPlate, filamentColors, thinWallWarnings } from '../core/plate';
import type { Manifold } from 'manifold-3d';
import { trianglesOfManifold } from '../core/direct';
import { analyzeMesh, meshIssueText, type MeshReport } from '../core/repair';
import { postProcessGcode } from '../core/gcode-post';
import { resinJobFileName, resinSummary, sliceResin } from '../core/resin';
import { sliceInWorker, WORKER_UNAVAILABLE } from './slice-client';
import {
  worldFuzzyPaint,
  worldManifold,
  worldPaint,
  worldSeamPaint,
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
  | 'setShowSeams'
  | 'runSliceCompare'
  | 'openGcodeFile'
  | 'compareGcodeFiles'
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
          seamPaint: worldSeamPaint(o),
          fuzzyPaint: worldFuzzyPaint(o),
          ...(o.negative ? { negative: true } : {}),
          ...(o.modifier ? { modifier: true } : {}),
          ...(o.hostId ? { hostId: o.hostId } : {}),
        }));
        const blockers = visible.filter((o) => o.blocker).map((o) => worldManifold(o));
        const printable = objs.filter((o) => !o.negative && !o.modifier);
        if (printable.length === 0) throw new Error('The plate is empty. Add or import a model first.');
        const settings = get().settings;
        const issues = checkPlate(printable, settings.bedX, settings.bedY, settings.bedZ);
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

    openGcodeFile: async () => {
      try {
        const files = await window.api.openGcode();
        if (!files || files.length === 0) return;
        const file = files[0];
        const text = new TextDecoder().decode(file.data);
        const settings = get().settings;
        const sum = summarizeGcode(file.name, text, settings.filamentDiameter);
        if (sum.segments === 0) throw new Error(`${file.name} has no extrusion moves to preview.`);
        const area = Math.PI * Math.pow(Math.max(0.5, settings.filamentDiameter) / 2, 2);
        set({
          gcode: text,
          preview: sum.parsed,
          sliceStats: {
            layers: sum.layers,
            filamentMm: sum.filamentMm,
            filamentCm3: (sum.filamentMm * area) / 1000,
            timeSec: sum.timeSec ?? 0,
            extrudedMm: 0,
            travelMm: 0,
          },
          sliceSource: `G-code file: ${file.name}`,
          mode: 'preview',
          previewLayer: Math.max(0, sum.layers - 1),
          ...SIM_OFF,
          busy: false,
          busyText: '',
          notice: {
            kind: 'info',
            text: `${file.name}: ${sum.layers} layers, ${sum.segments} extrusion moves, ${(sum.filamentMm / 1000).toFixed(2)} m filament (${sum.grams.toFixed(1)} g). Shown in Preview; the plate models were not changed.`,
          },
        });
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : String(err) } });
      }
    },

    compareGcodeFiles: async () => {
      try {
        const files = await window.api.openGcode();
        if (!files || files.length < 2) {
          set({ notice: { kind: 'info', text: 'Pick two G-code files in the file dialog to compare them.' } });
          return;
        }
        const settings = get().settings;
        const dec = new TextDecoder();
        const left = summarizeGcode(files[0].name, dec.decode(files[0].data), settings.filamentDiameter);
        const right = summarizeGcode(files[1].name, dec.decode(files[1].data), settings.filamentDiameter);
        set({
          gcodeCompare: { left, right },
          notice: {
            kind: 'info',
            text: `Compared ${files[0].name} with ${files[1].name}.`,
          },
        });
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : String(err) } });
      }
    },

    sliceNow: async (engine) => {
      const st = get();
      if (st.busy) return;
      if ((engine ?? st.settings.engine) === 'orca' && !st.settings.externalPath && typeof window.api.slicerDownloads === 'function') {
        // The program may have been installed since the start.
        await get().loadSlicerDownloads();
        if (!get().settings.externalPath) {
          set({ setupOpen: true });
          return;
        }
      }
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
          seamPaint: worldSeamPaint(o),
          fuzzyPaint: worldFuzzyPaint(o),
          ...(o.negative ? { negative: true } : {}),
          ...(o.modifier ? { modifier: true } : {}),
          ...(o.hostId ? { hostId: o.hostId } : {}),
        }));
        const blockers = visible.filter((o) => o.blocker).map((o) => worldManifold(o));
        const printable = objs.filter((o) => !o.negative && !o.modifier);
        if (printable.length === 0) throw new Error('The plate is empty. Add or import a model first.');
        const settings = engine ? { ...get().settings, engine } : get().settings;

        // Plate fit check: inside the bed, and no two models overlap. Negative and modifier parts may overlap by design.
        const issues = checkPlate(printable, settings.bedX, settings.bedY, settings.bedZ);
        if (issues.length) throw new Error(issues.map((i) => i.text).join(' '));

        if (settings.printerType === 'resin') {
          const res = sliceResin(objs, settings, blockers);
          const fileName = resinJobFileName(settings.printerName || get().projectName || 'plate');
          set({
            resinJob: { fileName, zip: res.zip, manifest: res.manifest, stats: res.stats },
            preview: null,
            gcode: null,
            sliceStats: null,
            sliceSource: null,
            mode: 'model',
            ...SIM_OFF,
            busy: false,
            busyText: '',
            notice: {
              kind: 'info',
              text: `Resin job ready: ${resinSummary(res.stats)}. Open Resin and click Save resin job (.zip).`,
            },
          });
          return;
        }

        let gcode: string;
        let stats: SliceStats | null = null;
        let source = 'Built-in';
        let warnings: string[] = [];
        let origin: [number, number] = [0, 0];
        // Models above the bed: OrcaSlicer lowers them onto it.
        const lowered: string[] = [];
        const sentColors = filamentColors(printable, settings.objectColors);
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
              ...(o.seamPaint ? { seamPaint: new Float32Array(o.seamPaint) } : {}),
              ...(o.fuzzyPaint ? { fuzzyPaint: new Float32Array(o.fuzzyPaint) } : {}),
              negative: o.negative,
              modifier: o.modifier,
              ...(o.hostId ? { hostId: o.hostId } : {}),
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
          const orcaLayers = settings.adaptiveLayers || (settings.variableLayerHeight && settings.layerHeightBands.length > 0);
          const onBed = printable.map((o) => {
            const z = o.manifold.boundingBox().min[2];
            if (z <= 0.01) return o;
            lowered.push(o.name);
            return { ...o, manifold: o.manifold.translate([0, 0, -z]) };
          });
          const topZ = Math.max(...onBed.map((o) => o.manifold.boundingBox().max[2]));
          const plan = settings.engine === 'orca' && orcaLayers ? planLayers(topZ, settings, onBed) : null;
          const orcaExtras = (o: (typeof objs)[number]) => {
            const bb = o.manifold.boundingBox();
            const parts = objs
              .filter((p) => (p.negative || p.modifier) && (!p.hostId || p.hostId === o.id))
              .map((p) => ({
                kind: p.negative ? ('negative' as const) : ('modifier' as const),
                name: p.name,
                stl: manifoldsToBinarySTL([p.manifold]),
                settings: p.settings,
              }));
            return {
              ...(o.seamPaint ? { seamPaint: o.seamPaint } : {}),
              ...(o.fuzzyPaint ? { fuzzyPaint: o.fuzzyPaint } : {}),
              ...(parts.length ? { parts } : {}),
              ...(o.heightRanges?.length ? { heightRanges: o.heightRanges } : {}),
              ...(plan ? { layerProfile: orcaLayerProfile(plan, bb.max[2] - bb.min[2]) } : {}),
            };
          };
          const objects = printable.map((o, i) => ({
            name: o.name,
            stl: manifoldsToBinarySTL([o.manifold]),
            settings: o.settings,
            color: sentColors[i],
            paint: o.paint,
            supportPaint: o.supportPaint,
            ...(settings.engine === 'orca' ? orcaExtras(o) : {}),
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
          warnings = resp.warnings ?? [];
          origin = resp.origin ?? [0, 0];
          source = settings.engine === 'orca' ? 'OrcaSlicer' : 'PrusaSlicer';
        }
        // Post-processing runs on every engine: layer change commands and the pause at Z.
        gcode = postProcessGcode(gcode, settings);
        const parsed = parseGcode(gcode);
        if (parsed.segCount === 0) throw new Error('The slicer output has no extrusion moves.');
        shiftPreview(parsed, -origin[0], -origin[1]);
        if (!stats) stats = externalStats(gcode, parsed, settings.filamentDiameter);
        const notes: string[] = [...warnings];
        const plateColorSet = new Set<string>();
        const bedCorner = readOrcaBase(settings.orcaBase)?.origin ?? [0, 0];
        if (settings.engine === 'builtin' && settings.orcaMachine && (bedCorner[0] || bedCorner[1])) {
          notes.push(`${settings.orcaMachine} counts from the middle of its bed. Use this quick preview to look only, and slice with OrcaSlicer to print.`);
        }
        if (settings.engine !== 'builtin') {
          if (settings.engine === 'orca' && lowered.length) {
            notes.push(`${lowered.join(', ')} ${lowered.length === 1 ? 'is' : 'are'} above the bed. OrcaSlicer prints ${lowered.length === 1 ? 'it' : 'them'} on the bed.`);
          }
          if (sentColors.some((color, i) => color !== printable[i].color)) {
            notes.push('Models without paint print in one filament. To print each model in its own color, turn on Print model colors under Slicing engine.');
          }
          printable.forEach((o, i) => {
            plateColorSet.add(sentColors[i].toLowerCase());
            for (const g of o.paint ?? []) plateColorSet.add(g.color.toLowerCase());
          });
          if (plateColorSet.size > 1) {
            notes.push(
              'Each color goes to the external slicer as one filament per color (tool changes T0, T1, ...). The printer needs several extruders or a tool-change macro.',
            );
          }
        }
        if (settings.engine === 'prusaslicer' && settings.adaptiveLayers) {
          notes.push(
            `Adaptive layers are approximated for ${source}: it prints one layer height, the lowest adaptive height (${Math.max(0.04, Math.min(settings.layerHeight, settings.minLayerHeight))} mm). Use variable layer height in ${source} for per-layer changes.`,
          );
        }
        const variableOn = settings.variableLayerHeight && settings.layerHeightBands.length > 0;
        const rangeOn = objs.some((o) => (o.heightRanges?.length ?? 0) > 0);
        if (settings.engine === 'prusaslicer' && (variableOn || rangeOn)) {
          notes.push(
            `Variable layer height bands are approximated for ${source} with the lowest band layer height and layer height limits. Height range modifiers stay with the Built-in engine.`,
          );
        }
        if (settings.engine !== 'builtin') {
          const lost: string[] = [];
          if (settings.ironing) lost.push('ironing');
          if (settings.monotonicTop) lost.push('monotonic top fill');
          if (settings.fuzzySkin) lost.push('fuzzy skin');
          if (objs.some((o) => o.seamPaint?.length || o.fuzzyPaint?.length)) lost.push('seam and fuzzy paint');
          if (objs.some((o) => o.negative || o.modifier)) lost.push('negative and modifier parts');
          if (settings.engine === 'prusaslicer' && lost.length) {
            notes.push(
              `${lost.join(', ')} work${lost.length === 1 ? 's' : ''} with the Built-in engine only and did not transfer to ${source}. Check ${lost.length === 1 ? 'it' : 'them'} in ${source} if you need ${lost.length === 1 ? 'it' : 'them'}.`,
            );
          }
          if (plateColorSet.size > 1) {
            notes.push(
              'Per-extruder temperature, flow and retraction lengths are sent to the external profiles. Purge and ooze control depend on the printer preset in the external slicer. IDEX, IQEX and belt printers are not configured by MeshSlice.',
            );
          }
        }
        // Thin-wall warning: never blocks the slice.
        notes.push(...thinWallWarnings(objs, settings));
        const externalNote = notes.length ? { kind: 'info' as const, text: notes.join(' ') } : null;
        set({
          gcode,
          resinJob: null,
          preview: parsed,
          sliceStats: stats,
          sliceSource: source,
          sliceWarnings: warnings,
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
    setShowSeams: (showSeams) => set({ showSeams }),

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
