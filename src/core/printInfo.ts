// Filament use, cost and time text for print jobs.
import type { SliceStats } from './slicer';

/** PLA density in g/cm3. Used when the slicer does not state grams. */
const DENSITY = 1.24;

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Filament mass in grams for a sliced plate. Uses the built-in engine stats,
 * or the "filament used" comments that PrusaSlicer and OrcaSlicer write.
 */
export function filamentGrams(gcode: string, stats: SliceStats | null, filamentDiameter: number): number | null {
  if (stats && stats.filamentCm3 > 0) return round2(stats.filamentCm3 * DENSITY);
  const totalG = gcode.match(/;\s*total filament used \[g\]\s*=\s*([0-9.]+)/i);
  if (totalG) return round2(Number(totalG[1]));
  const oneG = gcode.match(/;\s*filament used \[g\]\s*=\s*([0-9.]+)/i);
  if (oneG) return round2(Number(oneG[1]));
  const mm = gcode.match(/;\s*(?:total\s+)?filament used \[mm\]\s*=\s*([0-9.]+)/i);
  if (mm) {
    const area = Math.PI * Math.pow(Math.max(0.5, filamentDiameter) / 2, 2);
    return round2(((Number(mm[1]) * area) / 1000) * DENSITY);
  }
  return null;
}

/** Filament cost for a job, rounded to two decimals. */
export function jobCost(grams: number | null, pricePerKg: number): number | null {
  if (grams === null || !Number.isFinite(grams) || !Number.isFinite(pricePerKg) || pricePerKg < 0) return null;
  return round2((grams / 1000) * pricePerKg);
}

/** "45 s", "12 min 30 s", "1 h 05 min", or "-" when unknown. */
export function formatDuration(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec) || sec < 0) return '-';
  const s = Math.round(sec);
  if (s < 60) return `${s} s`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} min ${s % 60} s`;
  const h = Math.floor(min / 60);
  return `${h} h ${String(min % 60).padStart(2, '0')} min`;
}
