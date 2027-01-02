// Slices one plate with the engine its settings name. The store actions decide what to do with the result.
import { orcaLayerProfile, planLayers, slice, type SliceStats } from '../core/slicer';
import { extraLabel } from '../core/orcaExtra';
import { readOrcaBase } from '../core/orcaCatalog';
import { manifoldPositions } from '../core/stl';
import { checkPlate, filamentColors, OFF_BED_HINT, OVERLAP_HINT } from '../core/plate';
import type { ParsedGcode } from '../core/parseGcode';
import { resinJobFileName, sliceResin, type ResinManifest, type ResinStats } from '../core/resin';
import type { PrintSettings, SliceEngine } from '../core/types';
import type { ExternalSliceRequest, ExternalSliceResponse } from '../shared/api';
import { readGcode } from './gcode-client';
import { meshReports, thinWalls } from './mesh-client';
import { meshProblemParts } from '../core/repair';
import { sliceInWorker, WORKER_UNAVAILABLE } from './slice-client';
import { worldFuzzyPaint, worldManifold, worldPaint, worldSeamPaint, worldSupportPaint } from './scene';
import type { NoticeFix, NoticeFixKind, SceneObject } from './store-types';

export interface ResinJob {
  fileName: string;
  zip: Uint8Array;
  manifest: ResinManifest;
  stats: ResinStats;
}

export interface PlateGcode {
  gcode: string;
  preview: ParsedGcode;
  stats: SliceStats | null;
  /** Name of the engine that made it. */
  source: string;
  /** What the slicer itself warned about. */
  warnings: string[];
  /** Everything the user should know, the warnings included. */
  notes: string[];
}

/** How far a slice has got: fraction 0 to 1 (null when it cannot be measured) and what it does now. */
export interface SliceProgressInfo {
  fraction: number | null;
  label: string;
}

export type SliceProgressHandler = (progress: SliceProgressInfo) => void;

/** The visible models and support blockers of a plate as solids in plate coordinates. */
export function plateSolids(objects: SceneObject[]) {
  const visible = objects.filter((o) => o.visible);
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
  return { modelObjects, objs, blockers };
}

/** Models that print, after the check that they fit the bed and do not overlap. */
export function printableSolids(objs: ReturnType<typeof plateSolids>['objs'], settings: PrintSettings) {
  const printable = objs.filter((o) => !o.negative && !o.modifier);
  if (printable.length === 0) throw new Error('The plate is empty. Add or import a model first.');
  // Negative and modifier parts may overlap by design.
  const issues = checkPlate(printable, settings.bedX, settings.bedY, settings.bedZ);
  if (issues.length) throw new Error(issues.map((i) => i.text).join(' '));
  return printable;
}

/** Layer pictures for a resin printer. */
export function resinPlate(objects: SceneObject[], settings: PrintSettings, plateName: string): ResinJob {
  const { objs, blockers } = plateSolids(objects);
  printableSolids(objs, settings);
  const res = sliceResin(objs, settings, blockers);
  return { fileName: resinJobFileName(plateName), zip: res.zip, manifest: res.manifest, stats: res.stats };
}

/** Wait for work that cannot be stopped itself, but only until the signal is aborted. */
function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop);
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** The slicer program, ended when the signal is aborted. */
function runSlicer(req: ExternalSliceRequest, signal?: AbortSignal): Promise<ExternalSliceResponse> {
  signal?.throwIfAborted();
  const stop = () => window.api.cancelSlicer();
  signal?.addEventListener('abort', stop);
  return untilAborted(window.api.runSlicer(req), signal).finally(() => signal?.removeEventListener('abort', stop));
}

/**
 * G-code for one plate, read back for the preview. Throws with a message for the user when it fails, and with the
 * reason of the signal when that is aborted.
 */
export async function slicePlate(
  plate: SceneObject[],
  settings: PrintSettings,
  signal?: AbortSignal,
  onProgress?: SliceProgressHandler,
): Promise<PlateGcode> {
  signal?.throwIfAborted();
  const { objs, blockers } = plateSolids(plate);
  const printable = printableSolids(objs, settings);
  onProgress?.({ fraction: 0, label: 'Preparing the plate…' });
  // These checks run next to the slicer. A mesh that it cannot read has its own message.
  const thin = thinWalls(objs, settings).catch(() => []);
  // Mesh faults do not stop the slice, but Preview shows them as warnings.
  const meshWarnings = meshReports(printable.map((o) => o.manifold))
    .then((reports) =>
      reports.flatMap((report, i) => {
        if (report.ok) return [];
        const parts = meshProblemParts(report);
        return parts.length ? [`${printable[i].name} has mesh problems (${parts.join(', ')}). Sliced anyway.`] : [];
      }),
    )
    .catch(() => []);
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
    // Slicing is most of the work: leave room for the steps before and after it.
    const layerProgress = (p: { fraction: number | null; label: string }) =>
      onProgress?.(p.fraction === null ? p : { fraction: 0.02 + 0.83 * p.fraction, label: p.label });
    let res: { gcode: string; stats: SliceStats } | null = null;
    try {
      res = await sliceInWorker(job, signal, layerProgress);
    } catch (err) {
      if (!(err instanceof Error && err.message === WORKER_UNAVAILABLE)) throw err;
    }
    if (!res) {
      const direct = slice(objs, settings, blockers, (fraction, label) => layerProgress({ fraction, label }));
      res = { gcode: direct.gcode, stats: direct.stats };
    }
    gcode = res.gcode;
    stats = res.stats;
  } else {
    // External engines receive the model as STL, not as a solid. The geometry engine already accepted
    // the solid, so it is not blocked here. Report any error the external slicer returns as it comes.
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
          stl: manifoldPositions(p.manifold),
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
      stl: manifoldPositions(o.manifold),
      settings: o.settings,
      color: sentColors[i],
      paint: o.paint,
      supportPaint: o.supportPaint,
      ...(settings.engine === 'orca' ? orcaExtras(o) : {}),
    }));
    // An external program gives no layer progress: show the stage without a share.
    onProgress?.({ fraction: null, label: `Slicing with ${settings.engine === 'orca' ? 'OrcaSlicer' : 'PrusaSlicer'}…` });
    const resp = await runSlicer(
      {
        engine: settings.engine,
        path: settings.externalPath,
        objects,
        blockers: blockers.map((b) => manifoldPositions(b)),
        settings,
      },
      signal,
    );
    if (!resp.ok || !resp.gcode) throw new Error(resp.error ?? 'The slicer failed without a message.');
    gcode = resp.gcode;
    warnings = resp.warnings ?? [];
    if (resp.ignored?.length) {
      warnings.push(
        `OrcaSlicer did not take ${resp.ignored.map(extraLabel).join(', ')}. Check ${resp.ignored.length === 1 ? 'the value' : 'the values'}.`,
      );
    }
    origin = resp.origin ?? [0, 0];
    source = settings.engine === 'orca' ? 'OrcaSlicer' : 'PrusaSlicer';
  }
  onProgress?.({ fraction: 0.86, label: 'Reading the G-code…' });
  const read = await untilAborted(readGcode({ kind: 'finish', gcode, settings, origin }), signal);
  const parsed = read.preview;
  gcode = read.gcode ?? gcode;
  stats ??= read.stats;
  onProgress?.({ fraction: 0.97, label: 'Finishing the slice…' });
  warnings.push(...(await untilAborted(meshWarnings, signal)));
  const notes: string[] = [...warnings];
  const plateColorSet = new Set<string>();
  const bedCorner = readOrcaBase(settings.orcaBase)?.origin ?? [0, 0];
  if (settings.engine === 'builtin' && settings.orcaMachine && (bedCorner[0] || bedCorner[1])) {
    notes.push(
      `${settings.orcaMachine} counts from the middle of its bed. Use this quick preview to look only, and slice with OrcaSlicer to print.`,
    );
  }
  if (settings.engine !== 'builtin') {
    if (settings.engine === 'orca' && lowered.length) {
      notes.push(
        `${lowered.join(', ')} ${lowered.length === 1 ? 'is' : 'are'} above the bed. OrcaSlicer prints ${lowered.length === 1 ? 'it' : 'them'} on the bed.`,
      );
    }
    if (sentColors.some((color, i) => color !== printable[i].color)) {
      notes.push(
        'Models without paint print in one filament. To print each model in its own color, turn on Print model colors under Slicing engine.',
      );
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
  notes.push(...(await untilAborted(thin, signal)));
  onProgress?.({ fraction: 1, label: 'Slice ready.' });
  return { gcode, preview: parsed, stats, source, warnings, notes };
}

/** The reason for a failed slice. A part made only of walls thinner than the line width gives no lines. */
export async function sliceErrorText(err: unknown, plate: SceneObject[], settings: PrintSettings): Promise<string> {
  const message = err instanceof Error ? err.message : String(err);
  if (message !== 'The slicer output has no extrusion moves.') return message;
  const thin = await thinWalls(
    plate.filter((o) => o.visible && !o.blocker).map((o) => ({ name: o.name, manifold: worldManifold(o) })),
    settings,
  );
  return thin.length ? `${thin.join(' ')} ${THIN_WALL_HINT}` : message;
}

/** End of the slice-stop message when the models have only walls thinner than the line width. The UI looks for this text to offer a fix button. */
const THIN_WALL_HINT = 'The slicer made no lines for this model: its walls are thinner than the line width.';

/** One-click fix for a failed slice, when its message names a problem this app can repair. */
export function sliceFixFor(message: string, engine?: SliceEngine): NoticeFix | undefined {
  const make = (kind: NoticeFixKind, label: string): NoticeFix => ({ kind, label, slice: true, ...(engine ? { engine } : {}) });
  if (message.includes(OFF_BED_HINT)) return make('place-on-bed', 'Move onto bed and slice');
  if (message.includes(OVERLAP_HINT)) return make('arrange', 'Arrange and slice');
  if (message.includes(THIN_WALL_HINT)) return make('thicken', 'Thicken and slice');
  return undefined;
}
