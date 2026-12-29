// Plastic flow must stay under what the hotend can melt, and the time estimate must not depend on mesh detail.
import { beforeAll, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { findCalibration } from '../src/core/calibration';
import { GcodeWriter, printAcceleration } from '../src/core/gcode';
import { getKernel, setKernel } from '../src/core/kernel';
import { MATERIAL_PRESETS, materialPatchFrom } from '../src/core/presets';
import { parseProfileFile } from '../src/core/profile';
import { sanitizeSettings } from '../src/core/project';
import { slice } from '../src/core/slicer';
import { DEFAULT_SETTINGS, type PrintSettings } from '../src/core/types';

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

const FAST: PrintSettings = {
  ...DEFAULT_SETTINGS,
  startGcode: '',
  endGcode: '',
  wallSpeed: 300,
  infillSpeed: 400,
  solidSpeed: 350,
};

const part = () => [{ id: 'a', name: 'a', manifold: getKernel().Manifold.cube([30, 30, 6], true).translate([110, 110, 3]) }];

/** Highest flow (mm³/s) and print speed (mm/s) of the extruding moves. */
function peaks(gcode: string): { flow: number; speed: number } {
  let x = 0;
  let y = 0;
  let flow = 0;
  let speed = 0;
  for (const line of gcode.split('\n')) {
    const m = /^G[01] X(\S+) Y(\S+)(?: E(\S+))? F(\d+)/.exec(line);
    if (!m) continue;
    const dist = Math.hypot(+m[1] - x, +m[2] - y);
    x = +m[1];
    y = +m[2];
    // Coordinates are rounded to 0.001 mm, so short moves cannot be measured exactly.
    if (!m[3] || +m[3] <= 0 || dist < 1) continue;
    flow = Math.max(flow, ((+m[3] * Math.PI * (1.75 / 2) ** 2) / dist) * (+m[4] / 60));
    speed = Math.max(speed, +m[4] / 60);
  }
  return { flow, speed };
}

describe('maximum flow', () => {
  test('no print move melts more than the limit', () => {
    const r = peaks(slice(part(), { ...FAST, maxVolumetricSpeed: 10 }).gcode);
    expect(r.flow).toBeLessThan(10.05);
    expect(r.flow).toBeGreaterThan(9.5);
  });

  test('0 turns the limit off', () => {
    expect(peaks(slice(part(), { ...FAST, maxVolumetricSpeed: 0 }).gcode).speed).toBe(400);
  });

  test('the limit slows the print but keeps the plastic amount', () => {
    const free = slice(part(), { ...FAST, maxVolumetricSpeed: 0 });
    const limited = slice(part(), { ...FAST, maxVolumetricSpeed: 5 });
    expect(limited.stats.filamentMm).toBeCloseTo(free.stats.filamentMm, 6);
    expect(limited.stats.timeSec).toBeGreaterThan(free.stats.timeSec);
  });

  test('the default limit leaves the default speeds alone', () => {
    const open = slice(part(), { ...DEFAULT_SETTINGS, maxVolumetricSpeed: 0 }).gcode;
    expect(slice(part(), DEFAULT_SETTINGS).gcode).toBe(open);
  });

  test('presets, profiles, saved settings and the flow test handle the limit', () => {
    for (const m of MATERIAL_PRESETS) expect(m.patch.maxVolumetricSpeed).toBeGreaterThan(0);
    expect(materialPatchFrom({ ...DEFAULT_SETTINGS, maxVolumetricSpeed: 7 }).maxVolumetricSpeed).toBe(7);
    expect(parseProfileFile('filament_max_volumetric_speed = 15\nlayer_height = 0.2\n', 'a.ini').patch.maxVolumetricSpeed).toBe(15);
    expect(sanitizeSettings({}).maxVolumetricSpeed).toBe(12);
    expect(sanitizeSettings({ maxVolumetricSpeed: -4 }).maxVolumetricSpeed).toBe(0);
    expect(findCalibration('max-flow')?.recommended?.maxVolumetricSpeed).toBe(0);
  });
});

describe('time estimate from real motion', () => {
  test('one straight line takes the same time in one move or in many', () => {
    const run = (pieces: number) => {
      const w = new GcodeWriter();
      for (let i = 1; i <= pieces; i++) w.extrudeTo((100 * i) / pieces, 0, 0.1, 6000, 100);
      return w.timeSec;
    };
    // Speed up from rest, cruise at 100 mm/s, slow down to rest at 3000 mm/s².
    expect(run(1)).toBeCloseTo(100 / 100 + 100 / 3000, 6);
    expect(run(200)).toBeCloseTo(run(1), 6);
  });

  test('a sharp corner costs time and a full reversal stops the head', () => {
    const run = (x: number, y: number) => {
      const w = new GcodeWriter();
      w.extrudeTo(50, 0, 1, 6000, 100);
      w.extrudeTo(x, y, 1, 6000, 100);
      return w.timeSec;
    };
    const straight = run(100, 0);
    const corner = run(50, 50);
    const back = run(0, 0);
    expect(corner).toBeGreaterThan(straight);
    expect(back).toBeGreaterThan(corner);
    expect(back).toBeCloseTo(2 * (50 / 100 + 100 / 3000), 3);
  });

  test('the same ball at low and high mesh detail has estimates within 5%', () => {
    const times = [32, 64, 128, 256].map((segments) => {
      const manifold = getKernel().Manifold.sphere(40, segments).translate([110, 110, 40]);
      return slice([{ id: 'a', name: 'a', manifold }], { ...DEFAULT_SETTINGS, support: false }).stats.timeSec;
    });
    expect(Math.max(...times) / Math.min(...times)).toBeLessThan(1.05);
  }, 30000);

  test('the acceleration that the start G-code sets is the one used', () => {
    expect(printAcceleration(['G28'], 3000)).toBe(3000);
    expect(printAcceleration(['M204 S2000 ; set printing acceleration'], 3000)).toBe(2000);
    expect(printAcceleration(['M204 P1500 T4000'], 3000)).toBe(1500);
    expect(printAcceleration(['M204 T4000', '; M204 S900'], 3000)).toBe(3000);
    expect(printAcceleration(['SET_VELOCITY_LIMIT VELOCITY=300 ACCEL=8000'], 3000)).toBe(8000);
    expect(printAcceleration(['SET_VELOCITY_LIMIT ACCEL_TO_DECEL=2500'], 3000)).toBe(3000);
    const time = (startGcode: string) => slice(part(), { ...DEFAULT_SETTINGS, startGcode }).stats.timeSec;
    expect(time('M204 S500')).toBeGreaterThan(time('G28'));
  });
});
