import { describe, expect, test } from 'bun:test';
import { addSketchConstraint, emptySketch, sampleEntity, sketchIsSolved, sketchProfiles, type Pt2 } from '../src/core/sketch';
import { drag, drawArc, drawCircle, drawLine, drawRectangle, drawSpline, joinPoints, pointOf, setDimension } from '../src/core/sketchEdit';

const near = (a: Pt2, b: Pt2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const start = emptySketch();

describe('drawing in a sketch', () => {
  test('an arc passes through the third click on both sides', () => {
    for (const through of [
      [5, 5],
      [5, -5],
      [5, 12],
      [5, -1],
    ] as Pt2[]) {
      const s = drawArc(start, { at: [0, 0] }, { at: [10, 0] }, through);
      const pts = sampleEntity(s, s.entities[0]);
      const gap = Math.min(
        ...pts.slice(1).map((p, i) => {
          const a = pts[i];
          const t = Math.max(0, Math.min(1, ((through[0] - a[0]) * (p[0] - a[0]) + (through[1] - a[1]) * (p[1] - a[1])) / near(a, p) ** 2));
          return near(through, [a[0] + (p[0] - a[0]) * t, a[1] + (p[1] - a[1]) * t]);
        }),
      );
      expect(gap).toBeLessThan(0.05);
      expect(near(pts[0], [0, 0])).toBeLessThan(1e-6);
      expect(near(pts[pts.length - 1], [10, 0])).toBeLessThan(1e-6);
    }
  });

  test('rectangle, circle and closed curve are closed outlines', () => {
    expect(sketchProfiles(drawRectangle(start, { at: [1, 1] }, { at: [9, 5] }))).toHaveLength(1);
    expect(sketchProfiles(drawCircle(start, { at: [1, 1] }, [4, 1]))).toHaveLength(1);
    expect(sketchProfiles(drawSpline(start, [{ at: [0, 0] }, { at: [10, 0] }, { at: [5, 8] }], true))).toHaveLength(1);
  });

  test('dragging keeps the rules and sizes', () => {
    let s = drawRectangle(start, { at: [5, 5] }, { at: [25, 15] });
    const e = s.entities[0] as { a: string; b: string };
    s = addSketchConstraint(s, 'distance', { a: e.a, b: e.b, value: near(pointOf(s, e.a), pointOf(s, e.b)) }).sketch;
    const width = near(pointOf(s, e.a), pointOf(s, e.b));
    const moved = drag(s, e.b, pointOf(s, e.b), [40, 30]);
    expect(sketchIsSolved(moved)).toBe(true);
    expect(near(pointOf(moved, e.a), pointOf(moved, e.b))).toBeCloseTo(width, 6);
    expect(sketchProfiles(moved)).toHaveLength(1);
  });

  test('a circle moves with its centre and grows with its edge', () => {
    const s = drawCircle(start, { at: [10, 10] }, [15, 10]);
    const c = s.entities[0] as { center: string; start: string };
    const moved = drag(s, c.center, [10, 10], [20, 12]);
    expect(near(pointOf(moved, c.center), [20, 12])).toBeLessThan(1e-6);
    expect(near(pointOf(moved, c.center), pointOf(moved, c.start))).toBeCloseTo(5, 6);
    const grown = drag(s, c.start, [15, 10], [10, 18]);
    expect(near(pointOf(grown, c.center), pointOf(grown, c.start))).toBeCloseTo(8, 6);
  });

  test('sizes that make no sense are refused, and open ends can be joined', () => {
    let s = drawLine(drawLine(start, { at: [1, 1] }, { at: [10, 1] }), { at: [10.4, 1.2] }, { at: [10, 9] });
    const [p, q] = s.entities as { a: string; b: string }[];
    const joined = joinPoints(s, p.b, q.a);
    expect(joined.error).toBeFalsy();
    expect((joined.sketch.entities[1] as { a: string }).a).toBe(p.b);
    s = addSketchConstraint(s, 'distance', { a: p.a, b: p.b, value: 9 }).sketch;
    const id = s.constraints.find((c) => c.kind === 'distance')!.id;
    for (const bad of [NaN, -4, 0]) {
      const res = setDimension(s, id, bad);
      expect(res.error).toBeTruthy();
      expect(res.sketch).toBe(s);
    }
  });
});
