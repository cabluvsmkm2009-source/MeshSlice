import type { FeatureOf, SolidMode } from '../../../core/cadPart';

/** Holes for common screws: clearance hole, head width and head depth in mm. */
export const SCREWS = [
  { id: 'M3', diameter: 3.4, head: 6.5, depth: 3.3 },
  { id: 'M4', diameter: 4.5, head: 8, depth: 4.4 },
  { id: 'M5', diameter: 5.5, head: 9.5, depth: 5.4 },
  { id: 'M6', diameter: 6.6, head: 11, depth: 6.5 },
];

/** Metric screw threads: size and pitch in mm. */
export const THREADS = [
  { id: 'M4', pitch: 0.7 },
  { id: 'M5', pitch: 0.8 },
  { id: 'M6', pitch: 1 },
  { id: 'M8', pitch: 1.25 },
  { id: 'M10', pitch: 1.5 },
];

/** Depth of a metric thread for its pitch. */
export const threadDepth = (pitch: number) => Math.round(pitch * 0.61 * 100) / 100;

export const MODES: { id: SolidMode; label: string }[] = [
  { id: 'add', label: 'Join' },
  { id: 'cut', label: 'Cut out' },
  { id: 'intersect', label: 'Overlap' },
];

export type PatternValues = Pick<FeatureOf<'pattern'>, 'how' | 'axis' | 'count' | 'spacing' | 'angle'>;
