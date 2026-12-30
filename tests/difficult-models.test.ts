import { beforeAll, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module, { type Manifold } from 'manifold-3d';
import { trianglesOfManifold } from '../src/core/direct';
import { getKernel, setKernel } from '../src/core/kernel';
import { chooseOrientation } from '../src/core/preflight';
import { rebuildSolid } from '../src/core/rebuild';
import { splitToFitBed } from '../src/core/split';

beforeAll(async () => {
  const wasm = await Module({ locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm') });
  wasm.setup();
  setKernel(wasm);
});

const M = () => getKernel().Manifold;
const box = (x: number, y: number, z: number, at: [number, number, number] = [0, 0, 0]) => M().cube([x, y, z]).translate(at);
const best = (m: Manifold, maxHeight?: number) => chooseOrientation(trianglesOfManifold(m), 50, maxHeight)!;

describe('orientation of difficult models', () => {
  test('a cone stands on its base, not on its tip or side', () => {
    const cone = M().cylinder(40, 15, 0, 64).rotate([130, 20, 0]);
    const down = best(cone);
    expect(down.height).toBeCloseTo(40, 1);
    expect(down.overhangArea).toBeLessThan(1);
  });

  test('a tilted bracket lies flat even when it has many small triangles', () => {
    const bracket = box(60, 30, 6)
      .add(box(6, 30, 50))
      .refineToLength(1.5);
    const count = bracket.numTri();
    expect(count).toBeGreaterThan(8000);
    const c = best(bracket.rotate([33, 48, 12]));
    // On its side the profile needs no support and stays low.
    expect(c.overhangArea).toBeLessThan(20);
    expect(c.height).toBeCloseTo(30, 1);
  });

  test('it does not balance a leaning model where it would fall over', () => {
    // A narrow foot far away from the weight.
    const m = box(4, 4, 30).add(box(60, 40, 8, [0, 0, 30]));
    const c = best(m);
    expect(c.normal[2]).toBeGreaterThan(0.99);
    expect(c.height).toBeCloseTo(38, 3);
  });

  test('a print height limit is respected', () => {
    const post = M().cylinder(120, 12, 12, 48);
    expect(best(post, 100).height).toBeLessThan(100);
  });
});

describe('splitting difficult models', () => {
  const bed = { bedX: 80, bedY: 80, bedZ: 80 };
  const total = (parts: Manifold[]) => parts.reduce((sum, p) => sum + p.volume(), 0);
  const fits = (parts: Manifold[]) => parts.every((p) => [0, 1, 2].every((k) => p.boundingBox().max[k] - p.boundingBox().min[k] <= 80.01));

  test('cuts miss a hole in the middle', () => {
    const plate = box(120, 40, 10).subtract(M().cylinder(20, 14, 14, 48).translate([60, 20, -5]));
    const even = splitToFitBed(plate, { ...bed });
    const smart = splitToFitBed(plate, { ...bed, smart: true });
    expect(smart.cuts).toEqual(even.cuts);
    expect(smart.pieces).toHaveLength(2);
    expect(fits(smart.pieces)).toBe(true);
    expect(total(smart.pieces)).toBeCloseTo(plate.volume(), 1);
    // One part has the whole hole.
    expect(smart.pieces.map((p) => p.genus()).sort()).toEqual([0, 1]);
    expect(even.pieces.map((p) => p.genus())).toEqual([0, 0]);
  });

  test('cuts do not leave a thin layer at a step', () => {
    // The even cut is exactly on the face where the thick part starts.
    const m = box(60, 30, 10).add(box(60, 30, 40, [60, 0, 0]));
    const smart = splitToFitBed(m, { ...bed, smart: true });
    const cut = smart.pieces[0].boundingBox().max[0];
    expect(Math.abs(cut - 60)).toBeGreaterThan(3);
  });

  test('bits that lose their connection become their own parts', () => {
    // A long comb: a cut along Z separates the teeth from the back.
    const comb = box(70, 10, 20)
      .add(box(8, 10, 100))
      .add(box(8, 10, 100, [30, 0, 0]))
      .add(box(8, 10, 100, [62, 0, 0]));
    const smart = splitToFitBed(comb, { ...bed, smart: true });
    expect(smart.pieces.length).toBeGreaterThan(2);
    expect(smart.pieces.every((p) => p.decompose().length === 1)).toBe(true);
    expect(total(smart.pieces)).toBeCloseTo(comb.volume(), 1);
  });

  test('a plain block is still cut into equal parts, and joints still work', () => {
    const smart = splitToFitBed(box(200, 40, 40), { ...bed, smart: true, joint: 'pins' });
    expect(smart.pieces).toHaveLength(3);
    expect(smart.joints).toBeGreaterThan(1);
    expect(fits(smart.pieces)).toBe(true);
    const lengths = smart.pieces.map((p) => p.boundingBox().max[0] - p.boundingBox().min[0]);
    expect(Math.min(...lengths)).toBeGreaterThan(60);
  });

  test('tight sizes still fit the bed', () => {
    const smart = splitToFitBed(box(227.9, 30, 30), { ...bed, smart: true });
    expect(smart.pieces).toHaveLength(3);
    expect(fits(smart.pieces)).toBe(true);
  });
});

test('a rebuilt model keeps the empty space inside', () => {
  const hollow = box(30, 30, 30).subtract(box(20, 20, 20, [5, 5, 5]));
  const res = rebuildSolid(trianglesOfManifold(hollow))!;
  expect(Math.abs(res.manifold.volume() / hollow.volume() - 1)).toBeLessThan(0.02);
});
