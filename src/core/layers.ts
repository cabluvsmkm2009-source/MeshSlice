// Pure helpers for layer navigation: layer numbers typed in Preview, and the start point of a layer.
import type { ParsedGcode } from './parseGcode';

/** Clamp a 0-based layer list position to the layers of the preview. */
export function clampLayerIndex(layer: number, count: number): number {
  if (!Number.isFinite(count) || count <= 0) return 0;
  const i = Math.round(Number.isFinite(layer) ? layer : 0);
  return Math.min(count - 1, Math.max(0, i));
}

/**
 * Turn text typed in "Go to layer" into a 0-based layer list position.
 * Numbers are rounded and clamped to 1..count. Empty or non-numeric text gives null.
 */
export function parseLayerJump(text: string, count: number): number | null {
  const raw = String(text ?? '').trim();
  if (raw === '') return null;
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return null;
  if (!Number.isFinite(count) || count <= 0) return 0;
  return Math.min(count, Math.max(1, n)) - 1;
}

/** Start point (first extrusion point) of a layer by list position, or null when that layer has no extrusion. */
export function layerStartPoint(preview: ParsedGcode, layerIndex: number): [number, number, number] | null {
  if (preview.layers.length === 0) return null;
  const li = clampLayerIndex(layerIndex, preview.layers.length);
  const lay = preview.layers[li];
  const k = lay ? lay.segStart * 6 : -1;
  if (!lay || k < 0 || k + 2 >= preview.segments.length) return null;
  return [preview.segments[k], preview.segments[k + 1], preview.segments[k + 2]];
}
