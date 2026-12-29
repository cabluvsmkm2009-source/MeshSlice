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

export type SketchEntity =
  | { id: string; kind: 'line'; a: string; b: string }
  | {
      id: string;
      kind: 'arc';
      /** Centre, start and end points. The arc runs counter-clockwise unless clockwise is true. */
      center: string;
      start: string;
      end: string;
      clockwise?: boolean;
    }
  | { id: string; kind: 'spline'; points: string[]; closed?: boolean };

export type SketchConstraint =
  | { id: string; kind: 'horizontal' | 'vertical'; entity: string }
  | { id: string; kind: 'distance'; a: string; b: string; value: number }
  | { id: string; kind: 'radius'; entity: string; value: number }
  | { id: string; kind: 'angle'; entity: string; value: number }
  | { id: string; kind: 'coincident'; a: string; b: string };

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
const nextId = (prefix: string) => `${prefix}${++seq}`;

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

/** A closed circle-like sketch built from four spline spans (or four arc spans). */
export function circleSketch(radius = 15, kind: 'arcs' | 'splines' = 'arcs'): Sketch {
  const r = Math.max(0.1, Number.isFinite(radius) ? radius : 15);
  const n = 4;
  const ids = Array.from({ length: n }, () => nextId('p'));
  const edges: SketchEntity[] = [];
  const cons: SketchConstraint[] = [];
  if (kind === 'arcs') {
    // Four quarter arcs around a fixed centre point.
    const center = nextId('p');
    const points: SketchPoint[] = [{ id: center, x: 0, y: 0, fixed: true }];
    for (let i = 0; i < n; i++) {
      const a = (Math.PI / 2) * i;
      points.push({ id: ids[i], x: r * Math.cos(a), y: r * Math.sin(a) });
    }
    // Arcs need start, end and centre; the centre is shared by all four spans.
    for (let i = 0; i < n; i++) {
      const start = ids[i];
      const end = ids[(i + 1) % n];
      // Reuse the shared centre point. The arc sweeps counter-clockwise from start to end.
      edges.push({ id: nextId('e'), kind: 'arc', center, start, end });
      cons.push({ id: nextId('c'), kind: 'radius', entity: edges[edges.length - 1].id, value: r });
    }
    return solveSketch({ points, entities: edges, constraints: cons });
  }
  const points: SketchPoint[] = ids.map((id, i) => {
    const a = (Math.PI / 2) * i;
    return { id, x: r * Math.cos(a), y: r * Math.sin(a) };
  });
  const spline: SketchEntity = { id: nextId('e'), kind: 'spline', points: [...ids, ids[0]], closed: true };
  edges.push(spline);
  return solveSketch({ points, entities: edges, constraints: cons });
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
  const constraints = s.constraints.filter((c) => !('entity' in c && c.entity === entityId));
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
      if (c.kind === 'coincident' || c.kind === 'distance') return true;
      return entities.some((e) => e.id === c.entity);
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
  target: { entity?: string; a?: string; b?: string; value?: number },
): { sketch: Sketch; error?: string } {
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
    }
  }
  // Arcs keep start and end on the same circle, also when no radius dimension exists.
  for (const e of s.entities) {
    if (e.kind !== 'arc') continue;
    const ctr = read(e.center);
    const st = read(e.start);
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
  const tolerance = 1e-7;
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

function entityEnds(e: SketchEntity): [string, string] {
  if (e.kind === 'line') return [e.a, e.b];
  if (e.kind === 'arc') return [e.start, e.end];
  const pts = e.points;
  return [pts[0], pts[pts.length - 1]];
}

function catmull(pts: Pt2[], samplesPerSpan = 12): Pt2[] {
  if (pts.length < 2) return pts;
  const out: Pt2[] = [];
  const p = (i: number) => pts[Math.max(0, Math.min(pts.length - 1, i))];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = p(i - 1);
    const p1 = p(i);
    const p2 = p(i + 1);
    const p3 = p(i + 2);
    for (let k = 0; k < samplesPerSpan; k++) {
      const t = k / samplesPerSpan;
      const t2 = t * t;
      const t3 = t2 * t;
      out.push([
        0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
      ]);
    }
  }
  out.push(pts[pts.length - 1]);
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
  let pts = e.points.map(pt);
  if (e.closed && pts.length > 2) pts = [...pts, pts[0]];
  return catmull(pts);
}

/** All closed loops of the sketch, sampled as polygons. Open chains are skipped. */
export function sketchLoops(s: Sketch): Pt2[][] {
  const live = s.points;
  const liveIds = new Set(live.map((p) => p.id));
  const entities = s.entities.filter((e) => entityEnds(e).every((id) => liveIds.has(id)) && sampleEntity(s, e).length >= 2);
  const used = new Set<number>();
  const loops: Pt2[][] = [];
  for (let seed = 0; seed < entities.length; seed++) {
    if (used.has(seed)) continue;
    used.add(seed);
    const first = entities[seed];
    const [firstStart, firstEnd] = entityEnds(first);
    // A closed single entity (closed spline) is a loop on its own.
    const single = sampleEntity(s, first);
    let pts: Pt2[] = [...single];
    let startPoint = firstStart;
    let current = firstEnd;
    let closed = firstStart === firstEnd;
    if (!closed) {
      // Walk forward along unused entities that touch the current endpoint.
      for (let guard = 0; guard < entities.length + 1 && !closed; guard++) {
        let nextIdx = -1;
        let reversed = false;
        for (let j = 0; j < entities.length; j++) {
          if (used.has(j)) continue;
          const [a, b] = entityEnds(entities[j]);
          if (a === current) {
            nextIdx = j;
            reversed = false;
            break;
          }
          if (b === current) {
            nextIdx = j;
            reversed = true;
            break;
          }
        }
        if (nextIdx < 0) break;
        used.add(nextIdx);
        const ent = entities[nextIdx];
        let seg = sampleEntity(s, ent);
        if (reversed) seg = [...seg].reverse();
        // Drop the shared joint point, then add the rest.
        pts = [...pts, ...seg.slice(1)];
        const [a, b] = entityEnds(ent);
        current = reversed ? a : b;
        if (current === startPoint) closed = true;
      }
    }
    if (!closed) continue;
    // The closing step returns to the first point; drop the duplicate.
    if (pts.length > 1) {
      const a = pts[0];
      const b = pts[pts.length - 1];
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6) pts.pop();
    }
    if (pts.length >= 3) {
      const area = Math.abs(signedArea(pts));
      if (area > 1e-4) loops.push(pts);
    }
  }
  return loops;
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

function loopCentroid(poly: Pt2[]): Pt2 {
  let x = 0;
  let y = 0;
  for (const p of poly) {
    x += p[0];
    y += p[1];
  }
  return [x / poly.length, y / poly.length];
}

/**
 * Split closed loops into regions: the largest loops are outer boundaries and loops inside
 * them are holes. Outer loops run counter-clockwise, holes clockwise.
 */
export function sketchRegions(s: Sketch): SketchRegion[] {
  const loops = sketchLoops(s);
  const oriented = loops.map((poly) => (signedArea(poly) < 0 ? [...poly].reverse() : poly));
  oriented.sort((a, b) => Math.abs(signedArea(b)) - Math.abs(signedArea(a)));
  const regions: SketchRegion[] = [];
  for (let i = 0; i < oriented.length; i++) {
    const poly = oriented[i];
    const c = loopCentroid(poly);
    // A loop inside an earlier (larger) outer loop is a hole of that region.
    let parent = -1;
    for (let j = 0; j < i; j++) {
      if (pointInPolygon(c, oriented[j])) {
        parent = j;
        break;
      }
    }
    if (parent >= 0) {
      // Place the hole in its immediate parent (the smallest loop that contains it).
      let best = parent;
      for (let j = parent + 1; j < i; j++) {
        if (Math.abs(signedArea(oriented[j])) < Math.abs(signedArea(oriented[best])) && pointInPolygon(c, oriented[j])) best = j;
      }
      regions[best].holes.push([...poly].reverse());
    } else {
      regions.push({ outer: poly, holes: [] });
    }
  }
  return regions;
}

/** All polygon contours of the sketch for the manifold kernel: outer loops and holes. */
export function sketchContours(s: Sketch): Pt2[][] {
  const out: Pt2[][] = [];
  for (const r of sketchRegions(s)) {
    out.push(r.outer, ...r.holes);
  }
  return out;
}
