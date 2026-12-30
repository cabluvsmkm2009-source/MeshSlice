// Geometry and tables for the sketch editor: drawing tools, rules, snapping and places for labels.
import { sampleEntity, type Pt2, type Sketch, type SketchConstraint, type SketchEntity } from '../../../core/sketch';
import {
  arcThrough,
  drawArc,
  drawCircle,
  drawLine,
  drawRectangle,
  drawSpline,
  pointOf,
  type Dimension,
  type Spot,
} from '../../../core/sketchEdit';

export type DrawTool = 'select' | 'line' | 'rectangle' | 'circle' | 'arc' | 'spline';

export const TOOLS: { id: DrawTool; label: string; key: string; hint: string }[] = [
  { id: 'select', label: 'Select', key: 'v', hint: 'Click lines or points to pick them. Drag to move them. Click a size to change it.' },
  {
    id: 'line',
    label: 'Line',
    key: 'l',
    hint: 'Click the corners one after another. Click the first corner to close the outline. Press Esc to stop.',
  },
  { id: 'rectangle', label: 'Rectangle', key: 'r', hint: 'Click two opposite corners.' },
  { id: 'circle', label: 'Circle', key: 'c', hint: 'Click the centre, then the edge.' },
  { id: 'arc', label: 'Arc', key: 'a', hint: 'Click the start, the end, and a place on the arc.' },
  {
    id: 'spline',
    label: 'Curve',
    key: 's',
    hint: 'Click places on the curve. Press Enter to finish, or click the first place to close it.',
  },
];

export const RULES: { kind: SketchConstraint['kind']; label: string; sign: string; lines: 1 | 2; title: string }[] = [
  { kind: 'horizontal', label: 'Level', sign: 'H', lines: 1, title: 'Keep the picked lines level' },
  { kind: 'vertical', label: 'Upright', sign: 'V', lines: 1, title: 'Keep the picked lines upright' },
  { kind: 'parallel', label: 'Parallel', sign: '∥', lines: 2, title: 'Pick two lines' },
  { kind: 'perpendicular', label: 'Square', sign: '⟂', lines: 2, title: 'Pick two lines that meet at 90°' },
  { kind: 'equal', label: 'Equal', sign: '=', lines: 2, title: 'Pick two lines or two circles of the same size' },
  { kind: 'tangent', label: 'Tangent', sign: 'T', lines: 2, title: 'Pick a line and a circle or arc that touch smoothly' },
];

export const round = (v: number, step: number) => Math.round(v / step) * step;
export const clean = (v: number) => Math.round(v * 1000) / 1000 + 0;
export const near = (a: Pt2, b: Pt2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const path = (pts: Pt2[]) => pts.map(([x, y]) => `${x},${-y}`).join(' ');

/** Smallest round grid step that is at least 10 pixels wide. */
export function gridStep(mmPerPx: number): number {
  for (const step of [0.1, 0.5, 1, 5, 10, 50, 100]) if (step / mmPerPx >= 10) return step;
  return 500;
}

/** An entity with the points that draw it. */
export type Sample = { e: SketchEntity; pts: Pt2[] };

/** Nearest useful place: a point of the sketch, a corner of the face, a level or upright line, or the grid. */
export function snapTo(
  raw: Pt2,
  {
    sketch,
    spots,
    backdrop,
    tool,
    mm,
    grid,
  }: { sketch: Sketch; spots: Spot[]; backdrop: Pt2[][]; tool: DrawTool; mm: number; grid: number },
): Spot {
  const reach = 9 * mm;
  const byDistance = <T>(list: T[], at: (t: T) => Pt2) =>
    list
      .map((t) => ({ t, d: near(at(t), raw) }))
      .filter((x) => x.d < reach)
      .sort((a, b) => a.d - b.d)[0]?.t;
  // Places of the shape that is being drawn come first, so an outline can close on its first corner.
  const own = byDistance(spots, (s) => s.at);
  if (own) return own;
  const point = byDistance(sketch.points, (p) => [p.x, p.y]);
  if (point) return { at: [point.x, point.y], id: point.id };
  const corner = byDistance([[0, 0] as Pt2, ...backdrop.flatMap((l) => [l[0], l[l.length - 1]])], (p) => p);
  if (corner) return { at: [clean(corner[0]), clean(corner[1])] };
  const at: Pt2 = [clean(round(raw[0], grid)), clean(round(raw[1], grid))];
  const last = spots[spots.length - 1]?.at;
  if (tool === 'line' && last) {
    if (Math.abs(raw[1] - last[1]) < reach) at[1] = last[1];
    else if (Math.abs(raw[0] - last[0]) < reach) at[0] = last[0];
  }
  return { at };
}

/** Outline of the shape that is being drawn, up to the pointer. */
export function ghostOf(tool: DrawTool, spots: Spot[], cursor: Spot | null): Pt2[] | null {
  if (!cursor || !spots.length) return null;
  const [a, b] = spots;
  const c = cursor.at;
  if (tool === 'line') return [spots[spots.length - 1].at, c];
  if (tool === 'rectangle') return [a.at, [c[0], a.at[1]], c, [a.at[0], c[1]], a.at];
  if (tool === 'spline') {
    const s = drawSpline({ points: [], entities: [], constraints: [] }, [...spots, { at: c }], false);
    return s.entities.length ? sampleEntity(s, s.entities[0]) : null;
  }
  const s =
    tool === 'circle'
      ? drawCircle({ points: [], entities: [], constraints: [] }, { at: a.at }, c)
      : b && arcThrough(a.at, b.at, c)
        ? drawArc({ points: [], entities: [], constraints: [] }, { at: a.at }, { at: b.at }, c)
        : null;
  return s?.entities.length ? sampleEntity(s, s.entities[0]) : [a.at, c];
}

/** A place on a line or curve. Rule signs stand at a quarter, so they do not cover the size in the middle. */
export function along(samples: Sample[], id: string, t: number): Pt2 {
  const pts = samples.find((s) => s.e.id === id)?.pts ?? [[0, 0]];
  if (pts.length !== 2) return pts[Math.floor(pts.length * t * 0.25)];
  return [pts[0][0] + (pts[1][0] - pts[0][0]) * t, pts[0][1] + (pts[1][1] - pts[0][1]) * t];
}

/** Place of a size label: beside the middle of what it measures. */
export function labelAt(sketch: Sketch, samples: Sample[], c: Dimension, mm: number): Pt2 {
  if (c.kind === 'radius' || c.kind === 'angle') {
    const m = along(samples, c.entity, 0.5);
    return [m[0] + 16 * mm, m[1] + (c.kind === 'angle' ? 26 : 12) * mm];
  }
  const [a, b] = [pointOf(sketch, c.a), pointOf(sketch, c.b)];
  const m: Pt2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const l = near(a, b) || 1;
  // Outside of the sketch, as seen from the middle of all points.
  const mid = sketch.points.reduce((s, p) => [s[0] + p.x / sketch.points.length, s[1] + p.y / sketch.points.length] as Pt2, [0, 0] as Pt2);
  const n: Pt2 = c.kind === 'hdistance' ? [0, 1] : c.kind === 'vdistance' ? [1, 0] : [-(b[1] - a[1]) / l, (b[0] - a[0]) / l];
  const side = n[0] * (m[0] - mid[0]) + n[1] * (m[1] - mid[1]) < 0 ? -1 : 1;
  return [m[0] + n[0] * side * 18 * mm, m[1] + n[1] * side * 18 * mm];
}

export const sizeText = (c: Dimension) => `${c.kind === 'radius' ? 'R' : ''}${clean(c.value)}${c.kind === 'angle' ? '°' : ''}`;

/** What one click with a drawing tool does: the changed sketch, when a shape is done, and the places clicked so far. */
export function drawStep(tool: DrawTool, sketch: Sketch, spots: Spot[], spot: Spot): { sketch?: Sketch; spots: Spot[] } {
  const [first, second] = spots;
  if (tool === 'line') {
    const last = spots[spots.length - 1];
    if (!last) return { spots: [spot] };
    if (near(last.at, spot.at) < 1e-6) return { spots: [] };
    const next = drawLine(sketch, last, spot);
    const e = next.entities[next.entities.length - 1];
    if (e?.kind !== 'line') return { spots };
    // The chain goes on from the real points, so the outline is closed exactly.
    const start: Spot = { at: first.at, id: spots.length === 1 ? e.a : first.id };
    const end: Spot = { at: pointOf(next, e.b), id: e.b };
    return { sketch: next, spots: e.b === start.id ? [] : [start, end] };
  }
  if (tool === 'spline') {
    if (spots.length >= 3 && spot === first) return { sketch: drawSpline(sketch, spots, true), spots: [] };
    return { spots: spots.includes(spot) ? spots : [...spots, spot] };
  }
  if (!first) return { spots: [spot] };
  if (tool === 'rectangle') return { sketch: drawRectangle(sketch, first, spot), spots: [] };
  if (tool === 'circle') return { sketch: drawCircle(sketch, first, spot.at), spots: [] };
  if (!second) return { spots: [first, spot] };
  return { sketch: drawArc(sketch, first, second, spot.at), spots: [] };
}
