// Constrained 2D sketches: points, lines, arcs and splines with a small dimension solver.
// All dimensions are in mm; angles are in degrees.

export type Pt2 = [number, number];

export interface SketchPoint {
  id: string;
  x: number;
  y: number;
  /** Fixed points do not move when the solver runs. */
  fixed?: boolean;
}

/** Construction entities guide the constraints and are left out of the profile. */
export type SketchEntity = { construction?: boolean } & (
  | { id: string; kind: 'line'; a: string; b: string }
  | {
      id: string;
      kind: 'arc';
      /**
       * Centre, start and end points. The arc runs counter-clockwise unless clockwise is true.
       * The same point as start and end makes a full circle.
       */
      center: string;
      start: string;
      end: string;
      clockwise?: boolean;
    }
  | { id: string; kind: 'spline'; points: string[]; closed?: boolean }
);

export type SketchConstraint =
  | { id: string; kind: 'horizontal' | 'vertical'; entity: string }
  | { id: string; kind: 'distance'; a: string; b: string; value: number }
  | { id: string; kind: 'radius'; entity: string; value: number }
  | { id: string; kind: 'angle'; entity: string; value: number }
  | { id: string; kind: 'coincident'; a: string; b: string }
  /** Distance along X or Y only, from point a to point b. */
  | { id: string; kind: 'hdistance' | 'vdistance'; a: string; b: string; value: number }
  /** Two lines, two arcs (equal) or a line and an arc (tangent). */
  | { id: string; kind: 'parallel' | 'perpendicular' | 'equal' | 'tangent'; entity: string; other: string };

/** Constraint kinds that carry a number. */
export const DIMENSION_KINDS = ['distance', 'hdistance', 'vdistance', 'radius', 'angle'] as const;

export interface Sketch {
  points: SketchPoint[];
  entities: SketchEntity[];
  constraints: SketchConstraint[];
}

export interface SketchRegion {
  outer: Pt2[];
  holes: Pt2[][];
}

let seq = 0;
// Ids also carry a random part: a sketch from a saved project must not share ids with new entities.
export const nextId = (prefix: string) => `${prefix}${++seq}${Math.random().toString(36).slice(2, 6)}`;

export function emptySketch(): Sketch {
  return { points: [], entities: [], constraints: [] };
}

/** Rectangle centred on the origin, with width, height, horizontal and vertical constraints. */
export function rectangleSketch(width = 40, height = 30): Sketch {
  const w = Math.max(0.1, Number.isFinite(width) ? width : 40);
  const h = Math.max(0.1, Number.isFinite(height) ? height : 30);
  const ids = [nextId('p'), nextId('p'), nextId('p'), nextId('p')];
  const l = [nextId('e'), nextId('e'), nextId('e'), nextId('e')];
  const c = [nextId('c'), nextId('c'), nextId('c'), nextId('c'), nextId('c'), nextId('c')];
  return solveSketch({
    points: [
      { id: ids[0], x: -w / 2, y: -h / 2 },
      { id: ids[1], x: w / 2, y: -h / 2 },
      { id: ids[2], x: w / 2, y: h / 2 },
      { id: ids[3], x: -w / 2, y: h / 2 },
    ],
    entities: [
      { id: l[0], kind: 'line', a: ids[0], b: ids[1] },
      { id: l[1], kind: 'line', a: ids[1], b: ids[2] },
      { id: l[2], kind: 'line', a: ids[2], b: ids[3] },
      { id: l[3], kind: 'line', a: ids[3], b: ids[0] },
    ],
    constraints: [
      { id: c[0], kind: 'horizontal', entity: l[0] },
      { id: c[1], kind: 'vertical', entity: l[1] },
      { id: c[2], kind: 'horizontal', entity: l[2] },
      { id: c[3], kind: 'vertical', entity: l[3] },
      { id: c[4], kind: 'distance', a: ids[0], b: ids[1], value: w },
      { id: c[5], kind: 'distance', a: ids[1], b: ids[2], value: h },
    ],
  });
}

/** A circle: one full arc around the origin, or a smooth closed spline through four points. */
export function circleSketch(radius = 15, kind: 'arcs' | 'splines' = 'arcs'): Sketch {
  const r = Math.max(0.1, Number.isFinite(radius) ? radius : 15);
  if (kind === 'arcs') {
    const s = addSketchCircle(emptySketch(), [0, 0], r, true);
    return { ...s, points: s.points.map((p, i) => (i === 0 ? { ...p, fixed: true } : p)) };
  }
  const n = 4;
  const ids = Array.from({ length: n }, () => nextId('p'));
  const edges: SketchEntity[] = [];
  const cons: SketchConstraint[] = [];
  const points: SketchPoint[] = ids.map((id, i) => {
    const a = (Math.PI / 2) * i;
    return { id, x: r * Math.cos(a), y: r * Math.sin(a) };
  });
  const spline: SketchEntity = { id: nextId('e'), kind: 'spline', points: [...ids, ids[0]], closed: true };
  edges.push(spline);
  return solveSketch({ points, entities: edges, constraints: cons });
}

/** Add a full circle, with a radius dimension when dimension is true. */
export function addSketchCircle(s: Sketch, center: Pt2, radius: number, dimension = false): Sketch {
  const c = nextId('p');
  const p = nextId('p');
  const e = nextId('e');
  return solveSketch({
    points: [...s.points, { id: c, x: center[0], y: center[1] }, { id: p, x: center[0] + radius, y: center[1] }],
    entities: [...s.entities, { id: e, kind: 'arc', center: c, start: p, end: p }],
    constraints: dimension ? [...s.constraints, { id: nextId('c'), kind: 'radius', entity: e, value: radius }] : s.constraints,
  });
}

/** Add a rectangle from two corners, kept square to the axes. */
export function addSketchRectangle(s: Sketch, a: Pt2, b: Pt2): Sketch {
  const [x0, x1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
  const [y0, y1] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
  const p = [nextId('p'), nextId('p'), nextId('p'), nextId('p')];
  const l = [nextId('e'), nextId('e'), nextId('e'), nextId('e')];
  const at: Pt2[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  return {
    points: [...s.points, ...p.map((id, i) => ({ id, x: at[i][0], y: at[i][1] }))],
    entities: [...s.entities, ...l.map((id, i) => ({ id, kind: 'line' as const, a: p[i], b: p[(i + 1) % 4] }))],
    constraints: [
      ...s.constraints,
      ...l.map((entity, i) => ({ id: nextId('c'), kind: i % 2 ? ('vertical' as const) : ('horizontal' as const), entity })),
    ],
  };
}

/** Last endpoint of the chain, if any, so new entities can continue the sketch. */
export function sketchEndPoint(s: Sketch): string | null {
  for (let i = s.entities.length - 1; i >= 0; i--) {
    const e = s.entities[i];
    if (e.kind === 'line') return e.b;
    if (e.kind === 'arc') return e.end;
    if (e.points.length) return e.closed ? e.points[0] : e.points[e.points.length - 1];
  }
  return null;
}

/** Add a horizontal line. It continues from the last open endpoint, or starts a new chain. */
export function addSketchLine(s: Sketch, length = 20): Sketch {
  const startId = sketchEndPoint(s);
  const start = s.points.find((p) => p.id === startId);
  const a = start ? start.id : nextId('p');
  const b = nextId('p');
  const points = start ? s.points : [...s.points, { id: a, x: 0, y: 0 }];
  const next: Sketch = {
    ...s,
    points: [...points, { id: b, x: (start?.x ?? 0) + length, y: start?.y ?? 0 }],
    entities: [...s.entities, { id: nextId('e'), kind: 'line', a, b }],
  };
  const entityId = (next.entities[next.entities.length - 1] as { id: string }).id;
  return solveSketch({
    ...next,
    constraints: [
      ...next.constraints,
      { id: nextId('c'), kind: 'horizontal', entity: entityId },
      { id: nextId('c'), kind: 'distance', a, b, value: length },
    ],
  });
}

/** Add a quarter-circle arc that continues from the last open endpoint. */
export function addSketchArc(s: Sketch, radius = 15): Sketch {
  const r = Math.max(0.1, Number.isFinite(radius) ? radius : 15);
  const lastId = sketchEndPoint(s);
  const last = s.points.find((p) => p.id === lastId);
  // Centre is offset from the start point so the initial guess has radius r.
  const startId = last ? last.id : nextId('p');
  const cx = (last?.x ?? 0) - r;
  const cy = last?.y ?? 0;
  const centerId = nextId('p');
  const endId = nextId('p');
  const points: SketchPoint[] = [
    ...(last ? s.points : [...s.points, { id: startId, x: 0, y: 0 }]),
    { id: centerId, x: cx, y: cy },
    { id: endId, x: cx, y: cy + r },
  ];
  const edge: SketchEntity = { id: nextId('e'), kind: 'arc', center: centerId, start: startId, end: endId };
  return solveSketch({
    points,
    entities: [...s.entities, edge],
    constraints: [...s.constraints, { id: nextId('c'), kind: 'radius', entity: edge.id, value: r }],
  });
}

/** Add a smooth spline through four new control points, continuing from the last endpoint when present. */
export function addSketchSpline(s: Sketch, length = 30): Sketch {
  const lastId = sketchEndPoint(s);
  const last = s.points.find((p) => p.id === lastId);
  const startId = last ? last.id : nextId('p');
  const points: SketchPoint[] = last ? [...s.points] : [...s.points, { id: startId, x: 0, y: 0 }];
  const ids = [startId];
  const bx = last?.x ?? 0;
  const by = last?.y ?? 0;
  for (let i = 1; i <= 3; i++) {
    const id = nextId('p');
    ids.push(id);
    const wave = i === 2 ? length * 0.25 : 0;
    points.push({ id, x: bx + (length * i) / 3, y: by + wave });
  }
  return solveSketch({
    ...s,
    points,
    entities: [...s.entities, { id: nextId('e'), kind: 'spline', points: ids }],
  });
}

/** Delete one entity and its constraints. Points that no entity uses are removed too. */
export function removeSketchEntity(s: Sketch, entityId: string): Sketch {
  const entities = s.entities.filter((e) => e.id !== entityId);
  const constraints = s.constraints.filter(
    (c) => !('entity' in c && c.entity === entityId) && !('other' in c && c.other === entityId),
  );
  const used = new Set<string>();
  for (const e of entities) {
    if (e.kind === 'line') used.add(e.a), used.add(e.b);
    else if (e.kind === 'arc') used.add(e.start), used.add(e.end), used.add(e.center);
    else for (const p of e.points) used.add(p);
  }
  const points = s.points.filter((p) => used.has(p.id));
  return solveSketch({
    points,
    entities,
    constraints: constraints.filter((c) => {
      if ('entity' in c) return entities.some((e) => e.id === c.entity);
      return used.has(c.a) && used.has(c.b);
    }),
  });
}

export function addSketchPoint(s: Sketch, x: number, y: number, fixed = false): Sketch {
  return { ...s, points: [...s.points, { id: nextId('p'), x, y, ...(fixed ? { fixed: true } : {}) }] };
}

export function updateSketchPoint(s: Sketch, id: string, patch: Partial<Pick<SketchPoint, 'x' | 'y' | 'fixed'>>): Sketch {
  return solveSketch({
    ...s,
    points: s.points.map((p) => (p.id === id ? { ...p, ...patch } : p)),
  });
}

export function lineAngle(s: Sketch, entityId: string): number | null {
  const e = s.entities.find((x) => x.id === entityId);
  if (!e || e.kind !== 'line') return null;
  const a = s.points.find((p) => p.id === e.a);
  const b = s.points.find((p) => p.id === e.b);
  if (!a || !b) return null;
  return (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
}

/** Add a constraint, solving the sketch again. Returns a clear error for a bad entity or value. */
export function addSketchConstraint(
  s: Sketch,
  kind: SketchConstraint['kind'],
  target: { entity?: string; other?: string; a?: string; b?: string; value?: number },
): { sketch: Sketch; error?: string } {
  // A second dimension on the same line, arc or point pair replaces the first one.
  const pair = (a?: string, b?: string) => [a, b].sort().join();
  const same = (c: SketchConstraint) =>
    c.kind === kind && ('entity' in c ? !('other' in c) && c.entity === target.entity : pair(c.a, c.b) === pair(target.a, target.b));
  const res = withConstraint({ ...s, constraints: s.constraints.filter((c) => !same(c)) }, kind, target);
  if (res.error) return { sketch: s, error: res.error };
  // A constraint that fights the others would leave the sketch bent out of shape.
  if (sketchIsSolved(s) && !sketchIsSolved(res.sketch)) {
    return { sketch: s, error: 'This constraint does not agree with the others. Remove or change one of them first.' };
  }
  return res;
}

function withConstraint(
  s: Sketch,
  kind: SketchConstraint['kind'],
  target: { entity?: string; other?: string; a?: string; b?: string; value?: number },
): { sketch: Sketch; error?: string } {
  if (kind === 'parallel' || kind === 'perpendicular' || kind === 'equal' || kind === 'tangent') {
    let e = s.entities.find((x) => x.id === target.entity);
    let o = s.entities.find((x) => x.id === target.other);
    if (!e || !o || e.id === o.id) return { sketch: s, error: 'Pick two lines or arcs first.' };
    if (kind === 'tangent') {
      if (e.kind === 'arc') [e, o] = [o, e];
      if (e.kind !== 'line' || o.kind !== 'arc') return { sketch: s, error: 'Pick a line and an arc or circle.' };
    } else if (e.kind !== o.kind || e.kind === 'spline' || (kind !== 'equal' && e.kind !== 'line')) {
      return { sketch: s, error: kind === 'equal' ? 'Pick two lines or two arcs.' : 'Pick two lines.' };
    }
    return { sketch: solveSketch({ ...s, constraints: [...s.constraints, { id: nextId('c'), kind, entity: e.id, other: o.id }] }) };
  }
  if (kind === 'hdistance' || kind === 'vdistance') {
    let a = s.points.find((p) => p.id === target.a);
    let b = s.points.find((p) => p.id === target.b);
    if (!a || !b || a.id === b.id) return { sketch: s, error: 'Pick two different points.' };
    const value = Number(target.value);
    if (!Number.isFinite(value) || value < 0) return { sketch: s, error: 'Enter a distance of zero or more.' };
    // Keep the points on the side where they are now.
    if (kind === 'hdistance' ? b.x < a.x : b.y < a.y) [a, b] = [b, a];
    return { sketch: solveSketch({ ...s, constraints: [...s.constraints, { id: nextId('c'), kind, a: a.id, b: b.id, value }] }) };
  }
  if (kind === 'horizontal' || kind === 'vertical') {
    const e = s.entities.find((x) => x.id === target.entity);
    if (!e || e.kind !== 'line') return { sketch: s, error: 'Pick a line for a horizontal or vertical constraint.' };
    return { sketch: solveSketch({ ...s, constraints: [...s.constraints, { id: nextId('c'), kind, entity: e.id }] }) };
  }
  if (kind === 'angle') {
    const e = s.entities.find((x) => x.id === target.entity);
    if (!e || e.kind !== 'line') return { sketch: s, error: 'Pick a line for an angle constraint.' };
    const value = Number(target.value);
    if (!Number.isFinite(value) || Math.abs(value) >= 360) {
      return { sketch: s, error: 'Enter an angle from -359 to 359 degrees.' };
    }
    return { sketch: solveSketch({ ...s, constraints: [...s.constraints, { id: nextId('c'), kind, entity: e.id, value }] }) };
  }
  if (kind === 'radius') {
    const e = s.entities.find((x) => x.id === target.entity);
    if (!e || e.kind !== 'arc') return { sketch: s, error: 'Pick an arc for a radius constraint.' };
    const value = Number(target.value);
    if (!Number.isFinite(value) || value <= 0) return { sketch: s, error: 'Enter a radius greater than zero.' };
    return { sketch: solveSketch({ ...s, constraints: [...s.constraints, { id: nextId('c'), kind, entity: e.id, value }] }) };
  }
  if (kind === 'distance' || kind === 'coincident') {
    const a = s.points.find((p) => p.id === target.a);
    const b = s.points.find((p) => p.id === target.b);
    if (!a || !b || a.id === b.id) return { sketch: s, error: 'Pick two different points.' };
    if (kind === 'coincident') {
      return { sketch: solveSketch({ ...s, constraints: [...s.constraints, { id: nextId('c'), kind, a: a.id, b: b.id }] }) };
    }
    const value = Number(target.value);
    if (!Number.isFinite(value) || value <= 0) return { sketch: s, error: 'Enter a distance greater than zero.' };
    return { sketch: solveSketch({ ...s, constraints: [...s.constraints, { id: nextId('c'), kind, a: a.id, b: b.id, value }] }) };
  }
  return { sketch: s, error: 'Unknown constraint.' };
}

interface ResidualContext {
  index: Map<string, number>;
  pts: SketchPoint[];
  byId: Map<string, SketchPoint>;
  entities: Map<string, SketchEntity>;
}

function buildContext(s: Sketch): ResidualContext {
  const index = new Map<string, number>();
  s.points.forEach((p, i) => index.set(p.id, i));
  const byId = new Map(s.points.map((p) => [p.id, p]));
  const entities = new Map(s.entities.map((e) => [e.id, e]));
  return { index, pts: s.points, byId, entities };
}

function residualsAt(s: Sketch, ctx: ResidualContext, vars: number[]): number[] {
  // Free point coordinates live in the variable vector in point order. Fixed points keep their values.
  const offset = new Map<string, number>();
  let v = 0;
  for (const p of s.points) {
    if (p.fixed) continue;
    offset.set(p.id, v);
    v += 2;
  }
  const read = (id: string): Pt2 => {
    const p = ctx.byId.get(id);
    if (!p) return [0, 0];
    const off = offset.get(id);
    if (off === undefined) return [p.x, p.y];
    return [vars[off] ?? p.x, vars[off + 1] ?? p.y];
  };
  const out: number[] = [];
  for (const c of s.constraints) {
    if (c.kind === 'horizontal' || c.kind === 'vertical') {
      const e = ctx.entities.get(c.entity);
      if (!e || e.kind !== 'line') continue;
      const a = read(e.a);
      const b = read(e.b);
      out.push(c.kind === 'horizontal' ? a[1] - b[1] : a[0] - b[0]);
    } else if (c.kind === 'distance') {
      const a = read(c.a);
      const b = read(c.b);
      out.push(Math.hypot(b[0] - a[0], b[1] - a[1]) - c.value);
    } else if (c.kind === 'radius') {
      const e = ctx.entities.get(c.entity);
      if (!e || e.kind !== 'arc') continue;
      const ctr = read(e.center);
      const st = read(e.start);
      out.push(Math.hypot(st[0] - ctr[0], st[1] - ctr[1]) - c.value);
    } else if (c.kind === 'angle') {
      const e = ctx.entities.get(c.entity);
      if (!e || e.kind !== 'line') continue;
      const a = read(e.a);
      const b = read(e.b);
      let diff = Math.atan2(b[1] - a[1], b[0] - a[0]) - (c.value * Math.PI) / 180;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      out.push(diff * 10);
    } else if (c.kind === 'coincident') {
      const a = read(c.a);
      const b = read(c.b);
      out.push(a[0] - b[0], a[1] - b[1]);
    } else if (c.kind === 'hdistance' || c.kind === 'vdistance') {
      const k = c.kind === 'hdistance' ? 0 : 1;
      out.push(read(c.b)[k] - read(c.a)[k] - c.value);
    } else if (c.kind === 'parallel' || c.kind === 'perpendicular' || c.kind === 'equal' || c.kind === 'tangent') {
      const e = ctx.entities.get(c.entity);
      const o = ctx.entities.get(c.other);
      if (!e || !o) continue;
      if (e.kind === 'line' && o.kind === 'line') {
        const [a, b, p, q] = [read(e.a), read(e.b), read(o.a), read(o.b)];
        const u: Pt2 = [b[0] - a[0], b[1] - a[1]];
        const w: Pt2 = [q[0] - p[0], q[1] - p[1]];
        const lu = Math.hypot(...u);
        const lw = Math.hypot(...w);
        const scale = 10 / Math.max(1e-9, lu * lw);
        if (c.kind === 'equal') out.push(lu - lw);
        else if (c.kind === 'parallel') out.push((u[0] * w[1] - u[1] * w[0]) * scale);
        else if (c.kind === 'perpendicular') out.push((u[0] * w[0] + u[1] * w[1]) * scale);
      } else if (e.kind === 'arc' && o.kind === 'arc' && c.kind === 'equal') {
        const [c1, p1, c2, p2] = [read(e.center), read(e.start), read(o.center), read(o.start)];
        out.push(Math.hypot(p1[0] - c1[0], p1[1] - c1[1]) - Math.hypot(p2[0] - c2[0], p2[1] - c2[1]));
      } else if (e.kind === 'line' && o.kind === 'arc' && c.kind === 'tangent') {
        const [a, b, m, p] = [read(e.a), read(e.b), read(o.center), read(o.start)];
        const len = Math.max(1e-9, Math.hypot(b[0] - a[0], b[1] - a[1]));
        const d = Math.abs((b[0] - a[0]) * (m[1] - a[1]) - (b[1] - a[1]) * (m[0] - a[0])) / len;
        out.push(d - Math.hypot(p[0] - m[0], p[1] - m[1]));
      }
    }
  }
  // Arcs keep start and end on the same circle, also when no radius dimension exists.
  for (const e of s.entities) {
    if (e.kind !== 'arc') continue;
    const ctr = read(e.center);
    const st = read(e.start);
    if (e.start === e.end) {
      // The rim point of a full circle stays level with the centre, so it cannot wander around.
      out.push(st[1] - ctr[1]);
      continue;
    }
    const en = read(e.end);
    const rs = Math.hypot(st[0] - ctr[0], st[1] - ctr[1]);
    const re = Math.hypot(en[0] - ctr[0], en[1] - ctr[1]);
    out.push(rs - re);
  }
  return out;
}

function initialVars(s: Sketch): { vars: number[]; count: number } {
  const vars: number[] = [];
  for (const p of s.points) {
    if (p.fixed) continue;
    vars.push(p.x, p.y);
  }
  return { vars, count: vars.length };
}

function varsToSketch(s: Sketch, vars: number[]): Sketch {
  let i = 0;
  return {
    ...s,
    points: s.points.map((p) => {
      if (p.fixed) return p;
      return { ...p, x: vars[i++], y: vars[i++] };
    }),
  };
}

/** Solve a small dense linear system A x = b by Gaussian elimination with partial pivoting. */
function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const m = A.map((row) => [...row]);
  const rhs = [...b];
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r;
    if (Math.abs(m[pivot][col]) < 1e-12) return null;
    if (pivot !== col) {
      [m[pivot], m[col]] = [m[col], m[pivot]];
      [rhs[pivot], rhs[col]] = [rhs[col], rhs[pivot]];
    }
    const div = m[col][col];
    for (let r = col + 1; r < n; r++) {
      const f = m[r][col] / div;
      if (f === 0) continue;
      for (let c = col; c < n; c++) m[r][c] -= f * m[col][c];
      rhs[r] -= f * rhs[col];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = rhs[r];
    for (let c = r + 1; c < n; c++) sum -= m[r][c] * x[c];
    x[r] = sum / m[r][r];
  }
  return x.every(Number.isFinite) ? x : null;
}

/**
 * Solve the sketch constraints with damped Gauss-Newton steps. The step with the smallest change
 * is used, so an under-constrained sketch moves as little as possible. Fixed points never move.
 */
export function solveSketch(s: Sketch, maxIterations = 40): Sketch {
  if (s.points.length === 0) return s;
  const ctx = buildContext(s);
  const init = initialVars(s);
  if (init.count === 0) return s;
  const vars = init.vars;
  const base = residualsAt(s, ctx, vars);
  const m = base.length;
  if (m === 0) return s;
  const n = vars.length;
  // Tight, because a line that is off by a hair is a slanted line for the CAD engine.
  const tolerance = 1e-11;
  const residualNorm = (r: number[]) => Math.sqrt(r.reduce((a, x) => a + x * x, 0));
  let r = base;
  let norm = residualNorm(r);
  for (let iter = 0; iter < maxIterations && norm > tolerance; iter++) {
    // Numeric Jacobian, one variable column at a time.
    const J: number[][] = Array.from({ length: n }, () => new Array<number>(m).fill(0));
    for (let j = 0; j < n; j++) {
      const h = Math.max(1e-6, Math.abs(vars[j]) * 1e-6);
      const old = vars[j];
      vars[j] = old + h;
      const rp = residualsAt(s, ctx, vars);
      vars[j] = old - h;
      const rm = residualsAt(s, ctx, vars);
      vars[j] = old;
      for (let i = 0; i < m; i++) J[j][i] = (rp[i] - rm[i]) / (2 * h);
    }
    // Normal equations: (J^T J + lambda I) d = -J^T r.
    const A: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    const g = new Array<number>(n).fill(0);
    for (let a = 0; a < n; a++) {
      for (let b = a; b < n; b++) {
        let sum = 0;
        for (let i = 0; i < m; i++) sum += J[a][i] * J[b][i];
        A[a][b] = sum;
        A[b][a] = sum;
      }
      let sum = 0;
      for (let i = 0; i < m; i++) sum += J[a][i] * r[i];
      g[a] = -sum;
    }
    let lambda = 1e-6;
    let next: number[] | null = null;
    let nextR: number[] = r;
    let nextNorm = norm;
    for (let tries = 0; tries < 8; tries++) {
      const aug = A.map((row, i) => row.map((v, j) => (i === j ? v + lambda * (1 + v) : v)));
      const d = solveLinear(aug, g);
      if (!d) {
        lambda *= 10;
        continue;
      }
      // Limit one step to 50 mm so a bad starting guess cannot throw the shape far away.
      const maxStep = Math.max(...d.map(Math.abs));
      const scale = maxStep > 50 ? 50 / maxStep : 1;
      const trial = vars.map((v, i) => v + d[i] * scale);
      const trialR = residualsAt(s, ctx, trial);
      const trialNorm = residualNorm(trialR);
      if (trialNorm < norm) {
        next = trial;
        nextR = trialR;
        nextNorm = trialNorm;
        break;
      }
      lambda *= 10;
    }
    if (!next) break;
    for (let i = 0; i < n; i++) vars[i] = next[i];
    r = nextR;
    norm = nextNorm;
  }
  return varsToSketch(s, vars);
}

/** True when the solver can satisfy every constraint within a small tolerance. */
export function sketchIsSolved(s: Sketch, tolerance = 1e-3): boolean {
  const ctx = buildContext(s);
  const init = initialVars(s);
  const r = residualsAt(s, ctx, init.vars);
  return r.every((x) => Math.abs(x) < tolerance);
}

/** Dimensions that can still change: 0 means the sketch is fully defined. */
export function sketchFreedom(s: Sketch): number {
  const ctx = buildContext(s);
  const { vars } = initialVars(s);
  const n = vars.length;
  const cols: number[][] = [];
  for (let j = 0; j < n; j++) {
    const h = 1e-5;
    const old = vars[j];
    vars[j] = old + h;
    const up = residualsAt(s, ctx, vars);
    vars[j] = old - h;
    const down = residualsAt(s, ctx, vars);
    vars[j] = old;
    cols.push(up.map((v, i) => (v - down[i]) / (2 * h)));
  }
  // Rank by Gaussian elimination, with one row per variable.
  let rank = 0;
  const m = cols[0]?.length ?? 0;
  for (let c = 0; c < m && rank < n; c++) {
    let pivot = rank;
    for (let r = rank + 1; r < n; r++) if (Math.abs(cols[r][c]) > Math.abs(cols[pivot][c])) pivot = r;
    if (Math.abs(cols[pivot][c]) < 1e-5) continue;
    [cols[pivot], cols[rank]] = [cols[rank], cols[pivot]];
    for (let r = rank + 1; r < n; r++) {
      const f = cols[r][c] / cols[rank][c];
      if (f) for (let k = c; k < m; k++) cols[r][k] -= f * cols[rank][k];
    }
    rank++;
  }
  return n - rank;
}

function entityEnds(e: SketchEntity): [string, string] {
  if (e.kind === 'line') return [e.a, e.b];
  if (e.kind === 'arc') return [e.start, e.end];
  const pts = e.points;
  return [pts[0], pts[pts.length - 1]];
}

/**
 * Bezier control points of a smooth curve through the points: [start, c1, c2, end, c1, c2, end, ...].
 * The sketch view and the CAD engine use the same control points, so both have the same curve.
 */
export function splineControls(input: Pt2[], closed = false): Pt2[] {
  let pts = input.filter((p, i) => i === 0 || Math.hypot(p[0] - input[i - 1][0], p[1] - input[i - 1][1]) > 1e-9);
  const same = (a: Pt2, b: Pt2) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= 1e-9;
  if (closed && pts.length > 2 && same(pts[0], pts[pts.length - 1])) pts = pts.slice(0, -1);
  const n = pts.length;
  if (n < 2) return pts;
  const ring = closed && n > 2;
  const at = (i: number) => (ring ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))]);
  const out: Pt2[] = [at(0)];
  for (let i = 0; i < (ring ? n : n - 1); i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    out.push(
      [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6],
      [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6],
      p2,
    );
  }
  return out;
}

function sampleSpline(pts: Pt2[], closed: boolean, samplesPerSpan = 12): Pt2[] {
  const c = splineControls(pts, closed);
  if (c.length < 4) return c;
  const out: Pt2[] = [c[0]];
  for (let i = 0; i + 3 < c.length; i += 3) {
    for (let k = 1; k <= samplesPerSpan; k++) {
      const t = k / samplesPerSpan;
      const u = 1 - t;
      const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
      out.push([0, 1].map((d) => w.reduce((sum, v, j) => sum + v * c[i + j][d], 0)) as Pt2);
    }
  }
  return out;
}

/** Sample one entity as a polyline from its start to its end. */
export function sampleEntity(s: Sketch, e: SketchEntity): Pt2[] {
  const pt = (id: string): Pt2 => {
    const p = s.points.find((x) => x.id === id);
    return p ? [p.x, p.y] : [0, 0];
  };
  if (e.kind === 'line') return [pt(e.a), pt(e.b)];
  if (e.kind === 'arc') {
    const c = pt(e.center);
    const st = pt(e.start);
    const en = pt(e.end);
    const r = (Math.hypot(st[0] - c[0], st[1] - c[1]) + Math.hypot(en[0] - c[0], en[1] - c[1])) / 2;
    if (r < 1e-9) return [st, en];
    const a0 = Math.atan2(st[1] - c[1], st[0] - c[0]);
    let a1 = Math.atan2(en[1] - c[1], en[0] - c[0]);
    let sweep = a1 - a0;
    while (sweep <= 0) sweep += Math.PI * 2;
    if (e.clockwise) sweep -= Math.PI * 2;
    if (Math.abs(sweep) < 1e-9) sweep = Math.PI * 2;
    const n = Math.max(4, Math.ceil((Math.abs(sweep) / (Math.PI * 2)) * 64));
    const out: Pt2[] = [];
    for (let i = 0; i <= n; i++) {
      const a = a0 + (sweep * i) / n;
      out.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
    }
    return out;
  }
  return sampleSpline(e.points.map(pt), !!e.closed);
}

/** One closed outline: its entities in order, each with the direction it runs in, and the sampled polygon. */
export interface SketchLoop {
  parts: { entity: SketchEntity; reversed: boolean }[];
  points: Pt2[];
}

/** All closed outlines of the sketch. Open chains and construction entities are skipped. */
export function sketchChains(s: Sketch): SketchLoop[] {
  // Points joined by a coincident constraint count as one point.
  const alias = new Map(s.points.map((p) => [p.id, p.id]));
  const root = (id: string): string => {
    let r = id;
    while (alias.get(r) !== r) r = alias.get(r)!;
    return r;
  };
  for (const c of s.constraints) {
    if (c.kind === 'coincident' && alias.has(c.a) && alias.has(c.b)) alias.set(root(c.a), root(c.b));
  }
  const entities = s.entities.filter((e) => !e.construction && entityEnds(e).every((id) => alias.has(id)) && sampleEntity(s, e).length >= 2);
  const ends = entities.map((e) => {
    const [a, b] = entityEnds(e).map(root);
    return e.kind === 'spline' && e.closed ? [a, a] : [a, b];
  });
  const used = new Set<number>();
  const loops: SketchLoop[] = [];
  for (let seed = 0; seed < entities.length; seed++) {
    if (used.has(seed)) continue;
    used.add(seed);
    const parts: SketchLoop['parts'] = [{ entity: entities[seed], reversed: false }];
    const start = ends[seed][0];
    let current = ends[seed][1];
    // Walk forward along unused entities that touch the current endpoint.
    while (current !== start) {
      const next = entities.findIndex((_, j) => !used.has(j) && ends[j].includes(current));
      if (next < 0) break;
      used.add(next);
      const reversed = ends[next][0] !== current;
      parts.push({ entity: entities[next], reversed });
      current = ends[next][reversed ? 0 : 1];
    }
    if (current !== start) continue;
    const points: Pt2[] = [];
    for (const part of parts) {
      const seg = sampleEntity(s, part.entity);
      if (part.reversed) seg.reverse();
      // The last point of each entity is the first point of the next one.
      points.push(...seg.slice(0, -1));
    }
    if (points.length >= 3 && Math.abs(signedArea(points)) > 1e-4) loops.push({ parts, points });
  }
  return loops;
}

/** All closed loops of the sketch, sampled as polygons. */
export function sketchLoops(s: Sketch): Pt2[][] {
  return sketchChains(s).map((l) => l.points);
}

export function signedArea(p: Pt2[]): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length];
    a += p[i][0] * q[1] - q[0] * p[i][1];
  }
  return a / 2;
}

function pointInPolygon(p: Pt2, poly: Pt2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/**
 * Group closed loops into profiles: an outline and the holes directly inside it.
 * An outline inside a hole is a new profile (an island).
 */
export function sketchProfiles(s: Sketch): { outer: SketchLoop; holes: SketchLoop[] }[] {
  const loops = sketchChains(s).sort((a, b) => Math.abs(signedArea(b.points)) - Math.abs(signedArea(a.points)));
  const parent = loops.map((loop, i) => {
    // Loops are sorted by size, so the last larger loop around this one is its direct parent.
    for (let j = i - 1; j >= 0; j--) if (pointInPolygon(loop.points[0], loops[j].points)) return j;
    return -1;
  });
  const depth: number[] = [];
  parent.forEach((p, i) => (depth[i] = p < 0 ? 0 : depth[p] + 1));
  return loops.flatMap((outer, i) =>
    depth[i] % 2 ? [] : [{ outer, holes: loops.filter((_, j) => parent[j] === i) }],
  );
}

/** Profiles as polygons. Outer loops run counter-clockwise, holes clockwise. */
export function sketchRegions(s: Sketch): SketchRegion[] {
  const turn = (poly: Pt2[], ccw: boolean) => (signedArea(poly) > 0 === ccw ? poly : [...poly].reverse());
  return sketchProfiles(s).map((p) => ({ outer: turn(p.outer.points, true), holes: p.holes.map((h) => turn(h.points, false)) }));
}

/** All polygon contours of the sketch for the manifold kernel: outer loops and holes. */
export function sketchContours(s: Sketch): Pt2[][] {
  const out: Pt2[][] = [];
  for (const r of sketchRegions(s)) {
    out.push(r.outer, ...r.holes);
  }
  return out;
}
