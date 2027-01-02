import { beforeAll, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { getKernel, setKernel } from '../src/core/kernel';
import type { Manifold as ManifoldT } from 'manifold-3d';
import { slice } from '../src/core/slicer';
import { buildCalibration } from '../src/core/calibration';
import { thinWallWarnings } from '../src/core/plate';
import { DEFAULT_SETTINGS, type PrintSettings } from '../src/core/types';
import { useStore } from '../src/renderer/store';

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

const M = () => getKernel().Manifold;
const S: PrintSettings = {
  ...DEFAULT_SETTINGS,
  layerHeight: 0.2,
  firstLayerHeight: 0.2,
  perimeters: 1,
  topLayers: 1,
  bottomLayers: 1,
  infillDensity: 0,
  gapFill: true,
  adhesion: 'none',
  support: false,
  retract: false,
  fanPercent: 0,
  fanFromLayer: 99,
  bridgeSpeed: 20,
  solidSpeed: 80,
  flow: 100,
};

const obj = (m: ManifoldT) => [{ id: 'a', name: 'part', manifold: m }];

describe('built-in slicer bridges, gap fill, temperature and thin walls', () => {
  test('a bridge layer prints slower with the fan at full speed; a plain cube does not', () => {
    const bridge = buildCalibration('bridge-test').translate([110, 110, 0]);
    const res = slice(obj(bridge), S);
    expect(res.gcode).toContain('F1200');
    expect(res.gcode).toContain('M106 S255');
    expect(res.gcode).toContain('; fan on');
    const cube = M().cube([20, 20, 10], true).translate([110, 110, 5]);
    const plain = slice(obj(cube), S);
    expect(plain.gcode).not.toContain('F1200');
    expect(plain.gcode).not.toContain('M106 S255');
  });

  test('gap fill in a thin strip uses the strip width and fits the part volume', () => {
    // 2 mm wall with two 0.45 mm perimeters on each side leaves a 0.2 mm strip.
    const wall = M().cube([20, 2.0, 10], true).translate([110, 110, 5]);
    const area = Math.PI * (S.filamentDiameter / 2) ** 2;
    const on = slice(obj(wall), { ...S, perimeters: 2, gapFill: true, infillDensity: 20 });
    const off = slice(obj(wall), { ...S, perimeters: 2, gapFill: false, infillDensity: 20 });
    const volOn = on.stats.filamentMm * area;
    const volOff = off.stats.filamentMm * area;
    expect(Math.abs(volOn - wall.volume()) / wall.volume()).toBeLessThan(0.03);
    expect(Math.abs(volOn - wall.volume())).toBeLessThan(Math.abs(volOff - wall.volume()));
    // The gap-fill lines are narrower than a normal line.
    const lines = on.gcode.split('\n');
    const start = lines.findIndex((l) => l.startsWith(';TYPE:Gap-Fill'));
    expect(start).toBeGreaterThanOrEqual(0);
    let x = 0,
      y = 0,
      width = -1,
      inBlock = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith(';TYPE:')) {
        if (i === start) inBlock = true;
        else if (inBlock) break;
        continue;
      }
      if (!line.startsWith('G0 ') && !line.startsWith('G1 ')) continue;
      let nx = x,
        ny = y,
        e = 0;
      for (const p of line.split(' ')) {
        const v = parseFloat(p.slice(1));
        if (p[0] === 'X') nx = v;
        else if (p[0] === 'Y') ny = v;
        else if (p[0] === 'E') e = v;
      }
      const len = Math.hypot(nx - x, ny - y);
      x = nx;
      y = ny;
      if (inBlock && line.startsWith('G1 ') && e > 0 && len > 0.05) {
        width = (e * area) / (len * S.layerHeight);
        break;
      }
    }
    expect(width).toBeGreaterThan(0.1);
    expect(width).toBeLessThan(0.3);
  });

  test('the nozzle temperature steps at each height step, and stays put when the step is zero', () => {
    const tall = M().cube([20, 20, 30], true).translate([110, 110, 15]);
    const res = slice(obj(tall), {
      ...S,
      nozzleTemp: 215,
      layerTempStep: -5,
      layerTempStepHeight: 5,
      startGcode: 'M104 S{nozzle_temp}\nM109 S{nozzle_temp}',
    });
    const temps = res.gcode
      .split('\n')
      .filter((l) => l.includes('; layer temperature'))
      .map((l) => parseInt(l.match(/M109 S(\d+)/)![1], 10));
    expect(temps).toEqual([210, 205, 200, 195, 190]);
    expect(res.gcode.indexOf('M109 S210 ; layer temperature')).toBeGreaterThan(res.gcode.indexOf('M109 S215'));
    const plain = slice(obj(tall), S);
    expect(plain.gcode).not.toContain('layer temperature');
  });

  test('the temperature tower is 60 mm tall, narrows with height and fits the bed', () => {
    const tower = buildCalibration('temperature-tower');
    const bb = tower.boundingBox();
    expect(bb.max[2] - bb.min[2]).toBeCloseTo(60, 5);
    expect(bb.max[0] - bb.min[0]).toBeLessThanOrEqual(20.01);
    expect(bb.max[1] - bb.min[1]).toBeLessThanOrEqual(20.01);
    expect(Math.max(bb.max[0], bb.max[1])).toBeLessThan(DEFAULT_SETTINGS.bedX);
    const areas: number[] = [];
    for (const z of [5, 25, 45, 58]) areas.push(tower.slice(z).area());
    for (let i = 1; i < areas.length; i++) expect(areas[i]).toBeLessThan(areas[i - 1]);
    expect(thinWallWarnings([{ name: 'Temperature tower', manifold: tower }], S)).toEqual([]);
  });

  test('a thin wall gives a warning with its width, and a solid block gives none', () => {
    const thin = M().cube([20, 0.3, 10], true).translate([110, 110, 5]);
    const warns = thinWallWarnings([{ name: 'Clip', manifold: thin }], S);
    expect(warns.length).toBe(1);
    expect(warns[0]).toContain('Clip');
    expect(warns[0]).toContain('0.30 mm');
    expect(warns[0]).toContain('thin walls');
    expect(thinWallWarnings([{ name: 'Cube', manifold: M().cube([30, 30, 30], true) }], S)).toEqual([]);
  });

  test('a thin rib or fin attached to a thick body gives a warning', () => {
    // Thick body 20 x 20 x 20 with a short 0.3 mm rib (2 mm tall) on top.
    const body = M().cube([20, 20, 20], true).translate([110, 110, 10]);
    const rib = M().cube([0.3, 5, 2], true).translate([110, 110, 21]);
    const ribWarn = thinWallWarnings([{ name: 'Rib', manifold: body.add(rib) }], S);
    expect(ribWarn.length).toBe(1);
    expect(ribWarn[0]).toContain('Rib');
    expect(ribWarn[0]).toContain('0.30 mm');
    // Small 0.3 mm fin (1.5 mm long) on the side of the same body.
    const fin = M().cube([0.3, 1.5, 10], true).translate([110, 120.75, 10]);
    const finWarn = thinWallWarnings([{ name: 'Fin', manifold: body.add(fin) }], S);
    expect(finWarn.length).toBe(1);
    expect(finWarn[0]).toContain('Fin');
    expect(finWarn[0]).toContain('0.30 mm');
    expect(thinWallWarnings([{ name: 'Body', manifold: body }], S)).toEqual([]);
  });

  test('a thin layer lying flat against the side of a thick body gives a warning', () => {
    // Thick body 20 x 20 x 20 with a 0.3 mm thick layer flat on its side (10 x 10 mm).
    const body = M().cube([20, 20, 20], true).translate([110, 110, 10]);
    const layer = M().cube([10, 0.3, 10], true).translate([110, 120.15, 10]);
    const warns = thinWallWarnings([{ name: 'Side layer', manifold: body.add(layer) }], S);
    expect(warns.length).toBe(1);
    expect(warns[0]).toContain('Side layer');
    expect(warns[0]).toContain('0.30 mm');
    // A thick layer flat on the side (5 mm thick) gives no warning.
    const thick = M().cube([10, 5, 10], true).translate([110, 122.5, 10]);
    expect(thinWallWarnings([{ name: 'Side block', manifold: body.add(thick) }], S)).toEqual([]);
  });

  test('the thin-wall warning is a non-blocking note in the slice', async () => {
    const s = () => useStore.getState();
    useStore.setState({
      objects: [
        {
          id: 'thin-1',
          name: 'Clip',
          color: '#6ea8fe',
          // Thick base slab (20 x 10 x 1.5) with a thin upright plate (20 x 0.3 x 10) on top.
          manifold: M()
            .cube([20, 10, 1.5], true)
            .translate([110, 110, 0.75])
            .add(M().cube([20, 0.3, 10], true).translate([110, 110, 6.5])),
          position: [0, 0, 0],
          rotation: [0, 0, 0],
          scale: [1, 1, 1],
          visible: true,
        },
      ],
      selectedId: 'thin-1',
      selectedIds: ['thin-1'],
      settings: {
        ...DEFAULT_SETTINGS,
        engine: 'builtin',
        layerHeight: 1,
        firstLayerHeight: 1,
        adhesion: 'none',
        support: false,
        topLayers: 1,
        bottomLayers: 1,
        infillDensity: 0,
        perimeters: 2,
      },
      tool: null,
      notice: null,
      gcode: null,
      sliceStats: null,
      preview: null,
      mode: 'model',
      dirty: false,
    });
    await s().sliceNow();
    expect(s().notice?.kind).toBe('info');
    expect(s().notice?.text).toContain('Clip has thin walls (about 0.30 mm wide');
    expect(s().gcode).not.toBeNull();
  });
  test('a part made only of thin walls shows the thin-wall note instead of an empty-slice error', async () => {
    const s = () => useStore.getState();
    useStore.setState({
      objects: [
        {
          id: 'plate-1',
          name: 'Thin plate',
          color: '#6ea8fe',
          manifold: M().cube([20, 0.3, 10], true).translate([110, 110, 5]),
          position: [0, 0, 0],
          rotation: [0, 0, 0],
          scale: [1, 1, 1],
          visible: true,
        },
      ],
      selectedId: 'plate-1',
      selectedIds: ['plate-1'],
      settings: {
        ...DEFAULT_SETTINGS,
        engine: 'builtin',
        layerHeight: 1,
        firstLayerHeight: 1,
        adhesion: 'none',
        support: false,
        topLayers: 1,
        bottomLayers: 1,
        infillDensity: 0,
        perimeters: 1,
      },
      tool: null,
      notice: null,
      gcode: null,
      sliceStats: null,
      preview: null,
      mode: 'model',
      dirty: false,
    });
    await s().sliceNow();
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toContain('Thin plate has thin walls');
    expect(s().notice?.text).toContain('no lines for this model');
    expect(s().gcode).toBeNull();
    expect(s().notice?.fix).toEqual({ kind: 'thicken', label: 'Thicken and slice', slice: true });
    await s().applyNoticeFix();
    expect(s().notice?.kind).not.toBe('error');
    expect(s().gcode).not.toBeNull();
  });
});
