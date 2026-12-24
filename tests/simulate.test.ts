import { describe, expect, test } from 'bun:test';
import type { ParsedGcode } from '../src/core/parseGcode';
import {
  getPrintTimeline,
  layerAtTime,
  layerStartTime,
  sampleTimeline,
  simPosition,
  SIM_LAYER_OVERHEAD,
  SIM_PRINT_SPEED,
  SIM_TRAVEL_SPEED,
} from '../src/core/simulate';

// Two layers: layer 0 has one 10 mm segment and one 10 mm travel; layer 1 has one 20 mm segment.
const preview: ParsedGcode = {
  segments: new Float32Array([
    0, 0, 0.2, 10, 0, 0.2,
    0, 0, 0.4, 20, 0, 0.4,
  ]),
  colors: new Float32Array(12),
  travels: new Float32Array([0, 0, 0.2, 0, 10, 0.2]),
  layers: [
    { index: 0, z: 0.2, segStart: 0, travelStart: 0 },
    { index: 1, z: 0.4, segStart: 1, travelStart: 1 },
  ],
  segCount: 2,
  travelCount: 1,
};

const RAW_TOTAL =
  SIM_LAYER_OVERHEAD + 10 / SIM_TRAVEL_SPEED + 10 / SIM_PRINT_SPEED + SIM_LAYER_OVERHEAD + 20 / SIM_PRINT_SPEED;

describe('print simulation time line', () => {
  test('segment and layer times follow the path lengths and overhead', () => {
    const tl = getPrintTimeline(preview);
    expect(tl.totalSec).toBeCloseTo(RAW_TOTAL, 6);
    expect(tl.layerStart.length).toBe(2);
    expect(tl.layerStart[0]).toBe(0);
    expect(tl.layerStart[1]).toBeCloseTo(SIM_LAYER_OVERHEAD + 10 / SIM_TRAVEL_SPEED + 10 / SIM_PRINT_SPEED, 6);
    expect(tl.segStart[0]).toBeCloseTo(SIM_LAYER_OVERHEAD + 10 / SIM_TRAVEL_SPEED, 6);
    expect(tl.segEnd[0]).toBeCloseTo(tl.layerStart[1], 6);
    expect(tl.segEnd[0]).toBeGreaterThan(tl.segStart[0]);
    expect(tl.segEnd[1]).toBeCloseTo(RAW_TOTAL, 6);
  });

  test('a target time scales the whole time line to the slicer estimate', () => {
    const tl = getPrintTimeline(preview, 40);
    expect(tl.totalSec).toBeCloseTo(40, 6);
    expect(tl.layerStart[1]).toBeCloseTo(((SIM_LAYER_OVERHEAD + 10 / SIM_TRAVEL_SPEED + 10 / SIM_PRINT_SPEED) / RAW_TOTAL) * 40, 5);
    expect(tl.segEnd[1]).toBeCloseTo(40, 6);
    // Same preview and target gives the cached time line back.
    expect(getPrintTimeline(preview, 40)).toBe(tl);
    expect(getPrintTimeline(preview, 40)).not.toBe(getPrintTimeline(preview));
  });

  test('sample gives segment, fraction and layer for any time, clamped to the print', () => {
    const tl = getPrintTimeline(preview, 100);
    const at = (sec: number) => sampleTimeline(tl, preview, sec);

    expect(at(-5).seg).toBe(0);
    expect(at(-5).frac).toBe(0);
    expect(at(-5).layer).toBe(0);

    const zero = at(0);
    expect(zero.seg).toBe(0);
    expect(zero.layer).toBe(0);
    expect(zero.frac).toBeLessThan(0.001);

    const midFirst = at((tl.segStart[0] + tl.segEnd[0]) / 2);
    expect(midFirst.seg).toBe(0);
    expect(midFirst.frac).toBeCloseTo(0.5, 5);
    expect(midFirst.layer).toBe(0);

    const secondLayer = at(tl.layerStart[1] + 0.1);
    expect(secondLayer.layer).toBe(1);

    const midSecond = at((tl.segStart[1] + tl.segEnd[1]) / 2);
    expect(midSecond.seg).toBe(1);
    expect(midSecond.layer).toBe(1);
    expect(midSecond.frac).toBeCloseTo(0.5, 5);

    const end = at(1000);
    expect(end.seg).toBe(1);
    expect(end.frac).toBe(1);
    expect(end.layer).toBe(1);
  });

  test('nozzle position follows the current segment; layer helpers clamp', () => {
    const tl = getPrintTimeline(preview, 100);
    const start = simPosition(tl, preview, 0);
    expect(start[0]).toBeCloseTo(0, 6);
    expect(start[1]).toBeCloseTo(0, 6);
    expect(start[2]).toBeCloseTo(0.2, 6);
    const mid = simPosition(tl, preview, (tl.segStart[0] + tl.segEnd[0]) / 2);
    expect(mid[0]).toBeCloseTo(5, 5);
    expect(mid[1]).toBeCloseTo(0, 6);
    expect(mid[2]).toBeCloseTo(0.2, 6);
    const end = simPosition(tl, preview, 100);
    expect(end[0]).toBeCloseTo(20, 5);
    expect(end[2]).toBeCloseTo(0.4, 6);

    expect(layerAtTime(tl, preview, -1)).toBe(0);
    expect(layerAtTime(tl, preview, tl.layerStart[1] + 0.01)).toBe(1);
    expect(layerAtTime(tl, preview, 999)).toBe(1);
    expect(layerStartTime(tl, -3)).toBe(0);
    expect(layerStartTime(tl, 1)).toBeCloseTo(tl.layerStart[1], 6);
    expect(layerStartTime(tl, 99)).toBeCloseTo(tl.layerStart[1], 6);
  });

  test('an empty preview has a zero time line and does not fail', () => {
    const empty: ParsedGcode = {
      segments: new Float32Array(0),
      colors: new Float32Array(0),
      travels: new Float32Array(0),
      layers: [],
      segCount: 0,
      travelCount: 0,
    };
    const tl = getPrintTimeline(empty);
    expect(tl.totalSec).toBe(0);
    expect(sampleTimeline(tl, empty, 12)).toEqual({ seg: 0, frac: 0, layer: 0 });
    expect(layerStartTime(tl, 3)).toBe(0);
    expect(simPosition(tl, empty, 12)).toEqual([0, 0, 0]);
  });
});
