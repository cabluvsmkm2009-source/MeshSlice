// Drawing steps for the sketch editor. Every function returns a new sketch.
import {
  addSketchConstraint,
  DIMENSION_KINDS,
  nextId,
  sketchIsSolved,
  solveSketch,
  type Pt2,
  type Sketch,
  type SketchConstraint,
  type SketchEntity,
} from './sketch';

/** A place that was clicked: a new point, or an existing point when id is set. */
export interface Spot {
  at: Pt2;
  id?: string;
}

export type Dimension = Extract<SketchConstraint, { value: number }>;
export const isDimension = (c: SketchConstraint): c is Dimension => (DIMENSION_KINDS as readonly string[]).includes(c.kind);

const hypot = (a: Pt2, b: Pt2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const pointOf = (s: Sketch, id: string): Pt2 => {
  const p = s.points.find((q) => q.id === id);
  return p ? [p.x, p.y] : [0, 0];
};

/** Use the clicked point, or add it. A point on zero is fixed there, so the sketch has an anchor. */
export function placeSpot(s: Sketch, spot: Spot): { sketch: Sketch; id: string } {
  if (spot.id && s.points.some((p) => p.id === spot.id)) return { sketch: s, id: spot.id };
  const id = nextId('p');
  const fixed = spot.at[0] === 0 && spot.at[1] === 0;
  return { sketch: { ...s, points: [...s.points, { id, x: spot.at[0], y: spot.at[1], ...(fixed ? { fixed } : {}) }] }, id };
}

function place(s: Sketch, spots: Spot[]): { sketch: Sketch; ids: string[] } {
  const ids: string[] = [];
  for (const spot of spots) {
    const res = placeSpot(s, spot);
    s = res.sketch;
    ids.push(res.id);
  }
  return { sketch: s, ids };
}

const withEntity = (s: Sketch, e: SketchEntity): Sketch => ({ ...s, entities: [...s.entities, e] });

/** Line between two places. A level or upright line keeps that direction. */
export function drawLine(s: Sketch, from: Spot, to: Spot): Sketch {
  if (hypot(from.at, to.at) < 1e-6) return s;
  const { sketch, ids } = place(s, [from, to]);
  const id = nextId('e');
  const next = withEntity(sketch, { id, kind: 'line', a: ids[0], b: ids[1] });
  const kind = Math.abs(from.at[1] - to.at[1]) < 1e-9 ? 'horizontal' : Math.abs(from.at[0] - to.at[0]) < 1e-9 ? 'vertical' : null;
  // A line between points that are already held in place needs no extra rule.
  return kind ? addSketchConstraint(next, kind, { entity: id }).sketch : next;
}

/** Rectangle from two opposite corners. */
export function drawRectangle(s: Sketch, a: Spot, b: Spot): Sketch {
  if (Math.abs(a.at[0] - b.at[0]) < 1e-6 || Math.abs(a.at[1] - b.at[1]) < 1e-6) return s;
  const { sketch, ids } = place(s, [a, { at: [b.at[0], a.at[1]] }, b, { at: [a.at[0], b.at[1]] }]);
  let next = sketch;
  ids.forEach((p, i) => {
    const id = nextId('e');
    next = withEntity(next, { id, kind: 'line', a: p, b: ids[(i + 1) % 4] });
    next = { ...next, constraints: [...next.constraints, { id: nextId('c'), kind: i % 2 ? 'vertical' : 'horizontal', entity: id }] };
  });
  return next;
}

export function drawCircle(s: Sketch, center: Spot, rim: Pt2): Sketch {
  const r = hypot(center.at, rim);
  if (r < 1e-6) return s;
  const { sketch, ids } = place(s, [center, { at: [center.at[0] + r, center.at[1]] }]);
  return withEntity(sketch, { id: nextId('e'), kind: 'arc', center: ids[0], start: ids[1], end: ids[1] });
}

/** Arc from start to end that goes through a third place. Returns null when the three are in one line. */
export function arcThrough(a: Pt2, b: Pt2, m: Pt2): { center: Pt2; clockwise: boolean } | null {
  const d = 2 * (a[0] * (b[1] - m[1]) + b[0] * (m[1] - a[1]) + m[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-6) return null;
  const sq = (p: Pt2) => p[0] * p[0] + p[1] * p[1];
  return {
    center: [
      (sq(a) * (b[1] - m[1]) + sq(b) * (m[1] - a[1]) + sq(m) * (a[1] - b[1])) / d,
      (sq(a) * (m[0] - b[0]) + sq(b) * (a[0] - m[0]) + sq(m) * (b[0] - a[0])) / d,
    ],
    clockwise: (m[0] - a[0]) * (b[1] - a[1]) - (m[1] - a[1]) * (b[0] - a[0]) < 0,
  };
}

export function drawArc(s: Sketch, start: Spot, end: Spot, through: Pt2): Sketch {
  const arc = arcThrough(start.at, end.at, through);
  if (!arc) return s;
  const { sketch, ids } = place(s, [start, end]);
  // The centre never joins another point: that point could be held where the arc cannot reach.
  const c = nextId('p');
  return withEntity(
    { ...sketch, points: [...sketch.points, { id: c, x: arc.center[0], y: arc.center[1] }] },
    { id: nextId('e'), kind: 'arc', center: c, start: ids[0], end: ids[1], ...(arc.clockwise ? { clockwise: true } : {}) },
  );
}

/** Smooth curve through the places. The first place again as the last one closes it. */
export function drawSpline(s: Sketch, spots: Spot[], closed: boolean): Sketch {
  if (spots.length < (closed ? 3 : 2)) return s;
  const { sketch, ids } = place(s, spots);
  return withEntity(sketch, { id: nextId('e'), kind: 'spline', points: ids, ...(closed ? { closed: true } : {}) });
}

const entityPoints = (e: SketchEntity): string[] =>
  e.kind === 'line' ? [e.a, e.b] : e.kind === 'arc' ? [e.center, e.start, e.end] : e.points;

/**
 * Move one point or a whole line, arc or curve. The rest follows its constraints; the sketch stays as it was
 * when they do not allow the move.
 */
export function drag(s: Sketch, id: string, from: Pt2, to: Pt2): Sketch {
  const entity = s.entities.find((e) => e.id === id);
  const ids = new Set(entity ? entityPoints(entity) : [id]);
  let by: Pt2 = [to[0] - from[0], to[1] - from[1]];
  for (const e of s.entities) {
    if (entity || e.kind !== 'arc' || e.start !== e.end) continue;
    // A circle moves with its centre. Its rim point changes the radius.
    if (e.center === id) ids.add(e.start);
    if (e.start === id) {
      const c = pointOf(s, e.center);
      by = [c[0] + hypot(c, to) - pointOf(s, id)[0], 0];
    }
  }
  const next = solveSketch({
    ...s,
    points: s.points.map((p) => (ids.has(p.id) && !p.fixed ? { ...p, x: p.x + by[0], y: p.y + by[1] } : p)),
  });
  return sketchIsSolved(next) ? next : s;
}

/** Measured size for a new dimension of a line, an arc or two points. */
export function measure(
  s: Sketch,
  target: { entity?: string; a?: string; b?: string },
): { kind: Dimension['kind']; a?: string; b?: string; entity?: string; value: number } | null {
  const e = s.entities.find((x) => x.id === target.entity);
  const [a, b] = e?.kind === 'line' ? [e.a, e.b] : [target.a, target.b];
  if (e?.kind === 'arc') return { kind: 'radius', entity: e.id, value: hypot(pointOf(s, e.center), pointOf(s, e.start)) };
  if (!a || !b) return null;
  return { kind: 'distance', a, b, value: hypot(pointOf(s, a), pointOf(s, b)) };
}

/** Give a dimension a new value. Refuses values that the other constraints do not allow. */
export function setDimension(s: Sketch, id: string, value: number): { sketch: Sketch; error?: string } {
  const c = s.constraints.find((x) => x.id === id);
  if (!c || !isDimension(c)) return { sketch: s };
  const low = c.kind === 'distance' || c.kind === 'radius' ? 1e-3 : c.kind === 'angle' ? -360 : 0;
  if (!Number.isFinite(value) || value < low) return { sketch: s, error: 'Enter a number greater than zero.' };
  const next = solveSketch({ ...s, constraints: s.constraints.map((x) => (x.id === id ? { ...c, value } : x)) });
  return sketchIsSolved(next)
    ? { sketch: next }
    : { sketch: s, error: 'This size does not agree with the other constraints. Change or remove one of them first.' };
}

/** Make one point out of two. The first one stays where it is. */
export function joinPoints(s: Sketch, keep: string, drop: string): { sketch: Sketch; error?: string } {
  const swap = (id: string) => (id === drop ? keep : id);
  const same = (e: SketchEntity) => e.kind === 'line' && e.a === e.b;
  const entities = s.entities
    .map((e): SketchEntity => {
      if (e.kind === 'line') return { ...e, a: swap(e.a), b: swap(e.b) };
      if (e.kind === 'arc') return { ...e, center: swap(e.center), start: swap(e.start), end: swap(e.end) };
      return { ...e, points: e.points.map(swap) };
    })
    .filter((e) => !same(e));
  const known = new Set(entities.map((e) => e.id));
  const constraints = s.constraints
    .map((c) => ('a' in c ? { ...c, a: swap(c.a), b: swap(c.b) } : c))
    .filter((c) => ('a' in c ? c.a !== c.b : known.has(c.entity) && (!('other' in c) || known.has(c.other))));
  const next = solveSketch({ points: s.points.filter((p) => p.id !== drop), entities, constraints });
  return sketchIsSolved(next) || !sketchIsSolved(s)
    ? { sketch: next }
    : { sketch: s, error: 'These points cannot meet with the constraints they have.' };
}
