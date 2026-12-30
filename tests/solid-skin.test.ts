// Every top and bottom surface must be closed: ledges, steps and overhang undersides too.
import { beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import Module from 'manifold-3d';
import type { Manifold as ManifoldT } from 'manifold-3d';
import { getKernel, setKernel } from '../src/core/kernel';
import { slice, type SliceObject } from '../src/core/slicer';
import { solidFromTriangles } from '../src/core/repair';
import { stlToPositions } from '../src/core/stl';
import { DEFAULT_SETTINGS, type PrintSettings } from '../src/core/types';

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

const S: PrintSettings = {
  ...DEFAULT_SETTINGS,
  layerHeight: 0.2,
  firstLayerHeight: 0.2,
  perimeters: 2,
  topLayers: 4,
  bottomLayers: 3,
  infillDensity: 20,
  infillPattern: 'grid',
  adhesion: 'none',
  support: false,
};

const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number) =>
  getKernel().Manifold.cube([sx, sy, sz], false).translate([x, y, z]);
const obj = (manifold: ManifoldT, extra: Partial<SliceObject> = {}): SliceObject => ({ id: 'a', name: 'part', manifold, ...extra });

function sample(name: string): ManifoldT {
  const file = fs.readFileSync(path.join(process.cwd(), 'samples', name));
  const info = solidFromTriangles(stlToPositions(new Uint8Array(file)));
  if (!info) throw new Error(`cannot read ${name}`);
  return info.manifold.translate([110, 110, 0]);
}

interface Seg {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  type: string;
}

/** Printed lines of each layer, read back from the G-code. */
function printedLayers(gcode: string): Seg[][] {
  const layers: Seg[][] = [];
  let x = 0,
    y = 0,
    type = '';
  for (const line of gcode.split('\n')) {
    if (line.startsWith(';LAYER:')) layers.push([]);
    else if (line.startsWith(';TYPE:')) type = line.slice(6);
    else if (/^G[01] /.test(line)) {
      const nx = Number(/X(-?[\d.]+)/.exec(line)?.[1] ?? x);
      const ny = Number(/Y(-?[\d.]+)/.exec(line)?.[1] ?? y);
      const e = Number(/E(-?[\d.]+)/.exec(line)?.[1] ?? 0);
      if (e > 0 && layers.length > 0 && (nx !== x || ny !== y)) layers.at(-1)!.push({ ax: x, ay: y, bx: nx, by: ny, type });
      x = nx;
      y = ny;
    }
  }
  return layers;
}

function distance(s: Seg, x: number, y: number): number {
  const dx = s.bx - s.ax;
  const dy = s.by - s.ay;
  const t = Math.max(0, Math.min(1, ((x - s.ax) * dx + (y - s.ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - s.ax - t * dx, y - s.ay - t * dy);
}

/**
 * Share of the surface area that is open. A point counts as surface when the model covers it on this
 * layer but not on one of the next `top` layers, or not on one of the last `bottom` layers.
 */
function openShare(m: ManifoldT, s: PrintSettings, gcode: string): { open: number; points: number } {
  const layers = printedLayers(gcode);
  const { min, max } = m.boundingBox();
  const step = 0.7;
  const cols = Math.ceil((max[0] - min[0]) / step);
  const rows = Math.ceil((max[1] - min[1]) / step);
  // Model coverage per layer on a grid, kept 0.3 mm away from the outline (rounded wall corners).
  const inside = layers.map((_, li) => {
    const full = m.slice(Math.min((li + 0.5) * s.layerHeight, max[2] - 0.01));
    const cover = (polys: [number, number][][]) => {
      const grid = new Uint8Array(cols * rows);
      for (let r = 0; r < rows; r++) {
        const y = min[1] + (r + 0.5) * step;
        const hits: number[] = [];
        for (const p of polys) {
          for (let i = 0; i < p.length; i++) {
            const a = p[i];
            const b = p[(i + 1) % p.length];
            if (a[1] > y !== b[1] > y) hits.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
          }
        }
        hits.sort((a, b) => a - b);
        for (let c = 0; c < cols; c++) {
          const x = min[0] + (c + 0.5) * step;
          if (hits.filter((h) => h < x).length % 2 === 1) grid[r * cols + c] = 1;
        }
      }
      return grid;
    };
    return {
      full: cover(full.toPolygons() as [number, number][][]),
      core: cover(full.offset(-0.3, 'Miter', 2).toPolygons() as [number, number][][]),
    };
  });
  let points = 0;
  let open = 0;
  layers.forEach((segs, li) => {
    for (let i = 0; i < cols * rows; i++) {
      if (!inside[li].core[i]) continue;
      let surface = false;
      for (let k = 1; k <= s.topLayers && !surface; k++) surface = !inside[li + k]?.full[i];
      for (let k = 1; k <= s.bottomLayers && !surface; k++) surface = !inside[li - k]?.full[i];
      if (!surface) continue;
      points++;
      const x = min[0] + ((i % cols) + 0.5) * step;
      const y = min[1] + (Math.floor(i / cols) + 0.5) * step;
      if (!segs.some((g) => distance(g, x, y) <= s.lineWidth * 0.65)) open++;
    }
  });
  return { open: open / Math.max(1, points), points };
}

const solidLayers = (gcode: string) => printedLayers(gcode).map((segs) => segs.some((s) => s.type === 'Solid'));

describe('solid skin on every top and bottom surface', () => {
  const stepped = () => box(100, 100, 0, 20, 20, 4).add(box(100, 100, 4, 10, 20, 4));
  const tee = () => box(107, 100, 0, 6, 12, 6).add(box(100, 100, 6, 20, 12, 3));

  for (const [name, make] of [
    ['stepped block', stepped],
    ['T shape', tee],
    ['bracket sample', () => sample('bracket.stl')],
    ['overhang sample', () => sample('overhang.stl')],
    ['shallow cone', () => getKernel().Manifold.cylinder(4, 14, 2, 48).translate([110, 110, 0])],
  ] as [string, () => ManifoldT][]) {
    test(`${name} has closed surfaces`, () => {
      const m = make();
      const { open, points } = openShare(m, S, slice([obj(m)], S).gcode);
      expect(points).toBeGreaterThan(500);
      expect(open).toBeLessThan(0.01);
    });
  }

  test('the solid skin has the set number of layers and the middle stays sparse', () => {
    // Bottom 0-2, ledge top at layers 16-19 (below z = 4), part top at 36-39.
    const solid = solidLayers(slice([obj(stepped())], S).gcode);
    const expected = solid.map((_, li) => li < 3 || (li >= 16 && li < 20) || li >= 36);
    expect(solid).toEqual(expected);
    // Under the ledge only the open half is solid; the covered half keeps its infill.
    const ledge = printedLayers(slice([obj(stepped())], S).gcode)[18];
    expect(ledge.some((g) => g.type === 'Infill')).toBe(true);
    expect(ledge.filter((g) => g.type === 'Solid').every((g) => Math.min(g.ax, g.bx) > 108.5)).toBe(true);
  });

  test('a plain block and zero shell layers get no extra solid lines', () => {
    const solid = solidLayers(slice([obj(box(100, 100, 0, 20, 20, 8))], S).gcode);
    expect(solid).toEqual(solid.map((_, li) => li < 3 || li >= 36));
    const none = solidLayers(slice([obj(stepped())], { ...S, topLayers: 0, bottomLayers: 0 }).gcode);
    expect(none.some(Boolean)).toBe(false);
  });

  test('a modifier inside a block does not count as an open surface', () => {
    const block = box(100, 100, 0, 20, 20, 12);
    const mod = obj(box(105, 105, 4, 10, 10, 4), {
      id: 'm',
      modifier: true,
      settings: { infillDensity: 60, topLayers: 0, bottomLayers: 0 },
    });
    const solid = solidLayers(slice([obj(block), mod], S).gcode);
    expect(solid).toEqual(solid.map((_, li) => li < 3 || li >= 56));
  });

  test('a painted ledge prints its solid skin in the painted color', () => {
    const paint = [
      { color: '#ff0000', positions: new Float32Array([110, 100, 4, 120, 100, 4, 120, 120, 4, 110, 100, 4, 120, 120, 4, 110, 120, 4]) },
    ];
    const { gcode } = slice([obj(stepped(), { color: '#ffffff', paint })], S);
    const top = gcode.split(';LAYER:19\n')[1].split(';LAYER:')[0];
    expect(top).toContain('T1');
    expect(top.split('T1 ;')[1]).toContain(';TYPE:Solid');
  });
});
