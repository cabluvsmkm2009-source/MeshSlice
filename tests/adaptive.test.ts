import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module, { type Manifold } from 'manifold-3d';
import { getKernel, setKernel } from '../src/core/kernel';
import {
  adaptiveLayerPlan,
  faceSlopeStrength,
  layerHeights,
  planLayers,
  slice,
  slopeProfile,
} from '../src/core/slicer';
import { deserializeProject, sanitizeSettings, serializeProject } from '../src/core/project';
import { DEFAULT_SETTINGS, type PrintSettings } from '../src/core/types';
import { useStore } from '../src/renderer/store';

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

beforeEach(() => {
  useStore.setState({
    objects: [],
    selectedId: null,
    selectedIds: [] as string[],
    mode: 'model',
    settings: { ...DEFAULT_SETTINGS, engine: 'builtin' },
    tool: null,
    pending: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    gizmoMode: 'translate',
    preview: null,
    previewLayer: 0,
    gcode: null,
    sliceStats: null,
    sliceSource: null,
    busy: false,
    busyText: '',
    notice: null,
    past: [],
    future: [],
    dirty: false,
    recovery: null,
    recentProjects: [],
    otherPlates: [],
    activePlateId: 'plate_test',
    activePlateName: 'Plate 1',
    projectName: 'project',
    measurePoints: [],
    sketchPoints: [],
    paintColor: '#e5484d',
  });
});

/** Base test settings: 0.4 mm layers, adaptive down to 0.2 mm, no support or adhesion. */
const S: PrintSettings = {
  ...DEFAULT_SETTINGS,
  layerHeight: 0.4,
  firstLayerHeight: 0.4,
  adaptiveLayers: true,
  minLayerHeight: 0.2,
  perimeters: 1,
  topLayers: 2,
  bottomLayers: 1,
  infillDensity: 0,
  gapFill: false,
  adhesion: 'none',
  support: false,
  retract: false,
  fanPercent: 0,
  seamPosition: 'nearest',
};

const obj = (manifold: Manifold) => [{ id: 'a', name: 'part', manifold }];

/** Vertical 10 x 10 x 10 mm stem (z 0..10) with a sloped 8 -> 2 mm wide, 10 mm tall cap (z 10..20). */
function post(): Manifold {
  const { Manifold } = getKernel();
  const stem = Manifold.cube([10, 10, 10], true).translate([110, 110, 5]);
  const cap = Manifold.cylinder(10, 8, 2, 48, true).translate([110, 110, 15]);
  return stem.add(cap);
}

interface LayerRow {
  z: number;
  /** Extruded filament (mm) and extruded length (mm) of this layer. */
  e: number;
  len: number;
}

/** Layer Z and the total extrusion per layer from the G-code (`;Z:` marks each layer). */
function layerRows(gcode: string): LayerRow[] {
  const rows: LayerRow[] = [];
  let x = 0;
  let y = 0;
  for (const line of gcode.split('\n')) {
    if (line.startsWith(';Z:')) {
      rows.push({ z: parseFloat(line.slice(3)), e: 0, len: 0 });
      continue;
    }
    if (!line.startsWith('G1 ') || !line.includes('E')) continue;
    let nx = x;
    let ny = y;
    let de = 0;
    for (const p of line.split(' ')) {
      const v = parseFloat(p.slice(1));
      if (p[0] === 'X') nx = v;
      else if (p[0] === 'Y') ny = v;
      else if (p[0] === 'E') de = v;
    }
    const d = Math.hypot(nx - x, ny - y);
    if (d > 1e-6 && de > 0 && rows.length > 0) {
      rows[rows.length - 1].e += de;
      rows[rows.length - 1].len += d;
    }
    x = nx;
    y = ny;
  }
  return rows.filter((r) => r.len > 0);
}

/** Feature names printed on each layer (`;TYPE:` lines), in layer order. */
function layerTypes(gcode: string): Set<string>[] {
  const out: Set<string>[] = [];
  for (const line of gcode.split('\n')) {
    if (line.startsWith(';LAYER:')) out.push(new Set());
    else if (line.startsWith(';TYPE:')) out[out.length - 1]?.add(line.slice(6).trim());
  }
  return out;
}

describe('adaptive layer plan', () => {
  test('slope strength is 0 on straight walls and flat faces, 1 on a 45 degree slope', () => {
    expect(faceSlopeStrength(0)).toBe(0);
    expect(faceSlopeStrength(1)).toBe(0);
    expect(faceSlopeStrength(-1)).toBe(0);
    expect(faceSlopeStrength(Math.SQRT1_2)).toBeCloseTo(1, 5);
    expect(faceSlopeStrength(0.98)).toBeGreaterThan(0);
    expect(faceSlopeStrength(0.98)).toBeLessThan(1);
  });

  /** Same layer tops as the one-height plan of layerHeights(). */
  const expectSameTops = (tops: number[], want: number[]) => {
    expect(tops.length).toBe(want.length);
    for (let i = 0; i < tops.length; i++) expect(tops[i]).toBeCloseTo(want[i], 9);
  };

  test('no slope gives the same layer plan as one layer height', () => {
    const plan = adaptiveLayerPlan(10, S, () => 0);
    expectSameTops(plan.tops, layerHeights(10, S));
    for (const h of plan.heights) expect(h).toBeCloseTo(0.4, 9);
    expect(plan.tops[plan.tops.length - 1]).toBeCloseTo(10, 6);
  });

  test('a slope uses the minimum layer height and the last layer ends at the model top', () => {
    const plan = adaptiveLayerPlan(10, S, () => 1);
    expect(plan.tops[0]).toBeCloseTo(0.4, 9);
    // First layer 0.4 mm, then 48 layers of 0.2 mm.
    expect(plan.tops.length).toBe(49);
    for (const h of plan.heights.slice(1)) expect(h).toBeCloseTo(0.2, 6);
    expect(plan.tops[plan.tops.length - 1]).toBeCloseTo(10, 6);
    expect(plan.heights[0]).toBeCloseTo(0.4, 9);
  });

  test('a minimum above the layer height is clamped to the layer height', () => {
    const cfg = { ...S, minLayerHeight: 0.9 };
    const plan = adaptiveLayerPlan(10, cfg, () => 1);
    expectSameTops(plan.tops, layerHeights(10, cfg));
    for (const h of plan.heights) expect(h).toBeCloseTo(0.4, 9);
  });

  test('a thin part keeps its single first layer, limited to the part height', () => {
    const plan = planLayers(0.1, S, []);
    expect(plan.tops.length).toBe(1);
    expect(plan.tops[0]).toBeCloseTo(0.1, 9);
    expect(plan.heights[0]).toBeCloseTo(0.1, 9);
  });

  test('with the default first layer the plan adds no layers and ends at the model top', () => {
    const cfg = { ...S, firstLayerHeight: 0.3, layerHeight: 0.2, minLayerHeight: 0.1 };
    const plan = adaptiveLayerPlan(10, cfg, () => 0);
    const uniform = layerHeights(10, cfg);
    expect(plan.tops.length).toBe(uniform.length);
    expect(plan.tops[0]).toBeCloseTo(0.3, 9);
    expect(plan.tops[plan.tops.length - 1]).toBeCloseTo(10, 6);
    // The one-height plan ends above the model top.
    expect(uniform[uniform.length - 1]).toBeGreaterThan(10);
    for (const h of plan.heights.slice(1)) expect(h).toBeLessThanOrEqual(0.2 + 1e-9);
  });

  test('the last adaptive layer never exceeds the layer height', () => {
    const cfg = { ...S, layerHeight: 0.4, firstLayerHeight: 0.4, minLayerHeight: 0.2 };
    for (const top of [9.6, 10, 10.05, 10.1, 10.25, 10.3, 10.45]) {
      const plan = adaptiveLayerPlan(top, cfg, () => 0);
      for (let i = 1; i < plan.heights.length; i++) expect(plan.heights[i]).toBeLessThanOrEqual(0.4 + 1e-9);
      expect(plan.tops[plan.tops.length - 1]).toBeCloseTo(top, 6);
    }
  });

  test('the slope profile is 0 for a box and about 1 for a sloped cone', () => {
    const { Manifold } = getKernel();
    const box = Manifold.cube([20, 20, 10], true).translate([110, 110, 5]);
    const boxSlope = slopeProfile([{ manifold: box }], 10);
    expect(boxSlope(0, 10)).toBe(0);
    const cone = Manifold.cylinder(10, 8, 2, 48, true).translate([110, 110, 5]);
    const coneSlope = slopeProfile([{ manifold: cone }], 10);
    expect(coneSlope(2, 4)).toBeGreaterThan(0.9);
    expect(coneSlope(10, 12)).toBe(0);
  });
});

describe('built-in slicer with adaptive layers', () => {
  test('a box gets the same layer plan with adaptive layers off and on', () => {
    const box = getKernel().Manifold.cube([20, 20, 10], true).translate([110, 110, 5]);
    const plain = slice(obj(box), { ...S, adaptiveLayers: false });
    const adapt = slice(obj(box), S);
    const zs = (g: string) => g.split('\n').filter((l) => l.startsWith(';Z:'));
    expect(adapt.stats.layers).toBe(plain.stats.layers);
    expect(zs(adapt.gcode)).toEqual(zs(plain.gcode));
    expect(adapt.gcode).toContain(';adaptive_layers=1 min_layer_height=0.2');
    expect(plain.gcode).not.toContain(';adaptive_layers');
  });

  test('a sloped part gets thin layers at the slope, and extrusion follows the layer thickness', () => {
    const part = post();
    const uniform = slice(obj(part), { ...S, adaptiveLayers: false });
    const adapt = slice(obj(part), S);
    expect(uniform.stats.layers).toBe(50);
    // 25 layers of 0.4 mm up the stem, then 50 layers of 0.2 mm up the sloped cap.
    expect(adapt.stats.layers).toBe(75);
    expect(adapt.gcode.includes('NaN')).toBe(false);
    const raw = layerRows(adapt.gcode);
    const rows = raw.map((r, i) => ({
      ...r,
      h: r.z - (i === 0 ? 0 : raw[i - 1].z),
      ratio: r.e / r.len,
    }));
    const coarse = rows.find((r) => r.z > 2 && Math.abs(r.h - 0.4) < 1e-6);
    const fine = rows.find((r) => r.z > 12 && Math.abs(r.h - 0.2) < 1e-6);
    expect(coarse).toBeTruthy();
    expect(fine).toBeTruthy();
    // E per mm is proportional to the layer thickness: half the thickness, half the plastic.
    expect(fine!.ratio / coarse!.ratio).toBeCloseTo(0.5, 3);
    // The first layer keeps the first layer height.
    expect(rows[0].z).toBeCloseTo(0.4, 6);
    // No layer is planned above the model top.
    expect(Math.max(...rows.map((r) => r.z))).toBeLessThanOrEqual(20 + 1e-6);
  });

  test('top and bottom solid shells keep their thickness in mm on thin layers', () => {
    const { Manifold } = getKernel();
    // Cone, z 0..10: every layer after the 0.2 mm first layer prints at the 0.2 mm minimum.
    const part = Manifold.cylinder(10, 8, 2, 48, true).translate([110, 110, 5]);
    const res = slice(obj(part), {
      ...S,
      layerHeight: 0.4,
      firstLayerHeight: 0.2,
      minLayerHeight: 0.2,
      bottomLayers: 2,
      topLayers: 2,
      infillDensity: 20,
      infillPattern: 'lines',
    });
    const types = layerTypes(res.gcode);
    expect(types.length).toBe(50);
    // Bottom shell: 0.2 + 0.4 = 0.6 mm = 3 thin layers. Top shell: 2 × 0.4 = 0.8 mm = 4 thin layers.
    expect(types.filter((t) => t.has('Solid')).length).toBe(7);
    expect(types[0].has('Solid')).toBe(true);
    expect(types[2].has('Solid')).toBe(true);
    expect(types[3].has('Infill')).toBe(true);
    expect(types[3].has('Solid')).toBe(false);
    expect(types[45].has('Infill')).toBe(true);
    expect(types[45].has('Solid')).toBe(false);
    for (let i = 46; i < 50; i++) expect(types[i].has('Solid')).toBe(true);
  });

  test('solid shells with adaptive layers off still count layers', () => {
    const { Manifold } = getKernel();
    const part = Manifold.cylinder(10, 8, 2, 48, true).translate([110, 110, 5]);
    const res = slice(obj(part), {
      ...S,
      adaptiveLayers: false,
      layerHeight: 0.2,
      firstLayerHeight: 0.2,
      bottomLayers: 2,
      topLayers: 2,
      infillDensity: 20,
      infillPattern: 'lines',
    });
    const types = layerTypes(res.gcode);
    expect(types.filter((t) => t.has('Solid')).length).toBe(4);
  });

  test('support planning uses the real layer thickness on an adaptive plate', () => {
    const { Manifold } = getKernel();
    const stem = Manifold.cube([10, 10, 10], true).translate([110, 110, 5]);
    const top = Manifold.cube([30, 30, 4], true).translate([110, 110, 12]);
    const cone = Manifold.cylinder(10, 6, 2, 32, true).translate([135, 110, 5]);
    const res = slice(obj(stem.add(top).add(cone)), { ...S, support: true });
    expect(res.gcode.includes('NaN')).toBe(false);
    expect(res.gcode).toContain(';TYPE:Support');
    const rows = layerRows(res.gcode);
    expect(rows.some((r) => Math.abs(r.z % 0.2) < 1e-6 && r.z > 1 && Math.abs(r.z % 0.4) > 1e-6)).toBe(true);
  });
});

describe('adaptive layer settings', () => {
  test('settings keep the adaptive values and old files use the defaults', () => {
    const kept = sanitizeSettings({ adaptiveLayers: true, minLayerHeight: 0.15 });
    expect(kept.adaptiveLayers).toBe(true);
    expect(kept.minLayerHeight).toBe(0.15);
    const bad = sanitizeSettings({ adaptiveLayers: 'yes', minLayerHeight: 'thin' });
    expect(bad.adaptiveLayers).toBe(false);
    expect(bad.minLayerHeight).toBe(DEFAULT_SETTINGS.minLayerHeight);
    const back = deserializeProject(
      serializeProject([], { ...DEFAULT_SETTINGS, adaptiveLayers: true, minLayerHeight: 0.12 }),
    );
    expect(back.settings.adaptiveLayers).toBe(true);
    expect(back.settings.minLayerHeight).toBe(0.12);
    // A minimum above the layer height is lowered to the layer height.
    expect(sanitizeSettings({ layerHeight: 0.12, minLayerHeight: 0.3 }).minLayerHeight).toBe(0.12);
  });

  test('lowering the layer height keeps the minimum at or below it', () => {
    const s = () => useStore.getState();
    s().setSettings({ adaptiveLayers: true, layerHeight: 0.4, minLayerHeight: 0.24 });
    expect(s().settings.minLayerHeight).toBe(0.24);
    s().setSettings({ layerHeight: 0.2 });
    expect(s().settings.layerHeight).toBe(0.2);
    expect(s().settings.minLayerHeight).toBe(0.2);
    // Raising the minimum above the layer height is lowered too.
    s().setSettings({ minLayerHeight: 0.5 });
    expect(s().settings.minLayerHeight).toBe(0.2);
  });
});

describe('store adaptive layer slicing', () => {
  const s = () => useStore.getState();

  const fast = {
    layerHeight: 2,
    firstLayerHeight: 2,
    minLayerHeight: 1,
    perimeters: 1,
    topLayers: 1,
    bottomLayers: 1,
    infillDensity: 0,
    gapFill: false,
    adhesion: 'none' as const,
    support: false,
    retract: false,
    fanPercent: 0,
    seamPosition: 'nearest' as const,
  };

  test('sliceNow prints a cone in thin layers and the preview follows them', async () => {
    s().addShape('cone');
    s().setSettings({ ...fast, adaptiveLayers: true });
    await s().sliceNow();
    const st = s();
    expect(st.notice).toBeNull();
    const g = st.gcode!;
    expect(g).toContain(';adaptive_layers=1 min_layer_height=1');
    // 30 mm cone: 2 mm first layer, then 1 mm layers = 29 layers.
    expect(st.sliceStats!.layers).toBe(29);
    const zs = [...g.matchAll(/^;Z:([\d.]+)/gm)].map((m) => parseFloat(m[1]));
    expect(zs[0]).toBeCloseTo(2, 6);
    for (let i = 1; i < zs.length; i++) expect(zs[i] - zs[i - 1]).toBeCloseTo(1, 6);
    const layers = st.preview!.layers;
    expect(layers[0].z).toBeCloseTo(2, 6);
    expect(layers[layers.length - 1].z).toBeGreaterThan(27);
    for (let i = 1; i < layers.length; i++) expect(layers[i].z - layers[i - 1].z).toBeCloseTo(1, 6);
  });

  test('the same cone with adaptive layers off prints at one layer height', async () => {
    s().addShape('cone');
    s().setSettings({ ...fast, adaptiveLayers: false });
    await s().sliceNow();
    expect(s().notice).toBeNull();
    expect(s().sliceStats!.layers).toBe(15);
    expect(s().gcode).not.toContain(';adaptive_layers');
  });

  test('an external engine slice with adaptive layers on shows a note', async () => {
    s().addShape('box');
    Object.defineProperty(globalThis, 'window', {
      value: {
        api: {
          runSlicer: async () => ({
            ok: true,
            gcode: 'G90\nM83\nG1 X10 Y10 E1 F1200\nG1 X20 Y10 E1\n',
          }),
        },
      },
      configurable: true,
      writable: true,
    });
    try {
      s().setSettings({ engine: 'prusaslicer', adaptiveLayers: true });
      await s().sliceNow();
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
    expect(s().notice?.kind).toBe('info');
    expect(s().notice?.text).toContain('Adaptive layers are approximated');
    expect(s().preview).not.toBeNull();
  });
});
