import type { Vec3 } from '../core/types';

/** Paint palette shown in the Tools menu and in the paint bar at the bottom of the view. */
export const PAINT_SWATCHES = ['#ffffff', '#1f2937', '#e5484d', '#f59e0b', '#facc15', '#22c55e', '#3b82f6', '#a855f7'];

/** Hint for the Measure tool: a prompt, the next step, or the distance of two picked points. */
export function measureText(points: Vec3[], empty: string): string {
  if (points.length === 1) return 'Click a second point on a model or on the bed.';
  if (points.length === 2) {
    const [a, b] = points;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const dz = b[2] - a[2];
    return `Distance: ${Math.hypot(dx, dy, dz).toFixed(2)} mm (X ${dx.toFixed(2)}, Y ${dy.toFixed(2)}, Z ${dz.toFixed(2)}). Click to start a new measurement.`;
  }
  return empty;
}
