import { beforeAll, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { setKernel, getKernel } from '../src/core/kernel';
import { slice, layerHeights, crossSectionPolygons } from '../src/core/slicer';
import { parseGcode } from '../src/core/parseGcode';
import { scanlineSegments } from '../src/core/infill';
import { manifoldsToBinarySTL, manifoldFromTriangles, stlToPositions } from '../src/core/stl';
import { DEFAULT_SETTINGS, type PrintSettings } from '../src/core/types';

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

function cube(size: [number, number, number], at: [number, number, number]) {
  return getKernel().Manifold.cube(size, true).translate(at);
}

function extrusionBounds(gcode: string) {
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  let x = 0,
    y = 0,
    z = 0;
  let inLayers = false;
  for (const line of gcode.split('\n')) {
    // Start G-code (the prime line) comes before the first layer marker and is not part of the model.
    if (line.startsWith(';LAYER:')) inLayers = true;
    if (!inLayers || !/^G[01] /.test(line)) continue;
    let eVal = 0;
    for (const p of line.split(' ')) {
      const v = parseFloat(p.slice(1));
      if (p[0] === 'X') x = v;
      if (p[0] === 'Y') y = v;
      if (p[0] === 'Z') z = v;
      if (p[0] === 'E') eVal = v;
    }
    if (!line.startsWith('G1 ') || eVal <= 0) continue;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

describe('layer plan', () => {
  test('layer count follows first layer height', () => {
    const tops = layerHeights(10, DEFAULT_SETTINGS);
    expect(tops.length).toBe(50);
    expect(tops[0]).toBeCloseTo(0.3, 5);
    expect(tops[tops.length - 1]).toBeGreaterThanOrEqual(10);
  });
  test('single layer for a flat part', () => {
    const tops = layerHeights(0.1, DEFAULT_SETTINGS);
    expect(tops.length).toBe(1);
  });
});

describe('scanline infill', () => {
  test('fills a square with even-odd spacing', () => {
    const square: [number, number][] = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ];
    const segs = scanlineSegments([square], 9, 0);
    expect(segs.length).toBe(1);
    expect(segs[0][0][0]).toBeCloseTo(0, 3);
    expect(segs[0][1][0]).toBeCloseTo(10, 3);
  });
  test('respects holes', () => {
    const outer: [number, number][] = [
      [0, 0],
      [20, 0],
      [20, 20],
      [0, 20],
    ];
    const hole: [number, number][] = [
      [6, 0],
      [6, 20],
      [14, 20],
      [14, 0],
    ];
    const segs = scanlineSegments([outer, hole], 10, 0);
    expect(segs.length).toBeGreaterThan(0);
    for (const [[x0], [x1]] of segs) {
      expect(x1 - x0).toBeLessThanOrEqual(8);
    }
  });
});

describe('built-in slicer', () => {
  const settings: PrintSettings = { ...DEFAULT_SETTINGS };
  const makeObj = () => ({ id: 'a', name: 'cube', manifold: cube([20, 20, 10], [110, 110, 5]) });

  test('slices a cube into valid G-code', () => {
    const res = slice([makeObj()], settings);
    const g = res.gcode;
    expect(g).toContain('M83');
    expect(g).toContain('G28');
    expect(g).toContain(';LAYER:0');
    expect(g).toContain(';LAYER:49');
    expect(g).toContain(';TYPE:Wall-Outer');
    expect(g).toContain(';TYPE:Wall-Inner');
    expect(g).toContain(';TYPE:Solid');
    expect(g).toContain(';TYPE:Infill');
    expect(g).toContain(';TYPE:Skirt');
    expect(g.includes('NaN')).toBe(false);
    expect(res.stats.layers).toBe(50);
    expect(res.stats.extrudedMm).toBeGreaterThan(1000);
    // 4 cm3 cube: walls, solid shells, 15% grid infill and the skirt.
    expect(res.stats.filamentMm).toBeGreaterThan(700);
    expect(res.stats.timeSec).toBeGreaterThan(10);

    // Skirt sits outside the part on the first layer.
    const b = extrusionBounds(g);
    expect(b.minX).toBeLessThan(110 - 10 - 6);
    expect(b.maxX).toBeGreaterThan(110 + 10 + 6);
    expect(b.maxZ).toBeCloseTo(10.1, 3);
    // Without the skirt, extrusion stays on the 20 mm cube: the outer wall
    // sits half a line width inside the surface.
    const solid = extrusionBounds(slice([makeObj()], { ...settings, skirtLoops: 0 }).gcode);
    expect(solid.minX).toBeGreaterThanOrEqual(110 - 10 - 0.01);
    expect(solid.maxX).toBeLessThanOrEqual(110 + 10 + 0.01);
    expect(solid.minY).toBeGreaterThanOrEqual(110 - 10 - 0.01);
    expect(solid.maxY).toBeLessThanOrEqual(110 + 10 + 0.01);
  });

  test('infill density changes extrusion amount', () => {
    const low = slice([makeObj()], { ...settings, infillDensity: 10 });
    const high = slice([makeObj()], { ...settings, infillDensity: 50 });
    expect(high.stats.extrudedMm).toBeGreaterThan(low.stats.extrudedMm);
  });

  test('all infill patterns run', () => {
    for (const pattern of [
      'grid',
      'lines',
      'triangles',
      'trihexagon',
      'honeycomb',
      'gyroid',
      'cubic',
      'adaptivecubic',
      'concentric',
      'lightning',
    ] as const) {
      const res = slice([makeObj()], { ...settings, infillPattern: pattern });
      expect(res.gcode).toContain(';TYPE:Infill');
      expect(res.gcode.includes('NaN')).toBe(false);
    }
  });

  /** Extruded plastic (mm of filament) in all ";TYPE:Infill" moves of the G-code. */
  const infillExtrusion = (gcode: string) => {
    let type = '';
    let total = 0;
    for (const line of gcode.split('\n')) {
      if (line.startsWith(';TYPE:')) type = line.slice(6).trim();
      if (type !== 'Infill' || !line.startsWith('G1 ')) continue;
      for (const p of line.split(' ')) if (p[0] === 'E') total += parseFloat(p.slice(1)) || 0;
    }
    return total;
  };

  test('every full-coverage infill pattern prints within 15% of the set density', () => {
    const big = () => cube([60, 60, 12], [110, 110, 6]);
    const amount = (infillPattern: PrintSettings['infillPattern'], infillDensity: number) =>
      infillExtrusion(slice([{ id: 'a', name: 'big', manifold: big() }], { ...settings, infillDensity, infillPattern }).gcode);
    const full: PrintSettings['infillPattern'][] = [
      'lines',
      'triangles',
      'trihexagon',
      'honeycomb',
      'gyroid',
      'cubic',
      'adaptivecubic',
      'concentric',
    ];
    for (const density of [15, 30]) {
      const grid = amount('grid', density);
      expect(grid).toBeGreaterThan(0);
      for (const pattern of full) {
        const ratio = amount(pattern, density) / grid;
        expect(ratio).toBeGreaterThanOrEqual(0.85);
        expect(ratio).toBeLessThanOrEqual(1.15);
      }
      // Lightning is meant to be much lighter than the set density.
      expect(amount('lightning', density)).toBeLessThan(grid * 0.7);
    }
  });

  test('every full-coverage pattern also matches the target on a small part', () => {
    const amount = (infillPattern: PrintSettings['infillPattern'], infillDensity: number) =>
      infillExtrusion(slice([makeObj()], { ...settings, infillDensity, infillPattern }).gcode);
    const grid = amount('grid', 15);
    for (const pattern of ['lines', 'triangles', 'trihexagon', 'honeycomb', 'gyroid', 'cubic', 'adaptivecubic', 'concentric'] as const) {
      expect(amount(pattern, 15) / grid).toBeGreaterThanOrEqual(0.85);
      expect(amount(pattern, 15) / grid).toBeLessThanOrEqual(1.15);
    }
  });

  test('perimeters change the wall count', () => {
    const one = slice([makeObj()], { ...settings, perimeters: 1, infillDensity: 0 });
    const three = slice([makeObj()], { ...settings, perimeters: 3, infillDensity: 0 });
    expect(three.stats.extrudedMm).toBeGreaterThan(one.stats.extrudedMm * 1.5);
    expect(one.gcode).not.toContain(';TYPE:Wall-Inner');
    expect(three.gcode).toContain(';TYPE:Wall-Inner');
  });

  test('multiple objects keep their positions', () => {
    const a = { id: 'a', name: 'a', manifold: cube([10, 10, 10], [50, 50, 5]) };
    const b = { id: 'b', name: 'b', manifold: cube([10, 10, 10], [150, 150, 5]) };
    const res = slice([a, b], settings);
    const bounds = extrusionBounds(res.gcode);
    expect(bounds.minX).toBeLessThan(50);
    expect(bounds.maxX).toBeGreaterThan(150);
    expect(res.stats.layers).toBe(50);
  });

  test('empty input throws a clear error', () => {
    expect(() => slice([], settings)).toThrow(/empty/i);
  });

  test('slice time is reasonable', () => {
    const t0 = performance.now();
    slice([makeObj()], settings);
    const dt = performance.now() - t0;
    expect(dt).toBeLessThan(5000);
  });
});

describe('G-code preview parser', () => {
  test('parses built-in output into layers and features', () => {
    const res = slice([{ id: 'a', name: 'cube', manifold: cube([20, 20, 10], [110, 110, 5]) }], DEFAULT_SETTINGS);
    const p = parseGcode(res.gcode);
    expect(p.layers.length).toBe(50);
    expect(p.layers[0].index).toBe(0);
    expect(p.segCount).toBeGreaterThan(1000);
    expect(p.segments.length).toBe(p.segCount * 6);
    expect(p.colors.length).toBe(p.segCount * 6);
    expect(p.travels.length).toBe(p.travelCount * 6);
    expect(p.layers[0].segStart).toBe(0);
    expect(p.layers[49].segStart).toBeGreaterThan(0);
    // Vertex coordinates must stay near the cube.
    for (let i = 0; i < p.segments.length; i += 3) {
      expect(p.segments[i + 2]).toBeGreaterThanOrEqual(0.29);
      expect(p.segments[i + 2]).toBeLessThanOrEqual(10.11);
    }
  });

  test('parses PrusaSlicer-style output', () => {
    const external = [
      'M83',
      'G90',
      ';LAYER_CHANGE',
      ';Z:0.2',
      ';TYPE:Skirt',
      'G0 X1 Y1 Z0.2 F9000',
      'G1 X11 Y1 E0.5 F1500',
      ';LAYER_CHANGE',
      ';Z:0.4',
      ';TYPE:External perimeter',
      'G1 X10 Y10 E0.4 F1800',
      ';TYPE:Perimeter',
      'G1 X20 Y10 E0.4',
      ';TYPE:Solid infill',
      'G1 X30 Y10 E0.4',
      ';TYPE:Sparse infill',
      'G1 X40 Y10 E0.4',
      ';TYPE:Travel',
      'G0 X0 Y0 F9000',
    ].join('\n');
    const p = parseGcode(external);
    expect(p.layers.length).toBe(2);
    expect(p.layers[0].z).toBeCloseTo(0.2, 5);
    expect(p.layers[1].z).toBeCloseTo(0.4, 5);
    expect(p.layers[1].segStart).toBe(1);
    expect(p.segCount).toBe(5);
    // Two G0 moves: the initial move to the skirt start and the travel at the end.
    expect(p.travelCount).toBe(2);
    // Colors differ between outer wall and inner wall.
    const first = p.layers[1].segStart * 6;
    // Outer wall (#ffd166) vs inner wall (#ff9f1c) differ in the green channel.
    expect(p.colors[first + 1]).not.toBe(p.colors[first + 12 + 1]);
  });

  test('G1 moves without E are travels; a G1 that only moves Z is not', () => {
    const external = [
      'M83',
      'G90',
      ';LAYER_CHANGE',
      ';Z:0.2',
      ';TYPE:External perimeter',
      'G1 X10 Y10 E0.4 F1800',
      'G1 Z0.6 F600',
      'G1 X20 Y10 F9000',
      'G1 X30 Y10 E0.4 F1800',
    ].join('\n');
    const p = parseGcode(external);
    expect(p.segCount).toBe(2);
    expect(p.travelCount).toBe(1);
    // The travel runs from the end of the first extrusion to the start of the second.
    expect(Array.from(p.travels).map((v) => Number(v.toFixed(3)))).toEqual([10, 10, 0.6, 20, 10, 0.6]);
  });

  test('G2/G3 arcs are drawn as curves, not as one straight chord', () => {
    const gcode = [
      'M83',
      'G90',
      ';LAYER_CHANGE',
      ';Z:0.2',
      ';TYPE:External perimeter',
      'G1 X10 Y0 E0.1',
      // Quarter circle, counter-clockwise, centre at (0, 0), radius 10.
      'G3 X0 Y10 I-10 J0 E0.5',
    ].join('\n');
    const p = parseGcode(gcode);
    expect(p.segCount).toBeGreaterThan(10);
    let len = 0;
    // Skip the first segment (the straight lead-in from 0,0 to 10,0).
    for (let i = 6; i < p.segments.length; i += 6) {
      len += Math.hypot(p.segments[i + 3] - p.segments[i], p.segments[i + 4] - p.segments[i + 1]);
    }
    // Arc length is 15.7 mm; the straight chord would be 14.14 mm.
    expect(len).toBeGreaterThan(15.4);
    expect(len).toBeLessThan(16.0);
    const n = p.segments.length;
    expect(p.segments[n - 3]).toBeCloseTo(0, 3);
    expect(p.segments[n - 2]).toBeCloseTo(10, 3);
  });
});

describe('STL round trip', () => {
  test('manifold to binary STL and back', () => {
    const m = cube([20, 30, 10], [110, 110, 5]);
    const stl = manifoldsToBinarySTL([m]);
    const pos = stlToPositions(stl);
    expect(pos.length).toBe(m.getMesh().triVerts.length * 3);
    const back = manifoldFromTriangles(pos);
    expect(back).not.toBeNull();
    expect(back!.volume()).toBeCloseTo(m.volume(), 2);
  });
  test('open mesh is rejected', () => {
    // Single triangle is not a closed solid.
    const open = manifoldFromTriangles([0, 0, 0, 10, 0, 0, 0, 10, 0]);
    expect(open).toBeNull();
  });
});

describe('cross-section polygon export', () => {
  test('returns polygons and frees the wasm side vectors', () => {
    const { CrossSection } = getKernel();
    const cs = new CrossSection([
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
      ],
    ]);
    const proto = Object.getPrototypeOf(cs);
    const orig = proto._ToPolygons;
    const seen: { isDeleted(): boolean }[] = [];
    let outer: { isDeleted(): boolean } | null = null;
    proto._ToPolygons = function (this: unknown) {
      const vec = orig.call(this);
      outer = vec;
      return new Proxy(vec, {
        get(t, p, r) {
          if (p === 'get') {
            return (i: number) => {
              const v = t.get(i);
              seen.push(v);
              return v;
            };
          }
          return Reflect.get(t, p, r);
        },
      });
    };
    let polys: [number, number][][] = [];
    try {
      polys = crossSectionPolygons(cs);
    } finally {
      proto._ToPolygons = orig;
    }
    expect(polys.length).toBe(1);
    expect(polys[0].length).toBe(4);
    expect(seen.length).toBe(1);
    expect(seen[0].isDeleted()).toBe(true);
    expect(outer!.isDeleted()).toBe(true);
    cs.delete();
  });
});
