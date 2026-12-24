import { describe, expect, test } from 'bun:test';
import { fitCamera } from '../src/renderer/viewport/focus';

describe('focus camera fit', () => {
  test('a larger object needs more distance; a narrow window needs more room', () => {
    const small = fitCamera(10, 42, 1.6, 155);
    const big = fitCamera(20, 42, 1.6, 155);
    expect(big.distance).toBeCloseTo(small.distance * 2, 5);
    const wide = fitCamera(10, 42, 2.4, 155);
    expect(small.distance).toBeCloseTo(wide.distance, 5);
    const narrow = fitCamera(10, 42, 0.5, 155);
    expect(narrow.distance).toBeGreaterThan(small.distance);
    // The object's bounding sphere fits inside the vertical field of view, with the margin left over.
    const halfFov = (42 * Math.PI) / 360;
    expect(Math.asin(10 / small.distance)).toBeLessThan(halfFov);
    // The near plane stays in front of the camera, and the far plane covers the view.
    expect(small.near).toBeGreaterThan(0);
    expect(small.near).toBeLessThan(small.distance);
    expect(small.far).toBeGreaterThan(small.distance);
    expect(small.minDistance).toBeLessThan(small.distance);
    expect(small.maxDistance).toBeGreaterThan(small.distance);
  });

  test('a tiny object can be zoomed in close; orbit limits follow the object', () => {
    const tiny = fitCamera(0.5, 42, 1.6, 155);
    expect(tiny.distance).toBeLessThan(5);
    expect(tiny.minDistance).toBeLessThan(0.5);
    expect(tiny.near).toBeLessThan(0.1);
    expect(tiny.maxDistance).toBeGreaterThanOrEqual(155 * 8);
  });

  test('bad inputs still give finite, positive values', () => {
    const fit = fitCamera(0, 180, 0, 0);
    for (const v of [fit.distance, fit.near, fit.far, fit.minDistance, fit.maxDistance]) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThan(0);
    }
  });
});
