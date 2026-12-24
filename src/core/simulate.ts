// Print simulation time line: turns preview toolpaths into print time, with a
// nozzle position for any moment. The preview can then play, pause, rewind and fast forward.
import type { ParsedGcode } from './parseGcode';

/** Nominal speeds used to build the time line when there is no slicer time estimate (mm/s). */
export const SIM_PRINT_SPEED = 60;
export const SIM_TRAVEL_SPEED = 150;
/** Extra time per layer for the layer change (seconds). */
export const SIM_LAYER_OVERHEAD = 0.3;

/** Playback speeds offered in the preview panel (print seconds per real second). */
export const SIM_SPEEDS = [1, 5, 10, 30, 60, 120, 300, 600];

/** Speed for a new simulation: the offered speed closest to playing the whole print in about 20 seconds. */
export function pickSimSpeed(totalSec: number): number {
  const want = Number.isFinite(totalSec) && totalSec > 0 ? totalSec / 20 : 1;
  let best = SIM_SPEEDS[0];
  let bestDiff = Infinity;
  for (const sp of SIM_SPEEDS) {
    const diff = Math.abs(Math.log(sp / want));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = sp;
    }
  }
  return best;
}

export interface PrintTimeline {
  /** Total print time of the time line (seconds). 0 for an empty preview. */
  totalSec: number;
  /** Time at the start and at the end of each extrusion segment (seconds). */
  segStart: Float64Array;
  segEnd: Float64Array;
  /** Time at the start of each layer (same order as preview.layers). */
  layerStart: Float64Array;
}

export interface SimSample {
  /** Index of the current extrusion segment. */
  seg: number;
  /** Position along that segment, 0..1. */
  frac: number;
  /** Index in preview.layers of the layer that prints at this time. */
  layer: number;
}

function segLength(positions: Float32Array, i: number): number {
  const k = i * 6;
  return Math.hypot(
    positions[k + 3] - positions[k],
    positions[k + 4] - positions[k + 1],
    positions[k + 5] - positions[k + 2],
  );
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function buildTimeline(preview: ParsedGcode, targetSec?: number): PrintTimeline {
  const n = preview.segCount;
  const layerCount = preview.layers.length;
  const segStart = new Float64Array(n);
  const segEnd = new Float64Array(n);
  const layerStart = new Float64Array(layerCount);
  if (n === 0 || layerCount === 0) return { totalSec: 0, segStart, segEnd, layerStart };
  let t = 0;
  let seg = 0;
  for (let li = 0; li < layerCount; li++) {
    const l = preview.layers[li];
    const next = preview.layers[li + 1];
    const layerSegEnd = Math.min(n, Math.max(seg, next ? next.segStart : n));
    const travStart = Math.max(0, Math.min(preview.travelCount, l.travelStart));
    const travEnd = Math.max(
      travStart,
      Math.min(preview.travelCount, next ? next.travelStart : preview.travelCount),
    );
    layerStart[li] = t;
    // Layer change and travel moves make the pause at the start of a layer.
    let travLen = 0;
    for (let i = travStart; i < travEnd; i++) travLen += segLength(preview.travels, i);
    t += SIM_LAYER_OVERHEAD + travLen / SIM_TRAVEL_SPEED;
    for (; seg < layerSegEnd; seg++) {
      segStart[seg] = t;
      t += segLength(preview.segments, seg) / SIM_PRINT_SPEED;
      segEnd[seg] = t;
    }
  }
  // Segments after the last listed layer (should not happen) still get a time.
  for (; seg < n; seg++) {
    segStart[seg] = t;
    t += segLength(preview.segments, seg) / SIM_PRINT_SPEED;
    segEnd[seg] = t;
  }
  const rawTotal = t;
  let scale = 1;
  if (typeof targetSec === 'number' && Number.isFinite(targetSec) && targetSec > 0 && rawTotal > 0) {
    scale = targetSec / rawTotal;
  }
  if (scale !== 1) {
    for (let i = 0; i < n; i++) {
      segStart[i] *= scale;
      segEnd[i] *= scale;
    }
    for (let li = 0; li < layerCount; li++) layerStart[li] *= scale;
  }
  return { totalSec: rawTotal * scale, segStart, segEnd, layerStart };
}

const cache = new WeakMap<ParsedGcode, Map<number, PrintTimeline>>();

/**
 * Time line for a preview. targetSec scales the time line to the slicer time estimate, so the
 * simulated time matches the shown print time. Cached per preview and target.
 */
export function getPrintTimeline(preview: ParsedGcode, targetSec?: number): PrintTimeline {
  const key =
    typeof targetSec === 'number' && Number.isFinite(targetSec) && targetSec > 0
      ? Math.round(targetSec * 1000) / 1000
      : 0;
  let byTarget = cache.get(preview);
  if (!byTarget) {
    byTarget = new Map();
    cache.set(preview, byTarget);
  }
  let tl = byTarget.get(key);
  if (!tl) {
    tl = buildTimeline(preview, key > 0 ? key : undefined);
    byTarget.set(key, tl);
  }
  return tl;
}

/** Current extrusion segment, position along it and layer at time t (seconds). */
export function sampleTimeline(tl: PrintTimeline, preview: ParsedGcode, timeSec: number): SimSample {
  const n = preview.segCount;
  if (n === 0 || preview.layers.length === 0) return { seg: 0, frac: 0, layer: 0 };
  const t = clamp(Number.isFinite(timeSec) ? timeSec : 0, 0, tl.totalSec);
  // First segment whose end is after t; at the end of the print, the last segment.
  let lo = 0;
  let hi = n - 1;
  let idx = n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (tl.segEnd[mid] > t) {
      idx = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  const dur = tl.segEnd[idx] - tl.segStart[idx];
  const frac = dur > 0 ? clamp((t - tl.segStart[idx]) / dur, 0, 1) : 1;
  const ls = tl.layerStart;
  let lLo = 0;
  let lHi = preview.layers.length - 1;
  let layer = 0;
  while (lLo <= lHi) {
    const mid = (lLo + lHi) >> 1;
    if (ls[mid] <= t) {
      layer = mid;
      lLo = mid + 1;
    } else {
      lHi = mid - 1;
    }
  }
  return { seg: idx, frac, layer };
}

/** Layer index at time t (seconds). */
export function layerAtTime(tl: PrintTimeline, preview: ParsedGcode, timeSec: number): number {
  return sampleTimeline(tl, preview, timeSec).layer;
}

/** Time at the start of a layer (seconds). */
export function layerStartTime(tl: PrintTimeline, layer: number): number {
  if (tl.layerStart.length === 0) return 0;
  const i = Math.min(tl.layerStart.length - 1, Math.max(0, Math.round(layer)));
  return tl.layerStart[i];
}

/** Nozzle position (mm) at time t: on the current extrusion segment. */
export function simPosition(tl: PrintTimeline, preview: ParsedGcode, timeSec: number): [number, number, number] {
  const s = sampleTimeline(tl, preview, timeSec);
  const k = s.seg * 6;
  const p = preview.segments;
  if (k + 5 >= p.length) return [0, 0, 0];
  return [
    p[k] + (p[k + 3] - p[k]) * s.frac,
    p[k + 1] + (p[k + 4] - p[k + 1]) * s.frac,
    p[k + 2] + (p[k + 5] - p[k + 2]) * s.frac,
  ];
}
