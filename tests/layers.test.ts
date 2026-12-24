import { describe, expect, test } from 'bun:test';
import type { ParsedGcode } from '../src/core/parseGcode';
import { clampLayerIndex, layerStartPoint, parseLayerJump } from '../src/core/layers';

// Two layers with a skipped layer index (0 and 2), like a preview after an empty layer was dropped.
const gapped: ParsedGcode = {
  segments: new Float32Array([
    10, 10, 0.2, 20, 10, 0.2,
    120, 150, 0.6, 140, 150, 0.6,
  ]),
  colors: new Float32Array(12),
  travels: new Float32Array(0),
  layers: [
    { index: 0, z: 0.2, segStart: 0, travelStart: 0 },
    { index: 2, z: 0.6, segStart: 1, travelStart: 0 },
  ],
  segCount: 2,
  travelCount: 0,
};

function expectPoint(p: [number, number, number] | null, x: number, y: number, z: number): void {
  expect(p).not.toBeNull();
  expect(p![0]).toBeCloseTo(x, 5);
  expect(p![1]).toBeCloseTo(y, 5);
  expect(p![2]).toBeCloseTo(z, 5);
}

describe('layer navigation helpers', () => {
  test('layer indexes clamp to the list range', () => {
    expect(clampLayerIndex(0, 150)).toBe(0);
    expect(clampLayerIndex(149, 150)).toBe(149);
    expect(clampLayerIndex(999, 150)).toBe(149);
    expect(clampLayerIndex(-5, 150)).toBe(0);
    expect(clampLayerIndex(Number.NaN, 150)).toBe(0);
    expect(clampLayerIndex(3, 0)).toBe(0);
  });

  test('typed layer numbers round, clamp and reject empty or non-numeric text', () => {
    expect(parseLayerJump('12', 150)).toBe(11);
    expect(parseLayerJump(' 1 ', 150)).toBe(0);
    expect(parseLayerJump('150', 150)).toBe(149);
    expect(parseLayerJump('999', 150)).toBe(149);
    expect(parseLayerJump('0', 150)).toBe(0);
    expect(parseLayerJump('-4', 150)).toBe(0);
    expect(parseLayerJump('3.6', 150)).toBe(3);
    expect(parseLayerJump('1e2', 150)).toBe(99);
    expect(parseLayerJump('999999999999999999999', 150)).toBe(149);
    expect(parseLayerJump('', 150)).toBeNull();
    expect(parseLayerJump('   ', 150)).toBeNull();
    expect(parseLayerJump('abc', 150)).toBeNull();
    expect(parseLayerJump('12abc', 150)).toBeNull();
  });

  test('the layer start point is the first extrusion point of that layer, also with skipped layer indexes', () => {
    expectPoint(layerStartPoint(gapped, 0), 10, 10, 0.2);
    expectPoint(layerStartPoint(gapped, 1), 120, 150, 0.6);
    // List positions are used, so the layer called "2" is the second layer on screen.
    expectPoint(layerStartPoint(gapped, 99), 120, 150, 0.6);
    expectPoint(layerStartPoint(gapped, -3), 10, 10, 0.2);
  });

  test('a layer without extrusion or an empty preview has no start point', () => {
    const empty: ParsedGcode = { ...gapped, segments: new Float32Array(0), layers: [], segCount: 0 };
    expect(layerStartPoint(empty, 0)).toBeNull();
    const badStart: ParsedGcode = {
      ...gapped,
      layers: [{ index: 0, z: 0.2, segStart: 5, travelStart: 0 }],
    };
    expect(layerStartPoint(badStart, 0)).toBeNull();
  });
});
