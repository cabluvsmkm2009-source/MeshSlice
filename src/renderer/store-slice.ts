// Store actions for slicing: the current plate, or every plate of the project.
import { filamentGrams, formatDuration } from '../core/printInfo';
import { stampMachine } from '../core/machineMatch';
import { allPrinterPresets } from '../core/presets';
import { resinSummary } from '../core/resin';
import { CANCELED_TEXT, cancelRunningSlice, startCancelable } from './slice-cancel';
import { staleSlice } from './store-helpers';
import { resinPlate, sliceErrorText, sliceFixFor, slicePlate, type SliceProgressInfo } from './slice-plate';
import { SIM_OFF, type AppState, type NoticeFix, type PlateRecord, type PlateSlice } from './store-types';
import type { StoreApi } from './store-core';

/** Every plate of the project in name order, the open one included. */
export function allPlates(st: Pick<AppState, 'otherPlates' | 'activePlateId' | 'activePlateName' | 'objects' | 'settings'>): PlateRecord[] {
  const open = { id: st.activePlateId, name: st.activePlateName, objects: st.objects, settings: st.settings };
  return [...st.otherPlates, open].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** The result of a plate, unless its models or settings changed after it was sliced. */
export function plateSliceOf(slices: AppState['plateSlices'], plate: PlateRecord): PlateSlice | null {
  const s = slices[plate.id];
  return s && s.objects === plate.objects && s.settings === plate.settings ? s : null;
}

/** Results that still fit their plate. The others only cost memory. */
export function freshSlices(st: AppState): AppState['plateSlices'] {
  const kept = allPlates(st).flatMap((p) => {
    const s = plateSliceOf(st.plateSlices, p);
    return s ? [[p.id, s] as const] : [];
  });
  return Object.fromEntries(kept);
}

/** The view of a finished plate: its preview, or its resin job. */
export function showSlice(s: PlateSlice): Partial<AppState> {
  return {
    gcode: s.gcode,
    resinJob: s.resinJob,
    preview: s.preview,
    sliceStats: s.stats,
    sliceSource: s.source,
    sliceWarnings: s.warnings,
    mode: s.preview ? 'preview' : 'model',
    previewLayer: s.preview ? s.preview.layers.length - 1 : 0,
    ...SIM_OFF,
  };
}

/** Name of the printer that a plate is sliced for. Empty when nothing names it. */
function machineOf(st: Pick<AppState, 'printerPreset' | 'userPrinterPresets'>, settings: PlateRecord['settings']): string {
  return settings.printerName || allPrinterPresets(st.userPrinterPresets).find((p) => p.id === st.printerPreset)?.label || '';
}

export function createSliceActions(c: StoreApi): Pick<AppState, 'sliceNow' | 'cancelSlice' | 'sliceAllPlates'> {
  const { set, get } = c;

  /** Open the setup window when a plate needs OrcaSlicer and it is not there yet. */
  const missingSlicer = async (plates: PlateRecord[]): Promise<boolean> => {
    const needs = () => plates.some((p) => p.settings.engine === 'orca' && p.settings.printerType !== 'resin' && !p.settings.externalPath);
    if (!needs() || typeof window.api.slicerDownloads !== 'function') return false;
    // The program may have been installed since the start.
    await get().loadSlicerDownloads();
    if (get().settings.externalPath) return false;
    set({ setupOpen: true });
    return true;
  };

  const runPlate = async (
    plate: PlateRecord,
    signal: AbortSignal,
    onProgress?: (progress: SliceProgressInfo) => void,
  ): Promise<PlateSlice & { notes: string[] }> => {
    // Another plate can be older than the slicer program of this computer.
    const settings = plate.settings.externalPath ? plate.settings : { ...plate.settings, externalPath: get().settings.externalPath };
    const base = { objects: plate.objects, settings: plate.settings };
    if (settings.printerType === 'resin') {
      onProgress?.({ fraction: 0, label: 'Making the resin job…' });
      const resinJob = resinPlate(plate.objects, settings, settings.printerName || get().projectName || 'plate');
      const notes = [`Resin job ready: ${resinSummary(resinJob.stats)}. Open Resin and click Save resin job (.zip).`];
      return { ...base, resinJob, gcode: null, preview: null, stats: null, source: null, warnings: [], grams: null, notes };
    }
    // Read before the slice: the printer can be changed while it runs, and the file is not for that one.
    const machine = machineOf(get(), settings);
    const res = await slicePlate(plate.objects, settings, signal, onProgress);
    const gcode = stampMachine(res.gcode, machine);
    return { ...base, ...res, gcode, resinJob: null, grams: filamentGrams(gcode, res.stats, settings.filamentDiameter) };
  };

  return {
    cancelSlice: cancelRunningSlice,

    sliceNow: async (engine) => {
      const st = get();
      if (st.busy) return;
      const settings = engine ? { ...st.settings, engine } : st.settings;
      const open = (): PlateRecord => ({ id: get().activePlateId, name: get().activePlateName, objects: get().objects, settings });
      if (await missingSlicer([open()])) return;
      const signal = startCancelable();
      // Resin layers are made in this window, which cannot react to a click meanwhile.
      const canCancelSlice = settings.printerType !== 'resin';
      set((cur) => ({
        busy: true,
        busyText: '',
        canCancelSlice,
        sliceProgress: { fraction: 0, label: 'Preparing the plate…' },
        notice: null,
        plateSlices: freshSlices(cur),
      }));
      await new Promise((r) => setTimeout(r, 40));
      const from = get();
      const plate = { ...open(), settings: engine ? { ...from.settings, engine } : from.settings };
      const report = (progress: SliceProgressInfo) => set({ sliceProgress: progress });
      try {
        const { notes, ...result } = await runPlate(plate, signal, report);
        set((cur) => {
          const done = { busy: false, busyText: '', canCancelSlice: false, sliceProgress: null };
          // Something changed while the slicer ran, so this file is not for what is on the plate now.
          if (cur.activePlateId !== from.activePlateId || cur.objects !== from.objects || cur.settings !== from.settings) {
            const text = 'The plate or its settings changed while it was sliced. Slice again.';
            return { ...done, ...staleSlice(cur), notice: { kind: 'error', text } };
          }
          return {
            ...done,
            ...showSlice(result),
            // A quick preview is not the print, so it does not count as the slice of this plate.
            plateSlices: engine ? cur.plateSlices : { ...cur.plateSlices, [plate.id]: result },
            notice: notes.length ? { kind: 'info', text: notes.join(' ') } : null,
          };
        });
      } catch (err) {
        if (signal.aborted) {
          set({ busy: false, busyText: '', canCancelSlice: false, sliceProgress: null, notice: { kind: 'info', text: CANCELED_TEXT } });
          return;
        }
        const text = await sliceErrorText(err, plate.objects, plate.settings);
        const fix = sliceFixFor(text, engine);
        set({
          busy: false,
          busyText: '',
          canCancelSlice: false,
          sliceProgress: null,
          notice: fix ? { kind: 'error', text, fix } : { kind: 'error', text },
        });
      }
    },

    sliceAllPlates: async () => {
      if (get().busy) return false;
      const plates = allPlates(get()).filter((p) => p.objects.some((o) => o.visible && !o.blocker));
      if (plates.length === 0) {
        set({ notice: { kind: 'error', text: 'Every plate is empty. Add or import a model first.' } });
        return false;
      }
      if (await missingSlicer(plates)) return false;
      const signal = startCancelable();
      set((cur) => ({
        busy: true,
        busyText: 'Slicing all plates…',
        canCancelSlice: true,
        sliceProgress: { fraction: 0, label: 'Preparing the plates…' },
        notice: null,
        plateSlices: freshSlices(cur),
      }));
      const problems: string[] = [];
      const failedFixes: NoticeFix[] = [];
      for (const [i, p] of plates.entries()) {
        await new Promise((r) => setTimeout(r, 40));
        if (signal.aborted) break;
        // The setup can change the settings of the open plate while it looks for the slicer.
        const plate = allPlates(get()).find((x) => x.id === p.id) ?? p;
        if (plateSliceOf(get().plateSlices, plate)) continue;
        const progress = (prog: SliceProgressInfo) => {
          const fraction = prog.fraction === null ? null : (i + prog.fraction) / plates.length;
          set({ sliceProgress: { fraction, label: `${prog.label} — ${p.name} (${i + 1} of ${plates.length})` } });
        };
        try {
          const { notes, ...result } = await runPlate(plate, signal, progress);
          if (result.warnings.length) problems.push(`${p.name}: ${notes.join(' ')}`);
          set((cur) => ({ plateSlices: { ...cur.plateSlices, [p.id]: result } }));
        } catch (err) {
          if (signal.aborted) break;
          const text = await sliceErrorText(err, plate.objects, plate.settings);
          problems.push(`${p.name} was not sliced: ${text}`);
          const fix = sliceFixFor(text);
          if (fix) {
            const { slice: _slice, engine: _engine, ...rest } = fix;
            failedFixes.push({ ...rest, sliceAll: true, plateId: plate.id });
          }
        }
      }
      // A plate that changed after its slice began has no result that fits it.
      const now = allPlates(get());
      const freshOf = (id: string) => {
        const plate = now.find((x) => x.id === id);
        return plate ? plateSliceOf(get().plateSlices, plate) : null;
      };
      for (const p of plates) {
        if (get().plateSlices[p.id] && !freshOf(p.id)) problems.push(`${p.name} changed while it was sliced. Slice again.`);
      }
      const done = plates.flatMap((p) => freshOf(p.id) ?? []);
      const sec = done.reduce((n, s) => n + (s.stats?.timeSec ?? s.resinJob?.stats.timeSec ?? 0), 0);
      const grams = done.reduce((n, s) => n + (s.grams ?? 0), 0);
      const open = freshOf(get().activePlateId);
      const all = done.length === plates.length;
      const fix = !signal.aborted && failedFixes.length === 1 ? failedFixes[0] : undefined;
      set({
        ...(open ? showSlice(open) : {}),
        busy: false,
        busyText: '',
        canCancelSlice: false,
        sliceProgress: null,
        notice: {
          kind: all || signal.aborted ? 'info' : 'error',
          text: [
            ...(signal.aborted && !all ? [CANCELED_TEXT] : []),
            `Sliced ${done.length} of ${plates.length} plates: ${formatDuration(sec)}${grams > 0 ? `, ${grams.toFixed(1)} g` : ''}.`,
            ...problems,
          ].join(' '),
          ...(fix ? { fix } : {}),
        },
      });
      return all;
    },
  };
}
