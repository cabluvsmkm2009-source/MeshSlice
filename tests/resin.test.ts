import { beforeAll, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module, { type Manifold } from 'manifold-3d';
import { getKernel, setKernel } from '../src/core/kernel';
import { DEFAULT_SETTINGS, type PrintSettings } from '../src/core/types';
import { sanitizeSettings } from '../src/core/project';
import { encodeMaskPng, maskGrid, rasterizeToMask, resinJobFileName, sliceResin } from '../src/core/resin';
import { unzipSync, unzlibSync } from 'fflate';
import { PRINTER_PRESETS } from '../src/core/presets';

beforeAll(async () => {
  const wasm = await Module({ locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm') });
  wasm.setup();
  setKernel(wasm);
});

function resinSettings(patch: Partial<PrintSettings> = {}): PrintSettings {
  return sanitizeSettings({
    ...DEFAULT_SETTINGS,
    printerType: 'resin',
    bedX: 220,
    bedY: 220,
    bedZ: 250,
    resinLayerHeight: 0.5,
    resinExposure: 3,
    resinBaseLayers: 2,
    resinBaseExposure: 10,
    resinPixelSize: 1,
    resinLiftDistance: 0,
    ...patch,
  });
}

function decodePngBits(png: Uint8Array): { width: number; height: number; bits: Uint8Array; stride: number } {
  expect(Array.from(png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let at = 8;
  let width = 0;
  let height = 0;
  let idat: Uint8Array | null = null;
  while (at < png.length) {
    const len = dv.getUint32(at, false);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    const data = png.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') {
      width = dv.getUint32(at + 8, false);
      height = dv.getUint32(at + 12, false);
      expect(data[8]).toBe(1);
      expect(data[9]).toBe(0);
    } else if (type === 'IDAT') idat = data;
    else if (type === 'IEND') break;
    at += 12 + len;
  }
  expect(idat).not.toBeNull();
  const raw = unzlibSync(idat!);
  const stride = Math.ceil(width / 8);
  const bits = new Uint8Array(height * stride);
  for (let r = 0; r < height; r++) {
    expect(raw[r * (stride + 1)]).toBe(0);
    bits.set(raw.subarray(r * (stride + 1) + 1, (r + 1) * (stride + 1)), r * stride);
  }
  return { width, height, bits, stride };
}

function whiteCount(bits: Uint8Array): number {
  let n = 0;
  for (const b of bits) for (let k = 0; k < 8; k++) if (b & (1 << k)) n++;
  return n;
}

describe('resin slicing', () => {
  test('makes a ZIP with manifest, README and one PNG mask per layer', () => {
    const cube = getKernel().Manifold.cube([20, 20, 10], true).translate([110, 110, 5]);
    const res = sliceResin([{ id: 'a', name: 'Cube', manifold: cube, color: '#888888' }], resinSettings());
    const files = unzipSync(res.zip);
    expect(Object.keys(files)).toContain('manifest.json');
    expect(Object.keys(files)).toContain('README.txt');
    expect(res.manifest.format).toBe('meshslice-resin-job');
    expect(res.manifest.resolution).toEqual({ width: 220, height: 220 });
    expect(res.manifest.pixelSize).toBe(1);
    expect(res.manifest.layers.length).toBe(20);
    expect(res.manifest.layers[0].base).toBe(true);
    expect(res.manifest.layers[1].base).toBe(true);
    expect(res.manifest.layers[2].base).toBe(false);
    expect(res.manifest.layers[2].exposureSec).toBe(3);
    expect(res.manifest.layers[0].exposureSec).toBe(10);
    expect(res.stats.layers).toBe(20);
    expect(res.stats.exposureSec).toBe(74);
    expect(res.stats.volumeMl).toBeCloseTo(4, 2);
    const layer0 = files['layers/0000.png'];
    expect(layer0).toBeTruthy();
    expect(files['layers/0019.png']).toBeTruthy();
    expect(files['layers/0020.png']).toBeUndefined();
    const decoded = decodePngBits(layer0);
    expect(decoded.width).toBe(220);
    expect(decoded.height).toBe(220);
    // 20 x 20 mm square at 1 mm pixels = about 400 white pixels.
    const n = whiteCount(decoded.bits);
    expect(n).toBeGreaterThan(360);
    expect(n).toBeLessThan(440);
    // Centre pixel (110, 110) is inside the cube; corner pixel is not.
    const row = 109; // image row from top corresponds to world y near 110
    const stride = decoded.stride;
    const centreBit = (decoded.bits[row * stride + (110 >> 3)] >> (7 - (110 & 7))) & 1;
    const cornerBit = decoded.bits[0] & 1;
    expect(centreBit).toBe(1);
    expect(cornerBit).toBe(0);
    expect(JSON.parse(new TextDecoder().decode(files['manifest.json'])).layers.length).toBe(20);
  });

  test('negative parts cut the resin mask', () => {
    const cube = getKernel().Manifold.cube([20, 20, 10], true).translate([110, 110, 5]);
    const neg = getKernel().Manifold.cube([10, 10, 20], true).translate([110, 110, 5]);
    const res = sliceResin(
      [
        { id: 'base', name: 'Cube', manifold: cube, color: '#888888' },
        { id: 'cut', name: 'Cut', manifold: neg, color: '#888888', negative: true, hostId: 'base' },
      ],
      resinSettings(),
    );
    expect(res.stats.volumeMl).toBeCloseTo(3, 2);
  });

  test('resolution is capped and pixel size grows to fit', () => {
    const grid = maskGrid(220, 220, 0.001);
    expect(grid.width).toBeLessThanOrEqual(4096);
    expect(grid.height).toBeLessThanOrEqual(4096);
    expect(grid.pixelSize).toBeGreaterThan(0.05);
    expect(grid.width).toBe(4096);
  });

  test('rasterizer handles holes with the even-odd rule', () => {
    const grid = maskGrid(10, 10, 1);
    const bits = new Uint8Array(grid.stride * grid.height);
    // Outer 8x8 square with a 4x4 hole, in world mm.
    const outer: [number, number][] = [
      [1, 1],
      [9, 1],
      [9, 9],
      [1, 9],
    ];
    const hole: [number, number][] = [
      [3, 3],
      [7, 3],
      [7, 7],
      [3, 7],
    ];
    rasterizeToMask([outer, hole], grid, bits);
    const n = whiteCount(bits);
    expect(n).toBe(64 - 16);
    // The centre of the hole (5,5) maps to row 4, col 5 from the top.
    const bit = (bits[4 * grid.stride + (5 >> 3)] >> (7 - (5 & 7))) & 1;
    expect(bit).toBe(0);
  });

  test('mask PNG encoder makes valid 1-bit output', () => {
    const bits = new Uint8Array([0b10100000, 0, 0b01000000, 0]);
    const png = encodeMaskPng(9, 2, bits, 2);
    const d = decodePngBits(png);
    expect(d.width).toBe(9);
    expect(d.height).toBe(2);
    expect(Array.from(d.bits)).toEqual(Array.from(bits));
  });

  test('safe job file names and resin presets switch printer type', () => {
    expect(resinJobFileName('My Part / v2')).toBe('My_Part_v2.resin.zip');
    const resin = PRINTER_PRESETS.filter((p) => p.group === 'Resin');
    expect(resin.length).toBeGreaterThanOrEqual(4);
    expect(resin.every((p) => p.patch.printerType === 'resin')).toBe(true);
    const fdm = PRINTER_PRESETS.find((p) => p.id === 'generic-220');
    expect(fdm?.patch.printerType).toBe('fdm');
  });

  test('resin settings sanitize and round-trip', () => {
    const s = sanitizeSettings({ printerType: 'resin', resinExposure: 999, resinBaseLayers: 200, resinPixelSize: -2 });
    expect(s.resinExposure).toBe(120);
    expect(s.resinBaseLayers).toBe(50);
    expect(s.resinPixelSize).toBe(0.005);
    expect(sanitizeSettings({ printerType: 'bogus' }).printerType).toBe('fdm');
  });
});
