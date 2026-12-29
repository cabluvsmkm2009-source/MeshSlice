// Post-process slicer G-code: per-layer commands and one pause at a chosen height.
// Runs on the output of every engine (built-in, OrcaSlicer, PrusaSlicer).
import { expandTemplate } from './gcode';
import type { PrintSettings } from './types';

const LAYER_CHANGE = /^;\s*(?:LAYER_CHANGE|CHANGE_LAYER)\b/i;
const LAYER_NUM = /^;LAYER:\d+/i;
const Z_COMMENT = /^;\s*(?:Z|Z_HEIGHT):\s*(-?\d+(?:\.\d+)?)/i;

function commentZ(line: string): number | null {
  const m = Z_COMMENT.exec(line.trim());
  if (!m) return null;
  const v = Number(m[1]);
  return Number.isFinite(v) ? v : null;
}

/** Axis letters of one G0/G1 line (the comment part is left out). */
function axes(code: string): { x: boolean; y: boolean; z: boolean; e: boolean } {
  const out = { x: false, y: false, z: false, e: false };
  const parts = code.split(/\s+/);
  for (let k = 1; k < parts.length; k++) {
    const a = parts[k][0].toUpperCase();
    if (a === 'X') out.x = true;
    else if (a === 'Y') out.y = true;
    else if (a === 'Z') out.z = true;
    else if (a === 'E') out.e = true;
  }
  return out;
}

/** Line indexes where a new layer starts. Built-in writes ;LAYER_CHANGE then ;LAYER:n; external slicers write ;LAYER_CHANGE. */
function layerStarts(lines: string[]): number[] {
  const starts: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (LAYER_CHANGE.test(lines[i].trim())) starts.push(i);
  }
  if (starts.length > 0) return starts;
  for (let i = 0; i < lines.length; i++) {
    if (LAYER_NUM.test(lines[i].trim())) starts.push(i);
  }
  return starts;
}

/** Height of one layer in mm: from the ;Z: comment if present, otherwise from the layer's first Z move. */
function layerZ(lines: string[], start: number, end: number): number | null {
  for (let i = start + 1; i < Math.min(end, start + 8); i++) {
    const v = commentZ(lines[i]);
    if (v !== null) return v;
  }
  for (let i = start + 1; i < end; i++) {
    const t = lines[i].trim();
    if (t === '' || t.startsWith(';')) continue;
    const code = t.split(';')[0].trim();
    const parts = code.split(/\s+/);
    const cmd = parts[0].toUpperCase();
    if (cmd !== 'G0' && cmd !== 'G1') continue;
    const a = axes(code);
    if (a.z) {
      const m = /\bZ(-?(?:\d+\.?\d*|\.\d+))/i.exec(code);
      if (m) {
        const v = Number(m[1]);
        if (Number.isFinite(v)) return v;
      }
    }
    // An XY move comes first: this layer has no height of its own.
    if (a.x || a.y) return null;
  }
  return null;
}

/**
 * Where the inserted lines go: after the layer header and its Z move, at the new
 * layer height and before the first travel or extrusion. The built-in engine writes
 * comments then the Z move; PrusaSlicer and OrcaSlicer also write M204, a retract,
 * G92 E0 and the Z move before the layer starts.
 */
function insertAt(lines: string[], start: number, end: number): number {
  const limit = Math.min(end, start + 24);
  for (let i = start; i < limit; i++) {
    const t = lines[i].trim();
    if (t === '' || t.startsWith(';')) continue;
    const code = t.split(';')[0].trim();
    const cmd = code.split(/\s+/)[0].toUpperCase();
    // G92, M204, fan, layer info and other header commands stay in the header.
    if (cmd !== 'G0' && cmd !== 'G1') continue;
    const a = axes(code);
    if (a.z) return i + 1; // the Z move of the layer: insert right after it
    if (a.e && !a.x && !a.y) continue; // retract or unretract in the layer header
    if (a.x || a.y || a.e) return i; // first travel or extrusion of the layer: insert before it
  }
  return limit;
}

/**
 * Insert the layer change G-code and the pause at Z (if set) into slicer output.
 * Returns the input unchanged when both are off or the file has no layer markers.
 */
export function postProcessGcode(gcode: string, settings: PrintSettings): string {
  const template = (settings.layerChangeGcode ?? '').trim();
  const pauseAtZ = Number.isFinite(settings.pauseAtZ) ? settings.pauseAtZ : 0;
  if (!template && pauseAtZ <= 0) return gcode;

  const eol = gcode.includes('\r\n') ? '\r\n' : '\n';
  const lines = gcode.split(/\r?\n/);
  const starts = layerStarts(lines);
  if (starts.length === 0) return gcode;

  const inserts = new Map<number, string[]>();
  let pauseDone = false;
  for (let k = 0; k < starts.length; k++) {
    const start = starts[k];
    const end = k + 1 < starts.length ? starts[k + 1] : lines.length;
    const z = layerZ(lines, start, end);
    const at = insertAt(lines, start, end);
    const block: string[] = [];
    if (template) {
      const zText = z !== null ? z.toFixed(3) : '0.000';
      for (const line of expandTemplate(template, settings)) {
        block.push(line.replace(/\{layer_z\}/g, zText).replace(/\{layer\}/g, String(k)));
      }
    }
    // The pause never lands on the first layer, before anything is printed.
    if (!pauseDone && k > 0 && pauseAtZ > 0 && z !== null && z >= pauseAtZ - 1e-6) {
      pauseDone = true;
      const zText = String(Math.round(z * 1000) / 1000);
      block.push(`; meshslice: pause at Z${zText}`);
      block.push(settings.flavor === 'klipper' ? 'PAUSE' : `M0 Pause at Z${zText}`);
    }
    if (block.length > 0) {
      const prev = inserts.get(at);
      inserts.set(at, prev ? [...prev, ...block] : block);
    }
  }
  if (inserts.size === 0) return gcode;

  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const block = inserts.get(i);
    if (block) out.push(...block);
    out.push(lines[i]);
  }
  const tail = inserts.get(lines.length);
  if (tail) out.push(...tail);
  return out.join(eol);
}
