// Slice Compare: slice the same plate with two settings sets and put the results side by side.
// The built-in engine compares here; for OrcaSlicer and PrusaSlicer the window slices each side and makes the rows.
import type { Manifold } from 'manifold-3d';
import { slice, type SliceObject, type SliceStats } from './slicer';
import { parseGcode } from './parseGcode';
import { thinWallWarnings } from './plate';
import { filamentGrams } from './printInfo';
import { sanitizeSettings } from './project';
import type { PrintSettings } from './types';

export interface CompareRow {
  label: string;
  settings: PrintSettings;
  ok: boolean;
  error?: string;
  stats: SliceStats | null;
  grams: number | null;
  gcodeBytes: number;
  segments: number;
  warnings: string[];
}

export interface CompareResult {
  left: CompareRow;
  right: CompareRow;
}

export interface CompareableObject {
  id: string;
  name: string;
  manifold: Manifold;
  settings?: SliceObject['settings'];
  heightRanges?: SliceObject['heightRanges'];
  color?: string;
  paint?: SliceObject['paint'];
  supportPaint?: SliceObject['supportPaint'];
}

function runVariant(
  label: string,
  objects: CompareableObject[],
  blockers: Manifold[],
  base: PrintSettings,
  patch: Partial<PrintSettings>,
): CompareRow {
  const settings = sanitizeSettings({ ...base, ...patch });
  try {
    if (objects.length === 0) throw new Error('The plate is empty. Add or import a model first.');
    const res = slice(objects as SliceObject[], settings, blockers);
    const parsed = parseGcode(res.gcode);
    if (parsed.segCount === 0) throw new Error('The slice output has no extrusion moves.');
    const warnings = thinWallWarnings(objects, settings);
    return {
      label,
      settings,
      ok: true,
      stats: res.stats,
      grams: filamentGrams(res.gcode, res.stats, settings.filamentDiameter),
      gcodeBytes: res.gcode.length,
      segments: parsed.segCount,
      warnings,
    };
  } catch (err) {
    return {
      label,
      settings,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      stats: null,
      grams: null,
      gcodeBytes: 0,
      segments: 0,
      warnings: [],
    };
  }
}

/** Slice the plate with the current settings and with one changed settings set. */
export function compareSlices(
  objects: CompareableObject[],
  blockers: Manifold[],
  current: PrintSettings,
  alternate: Partial<PrintSettings>,
  alternateLabel = 'Alternate',
): CompareResult {
  return {
    left: runVariant('Current', objects, blockers, current, {}),
    right: runVariant(alternateLabel, objects, blockers, current, alternate),
  };
}
