import { beforeAll, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { setKernel, getKernel } from '../src/core/kernel';
import { JOINT_STYLES, splitToFitBed } from '../src/core/split';
import { analyzeMesh } from '../src/core/repair';
import { trianglesOfManifold } from '../src/core/direct';

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

function cube(size: [number, number, number], at: [number, number, number] = [0, 0, 0]) {
  return getKernel().Manifold.cube(size, true).translate(at);
}

const volumeSum = (pieces: { volume(): number }[]) => pieces.reduce((sum, p) => sum + p.volume(), 0);

describe('split to fit bed', () => {
  test('a model that fits is not split', () => {
    const res = splitToFitBed(cube([30, 30, 30]), { bedX: 220, bedY: 220, bedZ: 250 });
    expect(res.fits).toBe(true);
    expect(res.pieces.length).toBe(0);
    expect(res.size).toEqual([30, 30, 30]);
  });

  test('flat cut splits a long cube in two parts that fit and keeps the volume', () => {
    const solid = cube([100, 40, 20]);
    const res = splitToFitBed(solid, { bedX: 80, bedY: 80, bedZ: 80, joint: 'none' });
    expect(res.fits).toBe(false);
    expect(res.cuts).toEqual([1, 0, 0]);
    expect(res.joints).toBe(0);
    expect(res.pieces.length).toBe(2);
    for (const p of res.pieces) {
      const bb = p.boundingBox();
      expect(bb.max[0] - bb.min[0]).toBeCloseTo(50, 3);
      expect(bb.max[1] - bb.min[1]).toBeCloseTo(40, 3);
      expect(bb.max[2] - bb.min[2]).toBeCloseTo(20, 3);
    }
    expect(volumeSum(res.pieces)).toBeCloseTo(80000, 1);
  });

  test('pins add pins to one part and matching holes to the other', () => {
    const res = splitToFitBed(cube([100, 40, 20]), { bedX: 80, bedY: 80, bedZ: 80, joint: 'pins', gap: 0.25 });
    expect(res.cuts).toEqual([1, 0, 0]);
    expect(res.joints).toBeGreaterThan(0);
    expect(res.pieces.length).toBe(2);
    const sorted = [...res.pieces].sort((a, b) => a.boundingBox().min[0] - b.boundingBox().min[0]);
    const bbLow = sorted[0].boundingBox();
    const bbHigh = sorted[1].boundingBox();
    // The low part has 6 mm pins that stick out past the cut plane (x = 0).
    expect(bbLow.max[0]).toBeCloseTo(6, 2);
    // The high part keeps its 50 mm width: the holes go into it, not out of it.
    expect(bbHigh.max[0] - bbHigh.min[0]).toBeCloseTo(50, 2);
    const cellVol = 50 * 40 * 20;
    // Added pins: radius 3 mm, 6 mm of protrusion per pin (a polygon is slightly smaller than a circle).
    expect(sorted[0].volume()).toBeGreaterThan(cellVol);
    const added = sorted[0].volume() - cellVol;
    expect(added).toBeGreaterThan(res.joints * Math.PI * 9 * 6 * 0.98);
    expect(added).toBeLessThan(res.joints * Math.PI * 9 * 6);
    // Removed holes: radius 3.25 mm (pin radius + gap), 6.25 mm deep per pin.
    expect(sorted[1].volume()).toBeLessThan(cellVol);
    const removed = cellVol - sorted[1].volume();
    expect(removed).toBeGreaterThan(res.joints * Math.PI * 3.25 * 3.25 * 6.25 * 0.98);
    expect(removed).toBeLessThan(res.joints * Math.PI * 3.25 * 3.25 * 6.25);
  });

  test('tabs add tabs to one part and matching slots to the other', () => {
    const res = splitToFitBed(cube([100, 60, 20]), { bedX: 80, bedY: 80, bedZ: 80, joint: 'tabs', gap: 0.25 });
    expect(res.cuts).toEqual([1, 0, 0]);
    expect(res.joints).toBeGreaterThan(0);
    expect(res.pieces.length).toBe(2);
    const sorted = [...res.pieces].sort((a, b) => a.boundingBox().min[0] - b.boundingBox().min[0]);
    const bbLow = sorted[0].boundingBox();
    expect(bbLow.max[0]).toBeCloseTo(5, 2);
    const cellVol = 50 * 60 * 20;
    // Tabs: 12 wide, 8 high, 5 mm past the cut plane.
    expect(sorted[0].volume() - cellVol).toBeCloseTo(res.joints * 12 * 8 * 5, 1);
    // Slots: 12.5 × 8.5 mm, 5.25 mm deep (tab depth + gap).
    expect(cellVol - sorted[1].volume()).toBeCloseTo(res.joints * 12.5 * 8.5 * 5.25, 1);
  });

  test('a bigger joint gap makes the holes and slots bigger', () => {
    const small = splitToFitBed(cube([100, 40, 20]), { bedX: 80, bedY: 80, bedZ: 80, joint: 'pins', gap: 0.25 });
    const big = splitToFitBed(cube([100, 40, 20]), { bedX: 80, bedY: 80, bedZ: 80, joint: 'pins', gap: 0.75 });
    const highVol = (r: typeof small) => Math.min(...r.pieces.map((p) => p.volume()));
    expect(highVol(big)).toBeLessThan(highVol(small));
    expect(big.joints).toBe(small.joints);
  });

  test('cuts along every axis that is too long', () => {
    const res = splitToFitBed(cube([100, 100, 100]), { bedX: 80, bedY: 80, bedZ: 80, joint: 'none' });
    expect(res.cuts).toEqual([1, 1, 1]);
    expect(res.pieces.length).toBe(8);
    for (const p of res.pieces) {
      const bb = p.boundingBox();
      expect(bb.max[0] - bb.min[0]).toBeCloseTo(50, 3);
      expect(bb.max[1] - bb.min[1]).toBeCloseTo(50, 3);
      expect(bb.max[2] - bb.min[2]).toBeCloseTo(50, 3);
    }
    expect(volumeSum(res.pieces)).toBeCloseTo(100 * 100 * 100, 0);
  });

  test('a model that needs more than 64 parts is refused', () => {
    expect(() => splitToFitBed(cube([100, 100, 100]), { bedX: 20, bedY: 20, bedZ: 20, joint: 'none' })).toThrow(/more than 64/);
  });

  test('a model exactly the bed size is not split, same as the plate check', () => {
    // Bed is 80 along X; the model is exactly 80. With the old margin rule it split.
    const exact = splitToFitBed(cube([80, 40, 20]), { bedX: 80, bedY: 80, bedZ: 80, joint: 'pins' });
    expect(exact.fits).toBe(true);
    expect(exact.pieces.length).toBe(0);
    expect(exact.cuts).toEqual([0, 0, 0]);
    // A hair over the bed is cut.
    const over = splitToFitBed(cube([80.5, 40, 20]), { bedX: 80, bedY: 80, bedZ: 80, joint: 'none' });
    expect(over.fits).toBe(false);
    expect(over.pieces.length).toBe(2);
  });

  test('the cut position moves a single cut, but both parts still fit the bed', () => {
    const shifted = splitToFitBed(cube([100, 40, 20]), { bedX: 80, bedY: 80, bedZ: 80, joint: 'none', cutPosition: 0.3 });
    const widths = shifted.pieces
      .map((p) => {
        const b = p.boundingBox();
        return b.max[0] - b.min[0];
      })
      .sort((a, b) => a - b);
    expect(widths[0]).toBeCloseTo(30, 2);
    expect(widths[1]).toBeCloseTo(70, 2);
    // Too near one end: clamped so the long part is still no more than the usable bed.
    const clamped = splitToFitBed(cube([100, 40, 20]), { bedX: 80, bedY: 80, bedZ: 80, joint: 'none', cutPosition: 0.05 });
    for (const p of clamped.pieces) {
      const b = p.boundingBox();
      expect(b.max[0] - b.min[0]).toBeLessThanOrEqual(76.01);
    }
  });

  test('the joint size sets pin diameter and depth and tab size', () => {
    const res = splitToFitBed(cube([100, 40, 20]), { bedX: 80, bedY: 80, bedZ: 80, joint: 'pins', gap: 0.25, jointSize: 10 });
    expect(res.joints).toBeGreaterThan(0);
    const sorted = [...res.pieces].sort((a, b) => a.boundingBox().min[0] - b.boundingBox().min[0]);
    // 10 mm pins stick 10 mm past the cut plane (x = 0).
    expect(sorted[0].boundingBox().max[0]).toBeCloseTo(10, 2);
    const cellVol = 50 * 40 * 20;
    const added = sorted[0].volume() - cellVol;
    expect(added).toBeGreaterThan(res.joints * Math.PI * 25 * 10 * 0.96);
    expect(added).toBeLessThan(res.joints * Math.PI * 25 * 10);
    // Tabs follow the same base size: width 20, height 13.33, depth 8.33.
    const tabs = splitToFitBed(cube([100, 60, 30]), { bedX: 80, bedY: 80, bedZ: 80, joint: 'tabs', gap: 0.25, jointSize: 9 });
    const tSorted = [...tabs.pieces].sort((a, b) => a.boundingBox().min[0] - b.boundingBox().min[0]);
    expect(tSorted[0].boundingBox().max[0]).toBeCloseTo(7.5, 2);
    expect(tSorted[0].volume() - 50 * 60 * 30).toBeCloseTo(tabs.joints * 18 * 12 * 7.5, 1);
  });

  test('a tapered rod splits into two watertight parts with pins', () => {
    const rod = getKernel().Manifold.cylinder(100, 15, 10, 48, true).rotate([0, 90, 0]);
    const original = rod.volume();
    const flat = splitToFitBed(rod, { bedX: 80, bedY: 80, bedZ: 80, joint: 'none' });
    expect(flat.cuts).toEqual([1, 0, 0]);
    expect(volumeSum(flat.pieces)).toBeCloseTo(original, 0);
    const pinned = splitToFitBed(rod, { bedX: 80, bedY: 80, bedZ: 80, joint: 'pins', gap: 0.25 });
    expect(pinned.pieces.length).toBe(2);
    expect(pinned.joints).toBeGreaterThan(0);
    for (const p of pinned.pieces) {
      const bb = p.boundingBox();
      expect(bb.max[0] - bb.min[0]).toBeLessThanOrEqual(76.01);
      expect(analyzeMesh(trianglesOfManifold(p)).ok).toBe(true);
    }
  });

  test('a non-round frame splits and gets joints on its walls', () => {
    const frame = cube([100, 60, 20]).subtract(cube([40, 20, 40]));
    const original = frame.volume();
    const flat = splitToFitBed(frame, { bedX: 80, bedY: 80, bedZ: 80, joint: 'none' });
    expect(flat.cuts).toEqual([1, 0, 0]);
    expect(volumeSum(flat.pieces)).toBeCloseTo(original, 0);
    const pinned = splitToFitBed(frame, { bedX: 80, bedY: 80, bedZ: 80, joint: 'pins', gap: 0.25 });
    expect(pinned.pieces.length).toBe(2);
    expect(pinned.joints).toBeGreaterThan(0);
    for (const p of pinned.pieces) {
      expect(analyzeMesh(trianglesOfManifold(p)).ok).toBe(true);
    }
  });

  test('plug, dowel and snap connectors split into valid parts', () => {
    const part = cube([100, 40, 20]);
    const cell = 50 * 40 * 20;
    const plug = splitToFitBed(part, { bedX: 80, bedY: 80, bedZ: 80, joint: 'plug', gap: 0.25 });
    expect(plug.pieces.length).toBe(2);
    expect(plug.joints).toBeGreaterThan(0);
    const plugVols = plug.pieces.map((p) => p.volume()).sort((a, b) => a - b);
    expect(plugVols[0]).toBeLessThan(cell);
    expect(plugVols[1]).toBeGreaterThan(cell);
    expect(JOINT_STYLES.find((j) => j.id === 'plug')!.label).toBe('Plug');
    // The plug collar sits in a counterbore in the high part, so that part loses more material than with a plain pin.
    const byX = (r: { pieces: import('manifold-3d').Manifold[] }) =>
      [...r.pieces].sort((a, b) => a.boundingBox().min[0] - b.boundingBox().min[0]);
    const pins = splitToFitBed(part, { bedX: 80, bedY: 80, bedZ: 80, joint: 'pins', gap: 0.25 });
    const plugHigh = byX(plug)[1].volume();
    const pinHigh = byX(pins)[1].volume();
    expect(pinHigh - plugHigh).toBeGreaterThan(2);
    // The low part keeps its collar: it holds more material than the plain pin part.
    expect(byX(plug)[0].volume()).toBeGreaterThan(byX(pins)[0].volume());

    const dowel = splitToFitBed(part, { bedX: 80, bedY: 80, bedZ: 80, joint: 'dowel', gap: 0.25 });
    expect(dowel.joints).toBeGreaterThan(0);
    // Two cut parts plus one loose dowel per joint.
    expect(dowel.pieces.length).toBe(2 + dowel.joints);
    const dowelVols = dowel.pieces.map((p) => p.volume()).sort((a, b) => a - b);
    expect(dowelVols[0]).toBeGreaterThan(0);
    for (const p of dowel.pieces) expect(analyzeMesh(trianglesOfManifold(p)).ok).toBe(true);

    const snap = splitToFitBed(part, { bedX: 80, bedY: 80, bedZ: 80, joint: 'snap', gap: 0.25 });
    expect(snap.pieces.length).toBe(2);
    expect(snap.joints).toBeGreaterThan(0);
    const snapVols = snap.pieces.map((p) => p.volume()).sort((a, b) => a - b);
    expect(snapVols[0]).toBeLessThan(cell);
    expect(snapVols[1]).toBeGreaterThan(cell);
    for (const p of snap.pieces) expect(analyzeMesh(trianglesOfManifold(p)).ok).toBe(true);
  });
});
