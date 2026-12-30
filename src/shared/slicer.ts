import type { ExternalEngine } from '../core/types';
import type { SlicerDownloadProgress } from './api';

export const SLICER_NAMES: Record<ExternalEngine, string> = { orca: 'OrcaSlicer', prusaslicer: 'PrusaSlicer' };

/** 0..100 for a download progress event. */
export function slicerPercent(p: Pick<SlicerDownloadProgress, 'received' | 'total'>): number {
  return p.total > 0 ? Math.min(100, Math.floor((p.received / p.total) * 100)) : 0;
}

/** Title for the busy overlay while a slicer is downloaded or unpacked. */
export function slicerBusyText(p: SlicerDownloadProgress): string {
  const label = SLICER_NAMES[p.engine];
  return p.phase === 'unpack' ? `Unpacking ${label}…` : `Downloading ${label}… ${slicerPercent(p)}%`;
}

const ORCA_PROGRAM = /^orca[-_]?slicer(\.exe|\.com)?$/i;
const PRUSA_PROGRAM = /^prusa[-_]?slicer(?:[-_]?console)?(\.exe|\.com)?$/i;

/** Which engine a program path belongs to, from its file name. Null when it is not a slicer program. */
export function engineForPath(p: string): ExternalEngine | null {
  if (!p) return null;
  const parts = String(p)
    .split(/[\\/]/)
    .filter((s) => s.length > 0);
  const base = parts[parts.length - 1] ?? '';
  if (ORCA_PROGRAM.test(base)) return 'orca';
  if (PRUSA_PROGRAM.test(base)) return 'prusaslicer';
  // A downloaded Linux AppImage starts with its AppRun file inside <userData>/slicers/<engine>/.
  if (base === 'AppRun') {
    for (let i = 0; i < parts.length - 1; i++) {
      if (parts[i] !== 'slicers') continue;
      if (parts[i + 1] === 'orca') return 'orca';
      if (parts[i + 1] === 'prusaslicer') return 'prusaslicer';
    }
  }
  return null;
}
