import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module, { type Manifold } from 'manifold-3d';
import { getKernel, setKernel } from '../src/core/kernel';
import { adaptiveLayerPlan, layerHeightAt, planLayers, slice, variableLayerPlan } from '../src/core/slicer';
import { deserializeProject, sanitizeHeightRanges, sanitizeSettings, serializeProject } from '../src/core/project';
import { DEFAULT_SETTINGS, type HeightRange, type PrintSettings } from '../src/core/types';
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

/** Base test settings: 0.4 mm layers, no support or adhesion. */
const S: PrintSettings = {
  ...DEFAULT_SETTINGS,
  layerHeight: 0.4,
  firstLayerHeight: 0.4,
  perimeters: 1,
  topLayers: 1,
  bottomLayers: 1,
  infillDensity: 20,
  infillPattern: 'grid',
  gapFill: false,
  adhesion: 'none',
  support: false,
  retract: false,
  fanPercent: 0,
  seamPosition: 'nearest',
};

function box(sx: number, sy: number, sz: number): Manifold {
  return getKernel()
    .Manifold.cube([sx, sy, sz], true)
    .translate([110, 110, sz / 2]);
}

const obj = (manifold: Manifold, heightRanges?: HeightRange[]) => [{ id: 'a', name: 'part', manifold, heightRanges }];

/** Layer top Z values from the G-code (`;Z:` marks each layer). */
function layerZs(gcode: string): number[] {
  return [...gcode.matchAll(/^;Z:([\d.]+)/gm)].map((m) => parseFloat(m[1]));
}

/** Feature names printed on each layer (`;TYPE:` lines), in layer order. */
function layerRecs(gcode: string): { z: number; types: Set<string> }[] {
  const out: { z: number; types: Set<string> }[] = [];
  for (const line of gcode.split('\n')) {
    if (line.startsWith(';Z:')) out.push({ z: parseFloat(line.slice(3)), types: new Set() });
    else if (line.startsWith(';TYPE:')) out[out.length - 1]?.types.add(line.slice(6).trim());
  }
  return out;
}

describe('variable layer height plan', () => {
  const bands: PrintSettings = {
    ...S,
    variableLayerHeight: true,
    layerHeightBands: [{ fromZ: 2, toZ: 4, layerHeight: 0.2 }],
  };

  test('a band lowers the layer height inside it and keeps the normal height outside', () => {
    const heightAt = layerHeightAt(bands, []);
    expect(heightAt(0.5)).toBeCloseTo(0.4, 9);
    expect(heightAt(2)).toBeCloseTo(0.2, 9);
    expect(heightAt(3.9)).toBeCloseTo(0.2, 9);
    expect(heightAt(4)).toBeCloseTo(0.4, 9);
    const plan = variableLayerPlan(10, bands, heightAt);
    // Layers 0.4..2.0 are 0.4 mm (5 layers), 2.0..4.0 are 0.2 mm (10 layers), 4.0..10.0 are 0.4 mm (15 layers).
    expect(plan.tops.length).toBe(30);
    expect(plan.tops[plan.tops.length - 1]).toBeCloseTo(10, 6);
    for (let i = 1; i < plan.tops.length; i++) {
      const z = plan.tops[i - 1];
      const h = plan.tops[i] - plan.tops[i - 1];
      if (z >= 2 - 1e-9 && z < 4 - 1e-9) expect(h).toBeCloseTo(0.2, 6);
      else expect(h).toBeCloseTo(0.4, 6);
    }
  });

  test('a band height above the plate layer height is capped at the plate layer height', () => {
    const cfg: PrintSettings = {
      ...S,
      variableLayerHeight: true,
      layerHeightBands: [{ fromZ: 0, toZ: 10, layerHeight: 0.9 }],
    };
    expect(layerHeightAt(cfg, [])(1)).toBeCloseTo(0.4, 9);
    const plan = planLayers(10, cfg, []);
    // Not finer than the plate layer height: the plain one-height plan.
    expect(plan.tops.length).toBe(25);
  });

  test('variable layer height is off when the switch is off', () => {
    const cfg: PrintSettings = { ...bands, variableLayerHeight: false };
    const plan = planLayers(10, cfg, []);
    expect(plan.tops.length).toBe(25);
  });

  test('adaptive layers use the band height as the tallest layer in the band', () => {
    const cfg: PrintSettings = { ...bands, adaptiveLayers: true, minLayerHeight: 0.1 };
    const plan = adaptiveLayerPlan(10, cfg, () => 1, layerHeightAt(cfg, []));
    // At a 45 degree slope strength the layer is the band minimum: 0.2 inside the band, 0.2 outside only if min is 0.1...
    // Outside the band the adaptive minimum is 0.1, inside it is capped by the band height of 0.2.
    const zs = plan.tops;
    let outsideMin = 1;
    for (let i = 1; i < zs.length; i++) {
      const z = zs[i - 1];
      const h = zs[i] - zs[i - 1];
      if (z > 0.5 && z < 2) outsideMin = Math.min(outsideMin, h);
      if (z > 2.2 && z < 3.8) expect(h).toBeLessThanOrEqual(0.2 + 1e-6);
    }
    expect(outsideMin).toBeCloseTo(0.1, 6);
    expect(zs[zs.length - 1]).toBeCloseTo(10, 6);
  });

  test('slice prints variable layers inside the band', () => {
    const res = slice(obj(box(10, 10, 10)), bands);
    expect(res.gcode).not.toContain('NaN');
    expect(res.gcode).toContain(';variable_layer_height=1 bands=1');
    const zs = layerZs(res.gcode);
    expect(zs.length).toBe(30);
    expect(zs[zs.length - 1]).toBeCloseTo(10, 3);
    // A 0.2 mm layer inside the band (top 2.2) and a 0.4 mm layer outside it (top 1.6).
    expect(zs.some((z) => Math.abs(z - 2.2) < 1e-3)).toBe(true);
    expect(zs.some((z) => Math.abs(z - 1.6) < 1e-3)).toBe(true);
  });

  test('bands are saved and loaded with the project; bad entries are dropped', () => {
    const kept = sanitizeSettings({ variableLayerHeight: true, layerHeightBands: [{ fromZ: 1, toZ: 3, layerHeight: 0.15 }] });
    expect(kept.variableLayerHeight).toBe(true);
    expect(kept.layerHeightBands).toEqual([{ fromZ: 1, toZ: 3, layerHeight: 0.15 }]);
    const bad = sanitizeSettings({
      variableLayerHeight: 'yes',
      layerHeightBands: [{ fromZ: 5, toZ: 2, layerHeight: 0.2 }, { fromZ: 0, toZ: 4 }, 'x', { fromZ: 0, toZ: 4, layerHeight: 0.2 }],
    });
    expect(bad.variableLayerHeight).toBe(false);
    expect(bad.layerHeightBands).toEqual([{ fromZ: 0, toZ: 4, layerHeight: 0.2 }]);
    const back = deserializeProject(serializeProject([], { ...bands }));
    expect(back.settings.variableLayerHeight).toBe(true);
    expect(back.settings.layerHeightBands.length).toBe(1);
    expect(back.settings.layerHeightBands[0].layerHeight).toBeCloseTo(0.2, 9);
    // A band or range thicker than the plate layer height is capped on load.
    const capped = deserializeProject(
      serializeProject(
        [
          {
            id: 'a',
            name: 'p',
            color: '#6ea8fe',
            position: [0, 0, 0],
            rotation: [0, 0, 0],
            scale: [1, 1, 1],
            visible: true,
            manifold: box(10, 10, 10),
            heightRanges: [{ id: 'hr1', fromZ: 0, toZ: 10, layerHeight: 0.9, perimeters: 1, infillDensity: 0, infillPattern: 'grid' }],
          },
        ],
        { ...S, variableLayerHeight: true, layerHeightBands: [{ fromZ: 0, toZ: 10, layerHeight: 0.9 }] },
      ),
    );
    expect(capped.settings.layerHeightBands[0].layerHeight).toBeCloseTo(0.4, 9);
    expect(capped.objects[0].heightRanges?.[0].layerHeight).toBeCloseTo(0.4, 9);
  });
});

describe('height range modifiers', () => {
  const range = (patch: Partial<HeightRange>): HeightRange => ({
    id: 'hr1',
    fromZ: 4,
    toZ: 6,
    layerHeight: 0.2,
    perimeters: 2,
    infillDensity: 0,
    infillPattern: 'concentric',
    ...patch,
  });

  test('a range changes the layer height, walls and infill of the object inside it', () => {
    const res = slice(obj(box(10, 10, 10), [range({})]), S);
    expect(res.gcode).not.toContain('NaN');
    expect(res.gcode).toContain(';height_ranges=1');
    const recs = layerRecs(res.gcode);
    // Layers are 0.4 up to 4.0, then 0.2 from 4.0 to 6.0, then 0.4 up to 10.0.
    for (let i = 1; i < recs.length; i++) {
      const a = recs[i - 1].z;
      const b = recs[i].z;
      const h = b - a;
      if (a >= 4 - 1e-6 && a < 6 - 1e-6) expect(h).toBeCloseTo(0.2, 4);
      else if (b <= 10 + 1e-6) expect(h).toBeCloseTo(0.4, 4);
    }
    // Infill inside the range is 0%: no Infill lines between 4 and 6 mm. Below the range there is infill.
    const below = recs.filter((r) => r.z > 1.2 && r.z < 3.8);
    expect(below.length).toBeGreaterThan(0);
    expect(below.every((r) => r.types.has('Infill'))).toBe(true);
    const inside = recs.filter((r) => r.z > 4.2 && r.z < 5.8);
    expect(inside.length).toBeGreaterThan(0);
    expect(inside.every((r) => !r.types.has('Infill'))).toBe(true);
  });

  test('a range beats the object settings; object settings beat the plate', () => {
    const part = box(10, 10, 10);
    const plain = slice([{ id: 'a', name: 'p', manifold: part, settings: { perimeters: 1, infillDensity: 20, infillPattern: 'grid' } }], S);
    const ranged = slice(
      [
        {
          id: 'a',
          name: 'p',
          manifold: part,
          settings: { perimeters: 1, infillDensity: 20, infillPattern: 'grid' },
          heightRanges: [range({ fromZ: 0, toZ: 10, perimeters: 3, infillDensity: 0 })],
        },
      ],
      S,
    );
    // More walls and no infill over the whole model: more filament in the walls and no Infill lines.
    const types = layerRecs(ranged.gcode);
    expect(types.some((r) => r.types.has('Infill'))).toBe(false);
    expect(ranged.gcode).not.toBe(plain.gcode);
    expect(types.length).toBeGreaterThan(plain.gcode.split(';Z:').length - 1);
  });

  test('a range outside the object height does nothing', () => {
    const plain = slice(obj(box(10, 10, 10)), S);
    const far = slice(obj(box(10, 10, 10), [range({ fromZ: 50, toZ: 60 })]), S);
    expect(layerZs(far.gcode)).toEqual(layerZs(plain.gcode));
  });

  test('a range of a short part does not change the layers of a taller part', () => {
    const short = box(10, 10, 10);
    const tall = box(10, 10, 30);
    const plain = slice(
      [
        { id: 'a', name: 'short', manifold: short },
        { id: 'b', name: 'tall', manifold: tall },
      ],
      S,
    );
    // The range sits at 20..30 mm: above the short part, so it counts for nothing.
    const ranged = slice(
      [
        { id: 'a', name: 'short', manifold: short, heightRanges: [range({ fromZ: 20, toZ: 30, layerHeight: 0.1 })] },
        { id: 'b', name: 'tall', manifold: tall },
      ],
      S,
    );
    expect(layerZs(ranged.gcode)).toEqual(layerZs(plain.gcode));
    // A range inside the short part does set thin layers at those heights on the plate.
    const inside = slice(
      [
        { id: 'a', name: 'short', manifold: short, heightRanges: [range({ fromZ: 4, toZ: 6, layerHeight: 0.1 })] },
        { id: 'b', name: 'tall', manifold: tall },
      ],
      S,
    );
    expect(layerZs(inside.gcode).some((z) => Math.abs(z - 4.1) < 1e-3)).toBe(true);
  });

  test('overlapping height ranges use the last one', () => {
    const heightAt = layerHeightAt(S, [
      { heightRanges: [range({ id: 'a', fromZ: 0, toZ: 10, layerHeight: 0.2 }), range({ id: 'b', fromZ: 0, toZ: 10, layerHeight: 0.3 })] },
    ]);
    expect(heightAt(5)).toBeCloseTo(0.3, 9);
    const single = slice(
      obj(box(10, 10, 10), [
        range({ id: 'a', fromZ: 0, toZ: 10, layerHeight: 0.2 }),
        range({ id: 'b', fromZ: 0, toZ: 10, layerHeight: 0.3 }),
      ]),
      S,
    );
    const zs = layerZs(single.gcode);
    // Layers after the first are 0.3 mm.
    expect(zs[1] - zs[0]).toBeCloseTo(0.3, 6);
  });

  test('height ranges are saved and loaded with the project; bad entries are dropped', () => {
    const kept: HeightRange[] = [range({})];
    const back = deserializeProject(
      serializeProject(
        [
          {
            id: 'a',
            name: 'p',
            color: '#6ea8fe',
            position: [0, 0, 0],
            rotation: [0, 0, 0],
            scale: [1, 1, 1],
            visible: true,
            manifold: box(10, 10, 10),
            heightRanges: kept,
          },
        ],
        S,
      ),
    );
    expect(back.objects[0].heightRanges?.length).toBe(1);
    expect(back.objects[0].heightRanges?.[0]).toEqual(kept[0]);
    expect(
      sanitizeHeightRanges([
        { fromZ: 6, toZ: 4, layerHeight: 0.2, perimeters: 2, infillDensity: 0 },
        'x',
        { fromZ: 0, toZ: 5, layerHeight: 0.2, perimeters: 2, infillDensity: 90, infillPattern: 'lines' },
      ]),
    ).toEqual([{ id: 'hr_3', fromZ: 0, toZ: 5, layerHeight: 0.2, perimeters: 2, infillDensity: 90, infillPattern: 'lines' }]);
    expect(sanitizeHeightRanges('nope')).toBeUndefined();
  });
});

describe('store variable layer height and height range slicing', () => {
  const s = () => useStore.getState();

  const fast = {
    layerHeight: 1,
    firstLayerHeight: 1,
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

  test('variable layer height bands slice with the band height through sliceNow', async () => {
    s().addShape('box');
    s().setSettings({
      ...fast,
      variableLayerHeight: true,
      layerHeightBands: [{ fromZ: 5, toZ: 15, layerHeight: 0.5 }],
    });
    await s().sliceNow();
    expect(s().notice).toBeNull();
    const zs = layerZs(s().gcode!);
    expect(zs).toContain(5);
    expect(zs).toContain(5.5);
    expect(zs).toContain(14.5);
    expect(zs).toContain(15);
    expect(s().preview!.layers.length).toBe(zs.length);
  });

  test('add, patch and remove a height range on an object', () => {
    s().addShape('box');
    const o = s().objects[0];
    s().setSettings(fast);
    s().addHeightRange(o.id);
    const added = s().objects[0].heightRanges!;
    expect(added.length).toBe(1);
    // Full object height (30 mm box) and the current layer height.
    expect(added[0].toZ).toBeCloseTo(30, 1);
    expect(added[0].layerHeight).toBe(1);
    const rid = added[0].id;
    s().patchHeightRange(o.id, rid, { fromZ: 10, toZ: 20, layerHeight: 5, perimeters: 3, infillDensity: 150 });
    const patched = s().objects[0].heightRanges![0];
    expect(patched.fromZ).toBe(10);
    expect(patched.toZ).toBe(20);
    // Clamped to the plate layer height and to valid values.
    expect(patched.layerHeight).toBe(1);
    expect(patched.perimeters).toBe(3);
    expect(patched.infillDensity).toBe(100);
    s().removeHeightRange(o.id, rid);
    expect(s().objects[0].heightRanges).toBeUndefined();
  });

  test('a height range slices through sliceNow and sets a variable layer plan', async () => {
    s().addShape('box');
    const o = s().objects[0];
    s().setSettings(fast);
    s().addHeightRange(o.id);
    const rid = s().objects[0].heightRanges![0].id;
    s().patchHeightRange(o.id, rid, { fromZ: 10, toZ: 20, layerHeight: 0.5 });
    await s().sliceNow();
    expect(s().notice).toBeNull();
    const zs = layerZs(s().gcode!);
    // 0..10 at 1 mm (10 layers), 10..20 at 0.5 mm (20 layers), 20..30 at 1 mm (10 layers) = 40 layers.
    expect(zs.length).toBe(40);
    expect(zs[9]).toBeCloseTo(10, 4);
    expect(zs[29]).toBeCloseTo(20, 4);
    expect(s().sliceStats!.layers).toBe(40);
    expect(s().gcode).toContain(';height_ranges=1');
  });

  test('an external engine slice with variable layers shows a note', async () => {
    s().addShape('box');
    s().setSettings({ ...fast, variableLayerHeight: true, layerHeightBands: [{ fromZ: 0, toZ: 10, layerHeight: 0.5 }] });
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
      s().setSettings({ engine: 'prusaslicer' });
      await s().sliceNow();
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
    expect(s().notice?.kind).toBe('info');
    expect(s().notice?.text).toContain('Variable layer height bands are approximated');
  });
});
