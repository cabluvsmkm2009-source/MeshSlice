// Filament spools kept inside MeshSlice, for people who do not run a Spoolman server.
import type { PrinterConfig, PrinterStatus } from '../shared/api';

export interface Spool {
  id: string;
  name: string;
  material: string;
  /** Six hex digits (no #), or '' when not set. */
  colorHex: string;
  /** Filament on a full spool, in grams. */
  totalGrams: number;
  remainingGrams: number;
}

export const MAX_SPOOLS = 200;

const round1 = (v: number) => Math.round(v * 10) / 10;

/** Clean one spool from a form or from storage. null when it cannot be used. */
export function cleanSpool(raw: unknown): Spool | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const id = text(s.id, 80);
  const total = Number(s.totalGrams);
  const left = Number(s.remainingGrams);
  if (!id || !Number.isFinite(total) || total <= 0 || total > 100_000 || !Number.isFinite(left)) return null;
  const color = text(s.colorHex, 7).replace(/^#/, '');
  return {
    id,
    name: text(s.name, 80) || 'Spool',
    material: text(s.material, 30),
    colorHex: /^[0-9a-f]{6}$/i.test(color) ? color.toUpperCase() : '',
    totalGrams: round1(total),
    remainingGrams: round1(Math.max(0, Math.min(total, left))),
  };
}

export function cleanSpools(raw: unknown): Spool[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Spool[] = [];
  for (const item of raw) {
    const s = cleanSpool(item);
    if (!s || seen.has(s.id)) continue;
    seen.add(s.id);
    out.push(s);
    if (out.length >= MAX_SPOOLS) break;
  }
  return out;
}

/** Subtract filament from one spool. It never goes below zero. */
export function takeFromSpool(spools: Spool[], id: string, grams: number): Spool[] {
  if (!Number.isFinite(grams) || grams <= 0) return spools;
  return spools.map((s) => (s.id === id ? { ...s, remainingGrams: round1(Math.max(0, s.remainingGrams - grams)) } : s));
}

/**
 * Filament a job used, in grams. A stopped or failed print used only the part up to where it
 * stopped, so this is the planned weight times the last progress seen: an estimate.
 */
export function gramsUsed(planned: number | null, ended: 'completed' | 'cancelled' | 'error', lastProgress: number): number {
  if (planned === null || !Number.isFinite(planned) || planned <= 0) return 0;
  if (ended === 'completed') return planned;
  const part = Number.isFinite(lastProgress) ? Math.max(0, Math.min(100, lastProgress)) / 100 : 0;
  return Math.round(planned * part * 100) / 100;
}

/** Filament left on the spool in a printer, or null when it is not tracked. A Spoolman link wins. */
export function gramsLeft(printer: PrinterConfig, spools: Spool[], status: PrinterStatus | null | undefined): number | null {
  if (printer.spoolmanSpoolId?.trim()) {
    const info = status?.spoolman;
    return info && !info.error ? info.remainingWeight : null;
  }
  const id = printer.spoolId?.trim();
  return id ? (spools.find((s) => s.id === id)?.remainingGrams ?? null) : null;
}

/** Reason why the spool is too short for a job, or ''. */
export function spoolProblem(printer: PrinterConfig, left: number | null, needed: number | null): string {
  if (left === null || needed === null || left >= needed) return '';
  return `${printer.name} has about ${left.toFixed(0)} g of filament left, and this print needs ${needed.toFixed(0)} g.`;
}
