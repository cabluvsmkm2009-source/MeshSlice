import { beforeAll, expect, test } from 'bun:test';
import Module from 'manifold-3d';
import { getKernel, setKernel } from '../src/core/kernel';
import { trianglesOfManifold } from '../src/core/direct';
import { edgeTable, indexTriangles, joinEqualCorners, overlappingBoxes, weldCorners } from '../src/core/meshIndex';
import { analyzeMesh, meshProblemParts, solidFromTriangles } from '../src/core/repair';

beforeAll(async () => {
  const wasm = await Module();
  wasm.setup();
  setKernel(wasm);
});

/** Repeatable numbers from 0 to 1. */
function numbers(seed: number): () => number {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

test('corners on one grid point join, and corners further apart do not', () => {
  const { ids, verts } = weldCorners(new Float32Array([1, 2, 3, 1.0004, 2, 3, 1.002, 2, 3, -0, 0, 0, 0, 0, 0]));
  expect([...ids]).toEqual([0, 0, 1, 2, 2]);
  expect(verts.length).toBe(9);
  expect([...joinEqualCorners(new Float32Array([1, 2, 3, 1.0004, 2, 3, 1, 2, 3, -0, 0, 0, 0, 0, 0])).ids]).toEqual([0, 1, 0, 2, 2]);
});

test('shared corners and edges match a plain search on many corners', () => {
  const next = numbers(3);
  const soup = new Float32Array(9 * 4000).map(() => Math.round(next() * 12) / 4);
  const { tris, duplicates, degenerate } = indexTriangles(soup);
  const seen = new Set<string>();
  const edges = new Map<string, number>();
  for (let t = 0; t < tris.length; t += 3) {
    const [a, b, c] = tris.subarray(t, t + 3);
    seen.add([a, b, c].sort((x, y) => x - y).join());
    for (const [p, q] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      const key = [Math.min(p, q), Math.max(p, q)].join();
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  expect(seen.size).toBe(tris.length / 3);
  expect(tris.length / 3 + duplicates + degenerate).toBe(4000);
  const found = edgeTable(tris);
  expect(found.count).toBe(edges.size);
  expect([...found.uses.subarray(0, found.count)]).toEqual([...edges.values()]);
});

test('every pair of touching boxes is found once', () => {
  const next = numbers(5);
  const n = 700;
  const verts = new Float32Array(n * 9);
  for (let t = 0; t < n; t++) {
    const at = [next() * 30, next() * 30, next() * 4];
    for (let k = 0; k < 9; k++) verts[t * 9 + k] = at[k % 3] + next() * (t % 50 === 0 ? 15 : 2);
  }
  const tris = new Uint32Array(n * 3).map((_, i) => i);
  const found: string[] = [];
  const boxes = overlappingBoxes(verts, tris, (a, b) => found.push([Math.min(a, b), Math.max(a, b)].join()));
  const expected: string[] = [];
  for (let a = 0; a < n; a++)
    for (let b = a + 1; b < n; b++)
      if ([0, 1, 2].every((k) => boxes[a * 6 + k] <= boxes[b * 6 + 3 + k] && boxes[b * 6 + k] <= boxes[a * 6 + 3 + k]))
        expected.push([a, b].join());
  expect(expected.length).toBeGreaterThan(500);
  expect(found.sort()).toEqual(expected.sort());
});

test('triangles too small for the grid do not stop a closed model', () => {
  // A ball of 1 mm with 160 rings: the corners around the poles are closer together than 0.001 mm.
  const n = 160;
  const at = (i: number, j: number) => {
    const a = (Math.PI * i) / n;
    const b = (2 * Math.PI * (j % n)) / n;
    const s = i === 0 || i === n ? 0 : Math.sin(a);
    return [s * Math.cos(b), s * Math.sin(b), 1 - Math.cos(a)];
  };
  const out: number[] = [];
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      if (i < n - 1) out.push(...at(i, j), ...at(i + 1, j + 1), ...at(i + 1, j));
      if (i > 0) out.push(...at(i, j), ...at(i, j + 1), ...at(i + 1, j + 1));
    }
  const soup = Float32Array.from(out);
  const report = analyzeMesh(soup);
  expect(report.degenerateTriangles).toBeGreaterThan(0);
  expect(meshProblemParts(report)).toEqual([]);
  expect(report.ok).toBe(true);
});

test('a solid with a side that passes through it is cleaned without a rough rebuild', () => {
  const { Manifold } = getKernel();
  const a = trianglesOfManifold(Manifold.cube([10, 10, 10]));
  const b = trianglesOfManifold(Manifold.cube([10, 10, 10]).translate([5, 5, 5]));
  const both = new Float32Array(a.length + b.length);
  both.set(a);
  both.set(b, a.length);
  const solid = solidFromTriangles(both);
  expect(solid?.rebuiltDetail).toBeUndefined();
  expect(solid?.selfIntersections).toBeGreaterThan(0);
  expect(solid?.manifold.volume()).toBeCloseTo(2000 - 125, 1);
});
