// Store actions for the preview: layers, print simulation, and opening and comparing G-code files.
import type { SliceStats } from '../core/slicer';
import { compareSlices, type CompareResult, type CompareRow } from '../core/compare';
import { filamentGrams } from '../core/printInfo';
import { sanitizeSettings } from '../core/project';
import type { PrintSettings } from '../core/types';
import type { ParsedGcode } from '../core/parseGcode';
import { getPrintTimeline, layerAtTime, layerStartTime, SIM_START_SPEED } from '../core/simulate';
import { readGcode } from './gcode-client';
import { thinWalls } from './mesh-client';
import { plateSolids, printableSolids, sliceErrorText, sliceFixFor, slicePlate } from './slice-plate';
import { CANCELED_TEXT, startCancelable } from './slice-cancel';
import { SIM_OFF, type AppState, type SceneObject } from './store-types';
import type { StoreApi } from './store-core';

/** Time line of a preview scaled to the time estimate when there is one. */
function timelineOf(preview: ParsedGcode | null, stats: SliceStats | null) {
  return preview ? getPrintTimeline(preview, stats?.timeSec) : null;
}

/** One side of a comparison, from the program that also makes the print file. */
async function externalRow(label: string, objects: SceneObject[], settings: PrintSettings, signal: AbortSignal): Promise<CompareRow> {
  try {
    const res = await slicePlate(objects, settings, signal);
    return {
      label,
      settings,
      ok: true,
      stats: res.stats,
      grams: filamentGrams(res.gcode, res.stats, settings.filamentDiameter),
      gcodeBytes: res.gcode.length,
      segments: res.preview.segCount,
      warnings: [...res.warnings, ...(await thinWalls(plateSolids(objects).objs, settings).catch(() => []))],
    };
  } catch (err) {
    if (signal.aborted) throw err;
    const error = await sliceErrorText(err, objects, settings);
    return { label, settings, ok: false, error, stats: null, grams: null, gcodeBytes: 0, segments: 0, warnings: [] };
  }
}

export function createPreviewActions(
  c: StoreApi,
): Pick<
  AppState,
  | 'runSliceCompare'
  | 'openGcodeFile'
  | 'compareGcodeFiles'
  | 'setPreviewLayer'
  | 'toggleFeature'
  | 'setShowGhost'
  | 'setShowSeams'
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
      const signal = startCancelable();
      set({ busy: true, busyText: 'Comparing slices…', canCancelSlice: st.settings.engine !== 'builtin', notice: null });
      await new Promise((r) => setTimeout(r, 40));
      try {
        const { objects, settings } = get();
        const { objs, blockers } = plateSolids(objects);
        printableSolids(objs, settings);
        const result: CompareResult =
          settings.engine === 'builtin'
            ? compareSlices(objs, blockers, settings, patch, label)
            : {
                left: await externalRow('Current', objects, settings, signal),
                right: await externalRow(label, objects, sanitizeSettings({ ...settings, ...patch }), signal),
              };
        set({ sliceCompare: result, busy: false, busyText: '', canCancelSlice: false });
      } catch (err) {
        if (signal.aborted) {
          set({ busy: false, busyText: '', canCancelSlice: false, notice: { kind: 'info', text: CANCELED_TEXT } });
          return;
        }
        const text = err instanceof Error ? err.message : String(err);
        const fix = sliceFixFor(text);
        set({
          busy: false,
          busyText: '',
          canCancelSlice: false,
          notice: fix ? { kind: 'error', text, fix } : { kind: 'error', text },
        });
      }
    },

    openGcodeFile: async () => {
      try {
        const files = await window.api.openGcode();
        if (!files || files.length === 0) return;
        const file = files[0];
        const settings = get().settings;
        const { text, ...sum } = await readGcode({
          kind: 'summary',
          name: file.name,
          data: file.data,
          filamentDiameter: settings.filamentDiameter,
        });
        if (sum.segments === 0) throw new Error(`${file.name} has no extrusion moves to preview.`);
        const area = Math.PI * (Math.max(0.5, settings.filamentDiameter) / 2) ** 2;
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
        const [left, right] = await Promise.all(
          files.slice(0, 2).map(async (file) => {
            const { text: _text, ...sum } = await readGcode({
              kind: 'summary',
              name: file.name,
              data: file.data,
              filamentDiameter: settings.filamentDiameter,
            });
            return sum;
          }),
        );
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
        hiddenFeatures: st.hiddenFeatures.includes(f) ? st.hiddenFeatures.filter((x) => x !== f) : [...st.hiddenFeatures, f],
      })),

    setShowGhost: (showGhost) => set({ showGhost }),

    setShowSeams: (showSeams) => set({ showSeams }),

    startSimulation: () => {
      const st = get();
      if (!st.preview || st.preview.layers.length === 0) return;
      const tl = timelineOf(st.preview, st.sliceStats);
      if (!tl || tl.totalSec <= 0) return;
      set({
        simulating: true,
        simPlaying: true,
        simTime: 0,
        simTotal: tl.totalSec,
        // Every new simulation starts at 10×; the user can pick another speed while it runs.
        simSpeed: SIM_START_SPEED,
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

    setSimSpeed: (simSpeed) => set({ simSpeed: Math.max(0.1, Number.isFinite(simSpeed) ? simSpeed : SIM_START_SPEED) }),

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
    },
  };
}
