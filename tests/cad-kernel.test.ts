import { beforeAll, describe, expect, test } from 'bun:test';
import initOpenCascade from 'replicad-opencascadejs';
import * as rc from 'replicad';
import { buildPart, FeatureError, meshPart, readStep, startKernel, writeStep } from '../electron/cad-kernel';
import { edgeRef, faceRef, nearestPartEdge, type CadFeature, type FeatureOf, type PartMesh } from '../src/core/cadPart';
import { defaultCadOperation } from '../src/core/cad';
import {
  addSketchCircle,
  addSketchConstraint,
  circleSketch,
  emptySketch,
  rectangleSketch,
  signedArea,
  sketchLoops,
  type Sketch,
} from '../src/core/sketch';
import type { Vec3 } from '../src/core/types';

beforeAll(async () => {
  startKernel(await (initOpenCascade as unknown as () => Promise<Parameters<typeof startKernel>[0]>)());
}, 60_000);

const build = (features: CadFeature[]) => meshPart(buildPart(features));
const valid = (features: CadFeature[]) => new (rc.getOC().BRepCheck_Analyzer)(buildPart(features).shape.wrapped).IsValid();

function solid(id: string, sketch: Sketch, patch: Partial<FeatureOf<'solid'>> = {}): FeatureOf<'solid'> {
  return {
    id,
    kind: 'solid',
    sketch,
    op: { ...defaultCadOperation('extrude'), height: 10 } as never,
    plane: { base: 'XY', offset: 0 },
    mode: 'add',
    ...patch,
  };
}

function box(m: PartMesh): [Vec3, Vec3] {
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  m.positions.forEach((v, i) => {
    lo[i % 3] = Math.min(lo[i % 3], v);
    hi[i % 3] = Math.max(hi[i % 3], v);
  });
  return [lo, hi];
}

/** Volume inside the triangles: right only when the mesh is closed and faces outward. */
function meshVolume(m: PartMesh): number {
  let v = 0;
  const p = m.positions;
  for (let i = 0; i < p.length; i += 9) {
    v +=
      (p[i] * (p[i + 4] * p[i + 8] - p[i + 5] * p[i + 7]) -
        p[i + 1] * (p[i + 3] * p[i + 8] - p[i + 5] * p[i + 6]) +
        p[i + 2] * (p[i + 3] * p[i + 7] - p[i + 4] * p[i + 6])) /
      6;
  }
  return v;
}

const topFace = (m: PartMesh, z: number) => m.faces.find((f) => f.frame && f.frame.n[2] > 0.99 && Math.abs(f.at[2] - z) < 1e-6)!;
const edgeAt = (m: PartMesh, p: Vec3) => {
  const e = nearestPartEdge(m, p, 0.5);
  if (!e) throw new Error(`no edge at ${p}`);
  return edgeRef(e);
};

function constrain(...args: Parameters<typeof addSketchConstraint>): Sketch {
  const { sketch, error } = addSketchConstraint(...args);
  if (error) throw new Error(error);
  return sketch;
}

/** An L bracket: a side outline with a width, holes in both legs, and rounded edges. */
function bracket(): CadFeature[] {
  const points: [number, number][] = [
    [0, 0],
    [50, 0],
    [50, 6],
    [6, 6],
    [6, 40],
    [0, 40],
  ];
  const sketch: Sketch = {
    points: points.map(([x, y], i) => ({ id: `p${i}`, x, y, fixed: i === 0 })),
    entities: points.map((_, i) => ({ id: `l${i}`, kind: 'line', a: `p${i}`, b: `p${(i + 1) % 6}` })),
    constraints: [],
  };
  let s = sketch;
  for (let i = 0; i < 6; i++) s = constrain(s, i % 2 ? 'vertical' : 'horizontal', { entity: `l${i}` });
  s = constrain(s, 'distance', { a: 'p0', b: 'p1', value: 50 });
  s = constrain(s, 'distance', { a: 'p1', b: 'p2', value: 6 });
  s = constrain(s, 'distance', { a: 'p4', b: 'p5', value: 6 });
  s = constrain(s, 'distance', { a: 'p5', b: 'p0', value: 40 });
  const base = solid('f1', s, { plane: { base: 'XZ', offset: 0 }, op: { ...defaultCadOperation('extrude'), height: 30 } as never });
  let m = build([base]);
  const leg = topFace(m, 6);
  const hole: CadFeature = {
    id: 'f2',
    kind: 'hole',
    face: faceRef(leg),
    points: [
      [20, -8],
      [20, -22],
    ],
    diameter: 5,
    depth: 5,
    through: true,
    head: 'counterbore',
    headDiameter: 9,
    headDepth: 2,
  };
  m = build([base, hole]);
  const inner = edgeAt(m, [6, -15, 6]);
  const tip = edgeAt(m, [50, 0, 3]);
  const tip2 = edgeAt(m, [50, -30, 3]);
  return [base, hole, { id: 'f3', kind: 'round', edges: [inner], size: 4 }, { id: 'f4', kind: 'round', edges: [tip, tip2], size: 5 }];
}

describe('CAD engine', () => {
  test('extrudes a rectangle with a round hole as true curves', () => {
    const m = build([solid('f1', addSketchCircle(rectangleSketch(40, 30), [0, 0], 5))]);
    expect(m.volume).toBeCloseTo((40 * 30 - Math.PI * 25) * 10, 3);
    expect(m.faces.map((f) => f.type).filter((t) => t !== 'PLANE')).toEqual(['CYLINDRE']);
    expect(meshVolume(m) / m.volume).toBeCloseTo(1, 3);
    const b = box(m);
    expect(b[1][2]).toBeCloseTo(10, 5);
    expect(b[0][2]).toBeCloseTo(0, 5);
  });

  test('builds on every main plane without mirroring', () => {
    for (const base of ['XY', 'XZ', 'YZ'] as const) {
      const m = build([solid('f1', rectangleSketch(40, 30), { plane: { base, offset: 5 } })]);
      expect(meshVolume(m)).toBeCloseTo(12000, 2);
    }
  });

  test('draft, twist, revolve, sweep and loft', () => {
    const rect = rectangleSketch(40, 30);
    const op = (o: object) => solid('f1', rect, { op: o as never });
    const draft = build([op({ kind: 'extrude', height: 10, twistDegrees: 0, draftAngle: 45 })]);
    // A truncated pyramid from 40x30 to 20x10.
    expect(draft.volume).toBeCloseTo((10 / 3) * (1200 + 200 + Math.sqrt(1200 * 200)), -3);
    expect(box(draft)[1][0]).toBeCloseTo(20, 3);
    expect(build([op({ kind: 'extrude', height: 10, twistDegrees: 45, draftAngle: 0 })]).volume / 12000).toBeCloseTo(1, 2);
    const ring = circleSketch(5);
    const moved: Sketch = { ...ring, points: ring.points.map((p) => ({ ...p, x: p.x + 20 })) };
    const torus = build([solid('f1', moved, { plane: { base: 'XZ', offset: 0 }, op: { kind: 'revolve', angle: 360 } as never })]);
    expect(torus.volume).toBeCloseTo(2 * Math.PI ** 2 * 20 * 25, 2);
    expect(torus.faces[0].type).toBe('TORUS');
    const bend = build([solid('f1', ring, { op: { ...defaultCadOperation('sweep'), path: 'arc', radius: 20, angle: 90 } as never })]);
    expect(bend.volume).toBeCloseTo((2 * Math.PI ** 2 * 20 * 25) / 4, 2);
    const small = circleSketch(2);
    const spring = build([
      solid('f1', small, { op: { ...defaultCadOperation('sweep'), path: 'helix', radius: 15, length: 30, turns: 3 } as never }),
    ]);
    const wire = 3 * Math.hypot(2 * Math.PI * 15, 10);
    expect(spring.volume / (Math.PI * 4 * wire)).toBeCloseTo(1, 1);
    const loft = build([op({ kind: 'loft', height: 20, midScale: 1, topScale: 0.5, twistDegrees: 0, sections: 2 })]);
    expect(loft.volume).toBeCloseTo((20 / 3) * (1200 + 300 + 600), 0);
  });

  test('splines keep a smooth outline', () => {
    const sketch = circleSketch(15, 'splines');
    const m = build([solid('f1', sketch)]);
    const area = Math.abs(signedArea(sketchLoops(sketch)[0])) * 10;
    // The preview is a polygon inside the smooth curve, so the real part is a little larger.
    expect(m.volume / area).toBeGreaterThan(1);
    expect(m.volume / area).toBeLessThan(1.02);
    expect(meshVolume(m) / m.volume).toBeCloseTo(1, 2);
  });

  test('cuts into a face, cuts through, and keeps the overlap', () => {
    const base = solid('f1', rectangleSketch(40, 30));
    const face = faceRef(topFace(build([base]), 10));
    const pocket = solid('f2', rectangleSketch(10, 10), {
      plane: { on: face },
      mode: 'cut',
      op: { ...defaultCadOperation('extrude'), height: 3 } as never,
    });
    expect(build([base, pocket]).volume).toBeCloseTo(12000 - 300, 3);
    expect(build([base, { ...pocket, through: true }]).volume).toBeCloseTo(12000 - 1000, 3);
    expect(build([base, { ...pocket, mode: 'add' }]).volume).toBeCloseTo(12300, 3);
    expect(build([base, { ...pocket, mode: 'intersect' }]).volume).toBeCloseTo(300, 3);
    expect(() => build([base, { ...pocket, flip: true }])).toThrow(/does not touch/);
  });

  test('hollows a part, open and closed', () => {
    const base = solid('f1', rectangleSketch(40, 30));
    const face = faceRef(topFace(build([base]), 10));
    expect(build([base, { id: 'f2', kind: 'shell', open: [face], wall: 2 }]).volume).toBeCloseTo(12000 - 36 * 26 * 8, 2);
    expect(build([base, { id: 'f2', kind: 'shell', open: [], wall: 2 }]).volume).toBeCloseTo(12000 - 36 * 26 * 6, 2);
    expect(() => build([base, { id: 'f2', kind: 'shell', open: [], wall: 6 }])).toThrow(/thinner/);
  });

  test('a bracket keeps its holes and rounded edges when its first sketch changes', async () => {
    const features = bracket();
    const before = build(features);
    expect(valid(features)).toBe(true);
    const first = features[0] as FeatureOf<'solid'>;
    const longer: Sketch = constrain(first.sketch, 'distance', { a: 'p0', b: 'p1', value: 70 });
    const thicker = constrain(longer, 'distance', { a: 'p1', b: 'p2', value: 9 });
    const changed: CadFeature[] = [{ ...first, sketch: thicker }, ...features.slice(1)];
    const after = build(changed);
    expect(valid(changed)).toBe(true);
    expect(box(before)[1][0]).toBeCloseTo(50, 4);
    expect(box(after)[1][0]).toBeCloseTo(70, 4);
    const kinds = (m: PartMesh) =>
      m.faces
        .map((f) => f.type)
        .sort()
        .join();
    expect(kinds(after)).toBe(kinds(before));
    // The holes start on the higher face now, and the rounded corners moved with the longer leg.
    const spots = after.faces.filter((f) => f.type === 'CYLINDRE').map((f) => f.at);
    expect(spots.filter((p) => p[0] > 65)).toHaveLength(2);

    const text = await writeStep([{ name: 'Bracket', color: '#3366cc', features: changed }]);
    expect(text).toContain('AUTOMOTIVE_DESIGN');
    expect(text.match(/MANIFOLD_SOLID_BREP\(/g)).toHaveLength(1);
    expect(text.match(/CYLINDRICAL_SURFACE\(/g)!.length).toBeGreaterThanOrEqual(7);
    expect(text).toContain('Bracket');
    const [brep] = await readStep(new TextEncoder().encode(text));
    const back = build([{ id: 'i', kind: 'import', brep, source: 'x.step' }]);
    expect(back.volume).toBeCloseTo(after.volume, 3);
    expect(back.faces).toHaveLength(after.faces.length);
  });

  test('an imported STEP solid takes new holes and rounded edges', async () => {
    const [brep] = await readStep(new Uint8Array(await Bun.file('tests/fixtures/step-cube.step').arrayBuffer()));
    const part: CadFeature = { id: 'i', kind: 'import', brep, source: 'cube.step' };
    const m = build([part]);
    const f = m.faces.find((x) => x.frame && x.frame.n[2] > 0.99)!;
    const e = m.edges.find((x) => x.at[2] > f.at[2] - 1e-6)!;
    const next = build([part, { id: 'r', kind: 'round', edges: [edgeRef(e)], size: 1 }]);
    expect(next.volume).toBeLessThan(m.volume);
    expect(next.faces).toHaveLength(m.faces.length + 1);
  });

  test('names the step that fails', () => {
    const base = solid('f1', rectangleSketch(40, 30));
    const edge = edgeAt(build([base]), [20, 15, 5]);
    try {
      build([base, { id: 'bad', kind: 'round', edges: [edge], size: 100 }]);
      throw new Error('should fail');
    } catch (e) {
      expect(e).toBeInstanceOf(FeatureError);
      expect((e as FeatureError).featureId).toBe('bad');
      expect((e as Error).message).toMatch(/smaller radius/);
    }
    expect(() => build([solid('f1', emptySketch())])).toThrow(/no closed profile/);
    // A step that is turned off is skipped.
    expect(build([base, { id: 'bad', kind: 'round', edges: [edge], size: 100, off: true }]).volume).toBeCloseTo(12000, 3);
  });

  test('export moves, turns and scales the exact part', async () => {
    const base = solid('f1', rectangleSketch(40, 30));
    const matrix = [0, 2, 0, 0, -2, 0, 0, 0, 0, 0, 2, 0, 100, 50, 0, 1];
    const [brep] = await readStep(new TextEncoder().encode(await writeStep([{ name: 'a', color: '#ffffff', features: [base], matrix }])));
    const m = build([{ id: 'i', kind: 'import', brep, source: '' }]);
    const [lo, hi] = box(m);
    expect(lo.map((v) => Math.round(v))).toEqual([70, 10, 0]);
    expect(hi.map((v) => Math.round(v))).toEqual([130, 90, 20]);
  });

  /** The step that cuts a hole into the top of a plate. */
  const holeStep = (id: string, base: CadFeature[], z: number, at: [number, number], diameter: number, depth: number | null) =>
    ({
      id,
      kind: 'hole',
      face: faceRef(topFace(build(base), z)),
      points: [at],
      diameter,
      depth: depth ?? 1,
      through: depth === null,
      head: 'plain',
      headDiameter: 9,
      headDepth: 2,
    }) as FeatureOf<'hole'>;
  const pattern = (source: string, patch: Partial<FeatureOf<'pattern'>>): FeatureOf<'pattern'> => ({
    id: 'p',
    kind: 'pattern',
    source,
    how: 'row',
    axis: 'X',
    count: 3,
    spacing: 10,
    angle: 360,
    center: [0, 0, 0],
    ...patch,
  });
  const drill = Math.PI * 4 * 10;

  test('repeats a hole in a row and in a circle, and the copies follow a change of the hole', () => {
    const base = solid('f1', rectangleSketch(60, 60));
    const hole = holeStep('h', [base], 10, [-20, 0], 4, null);
    const row = [base, hole, pattern('h', { count: 5 })];
    expect(build(row).volume).toBeCloseTo(36000 - 5 * drill, 1);
    expect(valid(row)).toBe(true);
    // A full circle spreads the copies evenly. Part of a circle ends at its angle.
    const ring = build([base, hole, pattern('h', { how: 'circle', axis: 'Z', count: 6 })]);
    expect(ring.volume).toBeCloseTo(36000 - 6 * drill, 1);
    const half = build([base, hole, pattern('h', { how: 'circle', axis: 'Z', count: 3, angle: 180 })]);
    const spots = half.faces.filter((f) => f.type === 'CYLINDRE').map((f) => f.at.slice(0, 2).map(Math.round));
    expect(spots.some(([x, y]) => x === 20 && Math.abs(y) < 1)).toBe(true);
    expect(build([base, { ...hole, diameter: 6 }, pattern('h', { count: 5 })]).volume).toBeCloseTo(36000 - 5 * Math.PI * 9 * 10, 1);
  });

  test('a later step finds a copy again after the number of copies changed', () => {
    const base = solid('f1', rectangleSketch(60, 60));
    const pin = solid('f2', circleSketch(3), { plane: { on: faceRef(topFace(build([base]), 10)) } });
    const with3 = [base, pin, pattern('f2', { count: 3 })];
    const m = build(with3);
    expect(m.volume).toBeCloseTo(36000 + 3 * Math.PI * 9 * 10, 1);
    // The rim of the first copy, which stands at x 10.
    const rim = m.edges.find((e) => Math.abs(e.at[2] - 20) < 1e-6 && Math.abs(e.at[0] - 10) < 3.1)!;
    const bevel: CadFeature = { id: 'b', kind: 'bevel', edges: [edgeRef(rim)], size: 0.5 };
    const cut = m.volume - build([...with3, bevel]).volume;
    expect(cut).toBeGreaterThan(0.5);
    const with2 = [base, pin, pattern('f2', { count: 2 })];
    expect(build(with2).volume - build([...with2, bevel]).volume).toBeCloseTo(cut, 3);
  });

  test('a pattern says what is wrong', () => {
    const base = solid('f1', rectangleSketch(60, 60));
    const hole = holeStep('h', [base], 10, [0, 0], 4, null);
    expect(() => build([base, { ...hole, off: true }, pattern('h', {})])).toThrow(/turned off, deleted/);
    expect(() => build([base, hole, pattern('h', { spacing: 0 })])).toThrow(/distance/);
    expect(() => build([base, hole, pattern('h', { spacing: 200 })])).toThrow(/do not touch/);
    expect(() => build([base, hole, pattern('h', { count: 1 })])).toThrow(/2 to 200/);
  });

  test('cuts threads into rods and holes that stay whole solids', async () => {
    const thread = (m: PartMesh, pitch: number, depth: number, left = false): CadFeature => ({
      id: 't',
      kind: 'thread',
      face: faceRef(m.faces.find((f) => f.type === 'CYLINDRE')!),
      pitch,
      depth,
      left,
    });
    // What a 60 degree groove takes out of a rod (-1) or a hole (+1).
    const removed = (r: number, length: number, pitch: number, depth: number, side: 1 | -1) =>
      ((2 * Math.PI * (r + (side * depth) / 2) * length) / pitch) * depth * (0.88 * pitch - depth * Math.tan(Math.PI / 6));
    for (const [d, length, pitch, depth, left] of [
      [8, 20, 1.25, 0.75, false],
      [20, 30, 2.5, 1.5, true],
    ] as const) {
      const base = solid('f1', circleSketch(d / 2), { op: { ...defaultCadOperation('extrude'), height: length } as never });
      const rod = build([base]);
      const steps = [base, thread(rod, pitch, depth, left)];
      const done = build(steps);
      expect(valid(steps)).toBe(true);
      expect((rod.volume - done.volume) / removed(d / 2, length, pitch, depth, -1)).toBeCloseTo(1, 1);
      expect(meshVolume(done) / done.volume).toBeCloseTo(1, 2);
    }
    const plate = solid('f1', rectangleSketch(30, 30), { op: { ...defaultCadOperation('extrude'), height: 12 } as never });
    // Through the plate, and with a floor that the thread must not cut.
    for (const depth of [null, 8]) {
      const before = [plate, holeStep('h', [plate], 12, [0, 0], 8.5, depth)];
      const m = build(before);
      const steps = [...before, thread(m, 1.5, 0.9)];
      const done = build(steps);
      expect(valid(steps)).toBe(true);
      const ratio = (m.volume - done.volume) / removed(4.25, depth ?? 12, 1.5, 0.9, 1);
      expect(ratio).toBeGreaterThan(depth ? 0.6 : 0.9);
      expect(ratio).toBeLessThan(1.1);
      expect(meshVolume(done) / done.volume).toBeCloseTo(1, 2);
    }
    const rod = solid('f1', circleSketch(4));
    const m = build([rod]);
    expect(() => build([rod, thread(m, 1.25, 1.2)])).toThrow(/at most/);
    expect(() => build([rod, thread(m, 30, 1)])).toThrow(/shorter than one turn/);
    expect(() => build([rod, { ...thread(m, 1, 0.6), face: faceRef(topFace(m, 10)) } as CadFeature])).toThrow(/round face/);
  }, 30_000);

  test('joins, cuts out and overlaps another part that keeps its own steps', async () => {
    const base = solid('f1', rectangleSketch(40, 40));
    const other = [solid('f1', circleSketch(5), { op: { ...defaultCadOperation('extrude'), height: 30 } as never })];
    const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1];
    const combine = (mode: 'add' | 'cut' | 'intersect', patch = {}): CadFeature => ({
      id: 'c',
      kind: 'combine',
      mode,
      name: 'Pin',
      features: other,
      matrix,
      ...patch,
    });
    const disc = Math.PI * 25;
    expect(build([base, combine('add')]).volume).toBeCloseTo(16000 + disc * 20, 1);
    expect(build([base, combine('cut')]).volume).toBeCloseTo(16000 - disc * 10, 1);
    expect(build([base, combine('intersect')]).volume).toBeCloseTo(disc * 10, 1);
    // A pattern can repeat the other part too.
    expect(build([base, combine('cut'), pattern('c', { count: 2, spacing: -20 })]).volume).toBeCloseTo(16000 - disc * 20, 1);
    const far = [...matrix.slice(0, 12), 100, 0, 0, 1];
    for (const mode of ['add', 'cut'] as const) expect(() => build([base, combine(mode, { matrix: far })])).toThrow(/touch/);
    expect(() => build([base, combine('intersect', { matrix: far })])).toThrow(/Nothing is left/);
    const text = await writeStep([{ name: 'a', color: '#ffffff', features: [base, combine('add')] }]);
    expect(text.match(/MANIFOLD_SOLID_BREP\(/g)).toHaveLength(1);
  });
});
