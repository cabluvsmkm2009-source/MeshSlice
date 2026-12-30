import { beforeAll, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { trianglesOfManifold } from '../src/core/direct';
import { getKernel, setKernel } from '../src/core/kernel';
import { rebuildSolid } from '../src/core/rebuild';
import { analyzeMesh, solidFromTriangles } from '../src/core/repair';

beforeAll(async () => {
  const wasm = await Module({ locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm') });
  wasm.setup();
  setKernel(wasm);
});

const M = () => getKernel().Manifold;
const join = (...parts: Float32Array[]) => new Float32Array(parts.flatMap((p) => [...p]));
/** Fixed pseudo-random numbers from 0 to 1. */
const noise =
  (seed = 1) =>
  () =>
    (seed = (seed * 16807) % 2147483647) / 2147483647;

function expectClean(positions: Float32Array, volume: number, within: number) {
  const res = solidFromTriangles(positions)!;
  expect(res).not.toBeNull();
  expect(res.repaired).toBe(true);
  expect(Math.abs(res.manifold.volume() / volume - 1)).toBeLessThan(within);
  const report = analyzeMesh(trianglesOfManifold(res.manifold));
  expect(report.watertight).toBe(true);
  return res;
}

describe('difficult repairs', () => {
  test('fine cracks between all triangles are joined without losing detail', () => {
    const r = noise();
    const soup = trianglesOfManifold(M().sphere(10, 32)).map((v) => v + (r() - 0.5) * 0.006);
    const res = expectClean(soup, M().sphere(10, 32).volume(), 0.002);
    expect(res.rebuiltDetail).toBeUndefined();
  });

  test('a side with a neighbor corner on it closes exactly', () => {
    const box = trianglesOfManifold(M().cube([20, 20, 20]));
    // Split one triangle at the middle of a side; the neighbor keeps the long side.
    const t = [...box.slice(0, 9)];
    const mid = [0, 1, 2].map((k) => (t[k] + t[3 + k]) / 2);
    const soup = join(box.slice(9), new Float32Array([...t.slice(0, 3), ...mid, ...t.slice(6), ...mid, ...t.slice(3)]));
    const res = expectClean(soup, 8000, 1e-5);
    expect(res.rebuiltDetail).toBeUndefined();
  });

  test('two holes that touch in one corner are both closed', () => {
    const ball = trianglesOfManifold(M().sphere(10, 16));
    // Remove two triangles that share only one corner.
    const key = (i: number) => [0, 1, 2].map((k) => ball[i + k].toFixed(3)).join();
    let pair: [number, number] | null = null;
    for (let i = 0; i < ball.length && !pair; i += 9)
      for (let j = i + 9; j < ball.length && !pair; j += 9) {
        const a = [0, 3, 6].map((k) => key(i + k));
        if ([0, 3, 6].filter((k) => a.includes(key(j + k))).length === 1) pair = [i, j];
      }
    const soup = new Float32Array([...ball].filter((_, i) => !pair!.some((p) => i >= p && i < p + 9)));
    const res = expectClean(soup, M().sphere(10, 16).volume(), 1e-4);
    expect(res.holesFilled).toBe(2);
  });

  test('a torn model with random directions and lost triangles is built again', () => {
    const r = noise(7);
    const part = M()
      .cube([30, 20, 10])
      .subtract(M().cylinder(30, 4, 4, 48, true).translate([15, 10, 5]));
    const src = trianglesOfManifold(part.refineToLength(3));
    const out: number[] = [];
    for (let o = 0; o < src.length; o += 9) {
      if (r() < 0.04) continue;
      const t = [...src.slice(o, o + 9)];
      out.push(...(r() < 0.5 ? t : [...t.slice(3, 6), ...t.slice(0, 3), ...t.slice(6)]));
    }
    // Loose pieces inside, as scans have them.
    out.push(5, 5, 5, 8, 5, 6, 5, 8, 5, 22, 8, 3, 25, 8, 6, 22, 12, 4);
    expectClean(new Float32Array(out), part.volume(), 0.03);
    const again = rebuildSolid(new Float32Array(out))!;
    expect(Math.abs(again.manifold.volume() / part.volume() - 1)).toBeLessThan(0.03);
    // The hole through the part stays open and the outside keeps its size.
    expect(again.manifold.genus()).toBe(1);
    const bb = again.manifold.boundingBox();
    expect(bb.max[0] - bb.min[0]).toBeCloseTo(30, 0);
  });

  test('a rebuilt ball is accurate, and a flat sheet is still refused', () => {
    const ball = M().sphere(20, 96);
    const res = rebuildSolid(trianglesOfManifold(ball))!;
    expect(Math.abs(res.manifold.volume() / ball.volume() - 1)).toBeLessThan(0.005);
    const sheet = trianglesOfManifold(M().cube([20, 20, 20])).filter(
      (_, i, a) => a[i - (i % 9) + 2] === 0 && a[i - (i % 9) + 5] === 0 && a[i - (i % 9) + 8] === 0,
    );
    expect(sheet.length).toBeGreaterThan(0);
    expect(solidFromTriangles(sheet)).toBeNull();
  });
});
