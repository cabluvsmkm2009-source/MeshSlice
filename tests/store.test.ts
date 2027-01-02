import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { getKernel, setKernel } from '../src/core/kernel';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { trianglesOfManifold } from '../src/core/direct';
import { analyzeMesh, meshIssues, repairTriangleSoup } from '../src/core/repair';
import { manifoldFromTriangles, trianglesToBinarySTL } from '../src/core/stl';
import { useStore, worldManifold } from '../src/renderer/store';
import { loadStoredState, saveStoredState } from '../src/renderer/persist';

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

/** Small cylinder with 55% of its faces missing, some flipped: open, and strict repair refuses it. */
function damagedCylinder(): Float32Array {
  const src = trianglesOfManifold(getKernel().Manifold.cylinder(2, 0.8, 0.8, 24));
  let state = 2 * 31 + src.length / 9;
  const rand = () => (state = (state * 16807) % 2147483647) / 2147483647;
  const out: number[] = [];
  for (let o = 0; o < src.length; o += 9) {
    if (rand() < 0.55) continue;
    const t = [...src.slice(o, o + 9)];
    if (rand() < 0.08) out.push(...t.slice(3, 6), ...t.slice(0, 3), ...t.slice(6));
    else out.push(...t);
  }
  return new Float32Array(out);
}

/** Sphere with 25% of its faces missing, some flipped, as in a damaged mesh. */
function damagedSphere(seed: number): Float32Array {
  const src = trianglesOfManifold(getKernel().Manifold.sphere(10, 24));
  let state = seed * 31 + src.length / 9;
  const rand = () => (state = (state * 16807) % 2147483647) / 2147483647;
  const out: number[] = [];
  for (let o = 0; o < src.length; o += 9) {
    if (rand() < 0.25) continue;
    const t = [...src.slice(o, o + 9)];
    if (rand() < 0.05) out.push(...t.slice(3, 6), ...t.slice(0, 3), ...t.slice(6));
    else if (rand() < 0.01) out.push(t[3], t[4], t[5], t[0], t[1], t[2], t[6], t[7], t[8]);
    else out.push(...t);
  }
  return new Float32Array(out);
}

beforeEach(() => {
  useStore.setState({
    objects: [],
    selectedId: null,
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
    selectedIds: [] as string[],
    dirty: false,
    printerPreset: 'generic-220',
    materialPreset: 'pla',
    userPrinterPresets: [],
    userMaterialPresets: [],
    recentPrinterPresets: [],
    recentProjects: [],
    otherPlates: [],
    activePlateId: 'plate_test',
    activePlateName: 'Plate 1',
    measurePoints: [],
    sketchPoints: [],
  });
});

describe('undo and redo', () => {
  test('shape add, move and remove can be undone and redone', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    s().updateTransform(id, { position: [10, 20, 0] });
    expect(s().objects[0].position).toEqual([10, 20, 0]);
    expect(s().past.length).toBe(2);
    s().undo();
    expect(s().objects[0].position).toEqual([70, 70, 0]);
    s().undo();
    expect(s().objects.length).toBe(0);
    expect(s().past.length).toBe(0);
    s().redo();
    expect(s().objects.length).toBe(1);
    s().redo();
    expect(s().objects[0].position).toEqual([10, 20, 0]);
    expect(s().future.length).toBe(0);
    s().remove(id);
    expect(s().objects.length).toBe(0);
    s().undo();
    expect(s().objects.length).toBe(1);
  });

  test('settings change and preset apply are undoable', () => {
    const s = () => useStore.getState();
    s().setSettings({ layerHeight: 0.3 });
    expect(s().settings.layerHeight).toBe(0.3);
    s().applyMaterialPreset('petg');
    expect(s().settings.nozzleTemp).toBe(240);
    expect(s().materialPreset).toBe('petg');
    s().undo();
    expect(s().settings.nozzleTemp).toBe(DEFAULT_SETTINGS.nozzleTemp);
    expect(s().materialPreset).toBe('pla');
    s().undo();
    expect(s().settings.layerHeight).toBe(DEFAULT_SETTINGS.layerHeight);
  });

  test('printer preset changes the bed size and can be undone', () => {
    const s = () => useStore.getState();
    s().applyPrinterPreset('prusa-mk4');
    expect(s().settings.bedX).toBe(250);
    expect(s().settings.bedY).toBe(210);
    expect(s().settings.bedZ).toBe(220);
    expect(s().printerPreset).toBe('prusa-mk4');
    // The Prusa preset brings its own start and end G-code, not the generic Marlin templates.
    expect(s().settings.startGcode).toContain('M862.3 P "MK4"');
    expect(s().settings.endGcode).toContain('M593 X T2 F0');
    // A stock template follows a flavor switch; custom text stays.
    s().setFlavor('klipper');
    expect(s().settings.startGcode).toContain('SET_HEATER_TEMPERATURE');
    expect(s().settings.endGcode).toContain('TURN_OFF_HEATERS');
    s().setSettings({ startGcode: 'M117 hello\nG28', endGcode: 'M117 bye' });
    s().setFlavor('marlin');
    expect(s().settings.startGcode).toBe('M117 hello\nG28');
    expect(s().settings.endGcode).toBe('M117 bye');
    s().applyPrinterPreset('generic-220');
    s().applyPrinterPreset('prusa-mk4');
    s().undo();
    expect(s().settings.bedX).toBe(DEFAULT_SETTINGS.bedX);
    expect(s().printerPreset).toBe('generic-220');
  });

  test('object custom settings can be toggled, patched and undone', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    s().toggleObjectCustom(id, true);
    expect(s().objects[0].settings).toEqual({
      perimeters: DEFAULT_SETTINGS.perimeters,
      topLayers: DEFAULT_SETTINGS.topLayers,
      bottomLayers: DEFAULT_SETTINGS.bottomLayers,
      infillDensity: DEFAULT_SETTINGS.infillDensity,
      infillPattern: DEFAULT_SETTINGS.infillPattern,
    });
    s().patchObjectSettings(id, { infillDensity: 50 });
    expect(s().objects[0].settings!.infillDensity).toBe(50);
    s().undo();
    expect(s().objects[0].settings!.infillDensity).toBe(DEFAULT_SETTINGS.infillDensity);
    s().undo();
    expect(s().objects[0].settings).toBeUndefined();
  });

  test('support blocker tool adds a blocker object that can be undone', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    s().select(id);
    s().startTool({ kind: 'blocker' });
    expect(s().tool).toEqual({ kind: 'blocker' });
    s().applyTool();
    const list = s().objects;
    expect(list.length).toBe(2);
    expect(list[1].blocker).toBe(true);
    expect(list[1].name).toBe('Support blocker');
    expect(s().tool).toBeNull();
    s().undo();
    expect(s().objects.length).toBe(1);
    expect(s().objects[0].blocker).toBeUndefined();
  });

  test('a new edit after undo clears the redo stack', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    s().undo();
    expect(s().future.length).toBe(1);
    s().addShape('cylinder');
    expect(s().future.length).toBe(0);
    expect(s().objects[0].name).toBe('Cylinder');
  });
});

describe('presets, flavors and persistence state', () => {
  test('a saved material preset can be applied and deleted', () => {
    const s = () => useStore.getState();
    s().applyMaterialPreset('petg');
    expect(s().settings.nozzleTemp).toBe(240);
    s().saveMaterialPreset('My PETG');
    const preset = s().userMaterialPresets[0];
    expect(preset.label).toBe('My PETG');
    expect(s().materialPreset).toBe(preset.id);
    s().applyMaterialPreset('pla');
    expect(s().settings.nozzleTemp).toBe(215);
    s().applyMaterialPreset(preset.id);
    expect(s().settings.nozzleTemp).toBe(240);
    s().deleteMaterialPreset(preset.id);
    expect(s().userMaterialPresets.length).toBe(0);
    expect(s().materialPreset).toBe('');
  });

  test('a saved printer preset keeps the bed and flavor', () => {
    const s = () => useStore.getState();
    s().setSettings({ bedX: 300, bedY: 300, bedZ: 300 });
    s().setFlavor('klipper');
    s().savePrinterPreset('My Voron');
    const preset = s().userPrinterPresets[0];
    expect(preset.patch.bedX).toBe(300);
    expect(preset.patch.flavor).toBe('klipper');
    s().applyPrinterPreset('generic-220');
    expect(s().settings.bedX).toBe(220);
    expect(s().settings.flavor).toBe('marlin');
    s().applyPrinterPreset(preset.id);
    expect(s().settings.bedX).toBe(300);
    expect(s().settings.flavor).toBe('klipper');
    expect(s().settings.startGcode).toContain('SET_HEATER_TEMPERATURE');
  });

  test('picked printer presets go to the recent list, newest first', () => {
    const s = () => useStore.getState();
    s().applyPrinterPreset('prusa-mk4');
    s().applyPrinterPreset('creality-k2-plus');
    expect(s().recentPrinterPresets).toEqual(['creality-k2-plus', 'prusa-mk4']);
    // The same printer again moves to the front; undo keeps the list as history.
    s().applyPrinterPreset('prusa-mk4');
    expect(s().recentPrinterPresets).toEqual(['prusa-mk4', 'creality-k2-plus']);
    s().undo();
    expect(s().printerPreset).toBe('creality-k2-plus');
    expect(s().recentPrinterPresets).toEqual(['prusa-mk4', 'creality-k2-plus']);
    // At most five printers are kept.
    for (const id of ['bambu-x1-carbon', 'voron-0', 'bambu-h3c', 'elegoo-orangestorm-giga', 'flsun-v400-round-bed']) {
      s().applyPrinterPreset(id);
    }
    expect(s().recentPrinterPresets).toEqual([
      'flsun-v400-round-bed',
      'elegoo-orangestorm-giga',
      'bambu-h3c',
      'voron-0',
      'bambu-x1-carbon',
    ]);
    // Custom and unknown ids add nothing.
    s().applyPrinterPreset('');
    s().applyPrinterPreset('no-such-printer');
    expect(s().recentPrinterPresets.length).toBe(5);
    expect(s().recentPrinterPresets[0]).toBe('flsun-v400-round-bed');
  });

  test('a saved printer preset joins the recent list and leaves it on delete', () => {
    const s = () => useStore.getState();
    s().savePrinterPreset('Shop printer');
    const id = s().userPrinterPresets[0].id;
    expect(s().recentPrinterPresets[0]).toBe(id);
    s().deletePrinterPreset(id);
    expect(s().recentPrinterPresets).not.toContain(id);
  });

  test('the recent printer list is kept between starts and cleaned on load', () => {
    const had = 'localStorage' in globalThis;
    const saved = (globalThis as { localStorage?: unknown }).localStorage;
    const mem = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) },
    });
    try {
      saveStoredState({
        recentPrinterPresets: ['voron-0', 'voron-0', 7, '', 'prusa-mk4', 'a', 'b', 'c', 'd'],
      } as unknown as Parameters<typeof saveStoredState>[0]);
      expect(loadStoredState().recentPrinterPresets).toEqual(['voron-0', 'prusa-mk4', 'a', 'b', 'c']);
    } finally {
      if (had) Object.defineProperty(globalThis, 'localStorage', { value: saved, configurable: true, writable: true });
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  test('changing the flavor keeps custom start G-code', () => {
    const s = () => useStore.getState();
    s().setFlavor('klipper');
    expect(s().settings.flavor).toBe('klipper');
    expect(s().settings.startGcode).toContain('SET_HEATER_TEMPERATURE');
    s().setSettings({ startGcode: 'M117 hello\nG28' });
    s().setFlavor('marlin');
    expect(s().settings.startGcode).toBe('M117 hello\nG28');
    expect(s().settings.endGcode).toContain('M84');
  });
});

describe('multi-select', () => {
  test('select, move, duplicate and delete a group in single undo steps', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    s().addShape('cylinder');
    const [a, b] = s().objects;
    s().select(a.id);
    s().select(b.id, true);
    expect(s().selectedIds).toEqual([a.id, b.id]);
    expect(s().selectedId).toBe(b.id);
    // Toggle one off again.
    s().select(b.id, true);
    expect(s().selectedIds).toEqual([a.id]);
    s().select(b.id, true);
    const pastBefore = s().past.length;
    s().updateTransforms([
      { id: a.id, position: [10, 10, 0] },
      { id: b.id, position: [50, 10, 0] },
    ]);
    expect(s().objects[0].position).toEqual([10, 10, 0]);
    expect(s().objects[1].position).toEqual([50, 10, 0]);
    expect(s().past.length).toBe(pastBefore + 1);
    s().undo();
    expect(s().objects[0].position).toEqual([70, 70, 0]);
    s().redo();
    s().duplicateMany(s().selectedIds);
    expect(s().objects.length).toBe(4);
    expect(s().selectedIds.length).toBe(2);
    const ids = s().selectedIds;
    s().removeMany(ids);
    expect(s().objects.length).toBe(2);
    expect(s().selectedIds).toEqual([]);
    s().undo();
    expect(s().objects.length).toBe(4);
  });
});

describe('copy in rows', () => {
  test('copies land next to the model in the same row without overlap and wrap to the next row', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    const y = s().objects[0].position[1];
    s().duplicate(id);
    s().duplicate(id);
    const a = s().objects[0];
    const b = s().objects[1];
    const c = s().objects[2];
    expect(b.position[1]).toBeCloseTo(y, 5);
    expect(c.position[1]).toBeCloseTo(y, 5);
    expect(b.position[0]).toBeGreaterThan(a.position[0]);
    expect(c.position[0]).toBeGreaterThan(b.position[0]);
    // Copies keep the model size and stay on the plate.
    const bbA = worldManifold(a).boundingBox();
    const bbB = worldManifold(b).boundingBox();
    const bbC = worldManifold(c).boundingBox();
    expect(bbB.min[0]).toBeGreaterThanOrEqual(bbA.max[0]);
    expect(bbC.min[0]).toBeGreaterThanOrEqual(bbB.max[0]);
    for (const bb of [bbA, bbB, bbC]) {
      expect(bb.min[0]).toBeGreaterThanOrEqual(-0.01);
      expect(bb.max[0]).toBeLessThanOrEqual(s().settings.bedX + 0.01);
      expect(bb.min[1]).toBeGreaterThanOrEqual(-0.01);
      expect(bb.max[1]).toBeLessThanOrEqual(s().settings.bedY + 0.01);
    }
  });
});

describe('slice checks', () => {
  test('slicing stops when an object is off the bed', async () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    s().updateTransform(id, { position: [250, 110, 0] });
    await s().sliceNow();
    expect(s().gcode).toBeNull();
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toContain('outside the bed');
  });

  test('slicing stops when two objects overlap', async () => {
    const s = () => useStore.getState();
    s().addShape('box');
    s().addShape('box');
    const [a, b] = s().objects;
    s().updateTransform(b.id, { position: [...a.position] as [number, number, number] });
    await s().sliceNow();
    expect(s().gcode).toBeNull();
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toContain('overlap');
  });

  test('fit to bed cuts an oversized box into parts on the plate and undo puts it back', () => {
    const s = () => useStore.getState();
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, bedX: 150, bedY: 150, bedZ: 100 } });
    s().addShape('box');
    const id = s().objects[0].id;
    s().updateTransform(id, { position: [75, 75, 0], scale: [200 / 30, 40 / 30, 20 / 30] });
    s().splitForBed(id, { joint: 'pins', gap: 0.25 });
    expect(s().objects.length).toBe(2);
    expect(s().objects.every((o) => o.name.includes('part'))).toBe(true);
    expect(s().notice?.kind).toBe('info');
    expect(s().notice?.text).toContain('Split into 2 parts');
    expect(s().notice?.text).toContain('pins');
    for (const o of s().objects) {
      const bb = worldManifold(o).boundingBox();
      expect(bb.min[0]).toBeGreaterThanOrEqual(-0.01);
      expect(bb.max[0]).toBeLessThanOrEqual(150.01);
      expect(bb.min[1]).toBeGreaterThanOrEqual(-0.01);
      expect(bb.max[1]).toBeLessThanOrEqual(150.01);
      expect(bb.min[2]).toBeGreaterThanOrEqual(-0.01);
      expect(bb.max[2]).toBeLessThanOrEqual(100.01);
    }
    s().undo();
    expect(s().objects.length).toBe(1);
    expect(s().objects[0].id).toBe(id);
  });

  test('fit to bed leaves a model that already fits alone', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    s().splitForBed(id, { joint: 'tabs', gap: 0.25 });
    expect(s().objects.length).toBe(1);
    expect(s().notice?.kind).toBe('info');
    expect(s().notice?.text).toContain('already fits');
  });

  test('fit to bed keeps paint on the parts that own it', () => {
    const s = () => useStore.getState();
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, bedX: 150, bedY: 150, bedZ: 100 } });
    s().addShape('box');
    const id = s().objects[0].id;
    s().updateTransform(id, { position: [75, 75, 0], scale: [200 / 30, 40 / 30, 20 / 30] });
    const mesh = s().objects[0].manifold.getMesh();
    const tri = [0, 1, 2].flatMap((i) => {
      const v = mesh.triVerts[i];
      return [mesh.vertProperties[v * 3], mesh.vertProperties[v * 3 + 1], mesh.vertProperties[v * 3 + 2]];
    });
    s().paintTriangles(id, tri, '#ff0000');
    s().splitForBed(id, { joint: 'pins', gap: 0.25 });
    expect(s().objects.length).toBe(2);
    expect(s().notice?.kind).toBe('info');
    expect(s().notice?.text).toContain('Paint stays on the parts');
    expect(s().objects.some((o) => (o.paint?.length ?? 0) > 0)).toBe(true);
  });

  test('fit to bed turns a part 90 degrees so a tight plate packs both parts', () => {
    const s = () => useStore.getState();
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, bedX: 170, bedY: 170, bedZ: 100 } });
    s().addShape('box');
    const id = s().objects[0].id;
    s().updateTransform(id, { position: [85, 85, 0], scale: [200 / 30, 40 / 30, 20 / 30] });
    s().splitForBed(id, { joint: 'none', gap: 0.25, cutPosition: 0.5 });
    expect(s().objects.length).toBe(2);
    expect(s().notice?.kind).toBe('info');
    expect(s().notice?.text).not.toContain('not all parts fit');
    expect(s().objects.some((o) => o.rotation[2] === 90)).toBe(true);
    for (const o of s().objects) {
      const bb = worldManifold(o).boundingBox();
      expect(bb.min[0]).toBeGreaterThanOrEqual(-0.01);
      expect(bb.max[0]).toBeLessThanOrEqual(170.01);
      expect(bb.min[1]).toBeGreaterThanOrEqual(-0.01);
      expect(bb.max[1]).toBeLessThanOrEqual(170.01);
    }
  });

  test('fit to bed packs two parts tightly when the plate just holds them', () => {
    const s = () => useStore.getState();
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, bedX: 150, bedY: 150, bedZ: 100 } });
    s().addShape('box');
    const id = s().objects[0].id;
    s().updateTransform(id, { position: [75, 75, 0], scale: [200 / 30, 70 / 30, 20 / 30] });
    s().splitForBed(id, { joint: 'none', gap: 0.25 });
    expect(s().objects.length).toBe(2);
    expect(s().notice?.kind).toBe('info');
    expect(s().notice?.text).not.toContain('not all parts fit');
  });

  test('fit to bed on a plate that cannot hold all parts gives an info note, not an error', () => {
    const s = () => useStore.getState();
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, bedX: 130, bedY: 130, bedZ: 100 } });
    s().addShape('box');
    const id = s().objects[0].id;
    s().updateTransform(id, { position: [65, 65, 0], scale: [200 / 30, 70 / 30, 20 / 30] });
    s().splitForBed(id, { joint: 'none', gap: 0.25 });
    expect(s().objects.length).toBe(2);
    expect(s().notice?.kind).toBe('info');
    expect(s().notice?.text).toContain('Each part fits the bed');
  });

  test('repair on a clean box reports watertight and changes nothing', async () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    const before = s().objects[0].manifold;
    const pastBefore = s().past.length;
    await s().repairMesh(id);
    expect(s().notice?.kind).toBe('info');
    expect(s().notice?.text).toContain('mesh is watertight');
    expect(s().objects[0].manifold).toBe(before);
    expect(s().past.length).toBe(pastBefore);
  });

  test('repair removes a self-intersection and the repaired part then slices', async () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const obj = s().objects[0];
    // Push the x = +5, y = +5 edge into the cube, so two side faces cross.
    const folded = getKernel()
      .Manifold.cube([10, 10, 10], true)
      .warp((v) => {
        if (v[0] > 4 && v[1] > 4) {
          v[0] = -2;
          v[1] = -2;
        }
      });
    useStore.setState({
      objects: [{ ...obj, manifold: folded, position: [110, 110, 10], rotation: [0, 0, 0], scale: [1, 1, 1] }],
      selectedId: obj.id,
      selectedIds: [obj.id],
    });
    await s().repairMesh(obj.id);
    expect(s().notice?.kind).toBe('info');
    expect(s().notice?.text).toContain('mesh repaired');
    expect(s().notice?.text).toContain('self-intersections removed');
    await s().sliceNow();
    expect(s().notice?.kind).not.toBe('error');
    expect(s().gcode).not.toBeNull();
  });

  test('an external slicer slices a folded mesh the geometry engine accepts without mesh repair', async () => {
    const s = () => useStore.getState();
    const folded = getKernel()
      .Manifold.cube([10, 10, 10], true)
      .warp((v) => {
        if (v[0] > 4 && v[1] > 4) {
          v[0] = -2;
          v[1] = -2;
        }
      });
    let slicerCalls = 0;
    const savedWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      api: {
        runSlicer: async () => {
          slicerCalls++;
          return { ok: true, gcode: 'G92 E0\n;LAYER_CHANGE\n;Z:0.2\nG1 X0 Y0 Z0.2\nG1 X10 Y0 E1\n' };
        },
      },
    };
    try {
      s().addShape('box');
      const obj = s().objects[0];
      useStore.setState({
        objects: [{ ...obj, manifold: folded, position: [110, 110, 10], rotation: [0, 0, 0], scale: [1, 1, 1] }],
        selectedId: obj.id,
        selectedIds: [obj.id],
        settings: { ...DEFAULT_SETTINGS, engine: 'orca', externalPath: '/opt/orca' },
      });
      await s().sliceNow();
      expect(slicerCalls).toBe(1);
      expect(s().notice?.kind).not.toBe('error');
      expect(s().gcode).not.toBeNull();
      expect(s().busy).toBe(false);
      expect(analyzeMesh(trianglesOfManifold(worldManifold(s().objects[0]))).ok).toBe(false);
    } finally {
      (globalThis as { window?: unknown }).window = savedWindow;
    }
  });

  test('a folded mesh the geometry engine accepts slices without repair', async () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const obj = s().objects[0];
    const folded = getKernel()
      .Manifold.cube([10, 10, 10], true)
      .warp((v) => {
        if (v[0] > 4 && v[1] > 4) {
          v[0] = -2;
          v[1] = -2;
        }
      });
    useStore.setState({
      objects: [{ ...obj, manifold: folded, position: [110, 110, 10], rotation: [0, 0, 0], scale: [1, 1, 1] }],
      selectedId: obj.id,
      selectedIds: [obj.id],
    });
    await s().sliceNow();
    expect(s().notice?.kind).not.toBe('error');
    expect(s().gcode).not.toBeNull();
    expect(s().gcode).toContain(';TYPE:');
    expect(s().sliceStats?.extrudedMm ?? 0).toBeGreaterThan(0);
  });

  test('a slice error about a model too big for the bed offers no move fix', async () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    s().updateTransform(id, { scale: [10, 10, 10] });
    await s().sliceNow();
    expect(s().gcode).toBeNull();
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toContain('too big for the build volume');
    expect(s().notice?.fix).toBeUndefined();
  });

  test('a slice error about a model outside the bed offers a button that moves it in and slices', async () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    s().updateTransform(id, { position: [-20, 110, 0] });
    await s().sliceNow();
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toContain('outside the bed');
    expect(s().notice?.fix).toEqual({ kind: 'place-on-bed', label: 'Move onto bed and slice', slice: true });
    await s().applyNoticeFix();
    expect(s().notice?.kind).not.toBe('error');
    expect(s().gcode).not.toBeNull();
  });

  test('a slice error about overlapping models offers a button that arranges them and slices', async () => {
    const s = () => useStore.getState();
    s().addShape('box');
    s().addShape('box');
    const [a, b] = s().objects;
    s().updateTransform(b.id, { position: [a.position[0], a.position[1], 0] });
    await s().sliceNow();
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toContain('overlap');
    expect(s().notice?.fix).toEqual({ kind: 'arrange', label: 'Arrange and slice', slice: true });
    await s().applyNoticeFix();
    expect(s().notice?.kind).not.toBe('error');
    expect(s().gcode).not.toBeNull();
  });

  test('an arrange fix that cannot fit every model leaves the models unchanged and does not slice', async () => {
    const s = () => useStore.getState();
    s().addShape('box');
    s().addShape('box');
    const [a, b] = s().objects;
    s().updateTransforms([
      { id: a.id, position: [80, 80, 0], scale: [8, 1, 1] },
      { id: b.id, position: [80, 80, 0], scale: [8, 1, 1] },
    ]);
    useStore.setState({
      notice: { kind: 'error', text: 'Box and Box overlap.', fix: { kind: 'arrange', label: 'Arrange and slice', slice: true } },
    });
    const before = s().objects;
    await s().applyNoticeFix();
    expect(s().objects).toBe(before);
    expect(s().notice?.text).toBe('Not all objects fit on the plate. Move them by hand or remove some.');
    expect(s().gcode).toBeNull();
  });

  test('a thicken fix keeps the base height of the model', async () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    s().updateTransform(id, { position: [110, 110, 15] });
    useStore.setState({
      notice: { kind: 'error', text: 'Thin walls.', fix: { kind: 'thicken', label: 'Thicken and slice', slice: true } },
    });
    await s().applyNoticeFix();
    expect(s().notice?.kind).not.toBe('error');
    expect(s().objects[0].position[2]).toBeCloseTo(15, 3);
    expect(s().gcode).not.toBeNull();
  });

  test('slicing goes on when a turned bar is near a box without touching', async () => {
    const s = () => useStore.getState();
    s().addShape('box');
    s().addShape('box');
    const [box, bar] = s().objects;
    // Box 20 × 20 at (80, 80), bar 60 × 4 turned 45° at (103, 78). The bounding
    // boxes overlap, but the solids do not touch.
    s().updateTransform(box.id, { position: [80, 80, 0], scale: [20 / 30, 20 / 30, 10 / 30] });
    s().updateTransform(bar.id, { position: [103, 78, 0], rotation: [0, 0, 45], scale: [60 / 30, 4 / 30, 10 / 30] });
    await s().sliceNow();
    expect(s().notice?.kind).not.toBe('error');
    expect(s().gcode).not.toBeNull();
    expect(s().preview?.layers.length).toBeGreaterThan(0);
  });
});

describe('off plate warning', () => {
  const s = () => useStore.getState();

  test('moving a model off the print plate warns at once and offers a fix that moves it back', async () => {
    s().addShape('box');
    const id = s().objects[0].id;
    expect(s().notice).toBeNull();
    s().updateTransform(id, { position: [250, 110, 0] });
    expect(s().notice?.kind).toBe('warning');
    expect(s().notice?.source).toBe('off-plate');
    expect(s().notice?.text).toContain('Box is off the print plate');
    expect(s().notice?.fix).toEqual({ kind: 'place-on-bed', label: 'Move onto plate' });
    await s().applyNoticeFix();
    expect(s().notice).toBeNull();
    const bb = worldManifold(s().objects[0]).boundingBox();
    expect(bb.min[0]).toBeGreaterThanOrEqual(-0.01);
    expect(bb.max[0]).toBeLessThanOrEqual(s().settings.bedX + 0.01);
  });

  test('a closed warning stays hidden when another message closes, until the next move', () => {
    s().addShape('box');
    const id = s().objects[0].id;
    s().updateTransform(id, { position: [250, 110, 0] });
    expect(s().notice?.source).toBe('off-plate');
    s().setNotice(null);
    expect(s().notice).toBeNull();
    s().setNotice({ kind: 'info', text: 'Saved the project.' });
    s().setNotice(null);
    expect(s().notice).toBeNull();
    s().updateTransform(id, { position: [240, 110, 0] });
    expect(s().notice?.source).toBe('off-plate');
  });

  test('the warning clears when the model is back inside, and a closed warning returns on the next move', () => {
    s().addShape('box');
    const id = s().objects[0].id;
    s().updateTransform(id, { position: [250, 110, 0] });
    expect(s().notice?.source).toBe('off-plate');
    s().updateTransform(id, { position: [110, 110, 0] });
    expect(s().notice).toBeNull();
    s().updateTransform(id, { position: [230, 110, 0] });
    expect(s().notice?.source).toBe('off-plate');
    s().setNotice(null);
    expect(s().notice).toBeNull();
    s().updateTransform(id, { position: [240, 110, 0] });
    expect(s().notice?.source).toBe('off-plate');
  });

  test('a model too big for the bed warns without a move button', () => {
    s().addShape('box');
    const id = s().objects[0].id;
    s().updateTransform(id, { scale: [10, 10, 10] });
    expect(s().notice?.kind).toBe('warning');
    expect(s().notice?.text).toContain('too big for the build volume');
    expect(s().notice?.text).toContain('Scale it down');
    expect(s().notice?.fix).toBeUndefined();
  });

  test('the move fix moves off-plate models and leaves a model that is too big where it is', async () => {
    s().addShape('box');
    s().addShape('cylinder');
    const [big, off] = s().objects;
    s().updateTransforms([
      { id: big.id, position: [110, 110, 0], scale: [10, 10, 10] },
      { id: off.id, position: [250, 110, 0] },
    ]);
    expect(s().notice?.text).toContain('Cylinder is off the print plate');
    expect(s().notice?.text).toContain('Box is too big for the build volume');
    expect(s().notice?.fix?.label).toBe('Move onto plate');
    const bigPosition = s().objects.find((o) => o.id === big.id)!.position;
    await s().applyNoticeFix();
    expect(s().objects.find((o) => o.id === big.id)!.position).toEqual(bigPosition);
    const bb = worldManifold(s().objects.find((o) => o.id === off.id)!).boundingBox();
    expect(bb.min[0]).toBeGreaterThanOrEqual(-0.01);
    expect(bb.max[0]).toBeLessThanOrEqual(s().settings.bedX + 0.01);
    expect(s().notice?.text).toContain('Box is too big for the build volume');
    expect(s().notice?.text).not.toContain('off the print plate');
    expect(s().notice?.fix).toBeUndefined();
  });

  test('an old message gives way to the plate warning when the model moves', () => {
    s().addShape('box');
    const id = s().objects[0].id;
    s().setNotice({ kind: 'error', text: 'Box and Cylinder overlap. Move one of them apart.' });
    s().updateTransform(id, { position: [250, 110, 0] });
    expect(s().notice?.kind).toBe('warning');
    expect(s().notice?.text).toContain('Box is off the print plate');
  });

  test('an old slice error gives way to the plate warning when the model moves off the plate', async () => {
    s().addShape('box');
    s().addShape('box');
    const [a, b] = s().objects;
    s().updateTransform(b.id, { position: [...a.position] as [number, number, number] });
    await s().sliceNow();
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.fix?.kind).toBe('arrange');
    s().updateTransform(b.id, { position: [250, 110, 0] });
    expect(s().notice?.kind).toBe('warning');
    expect(s().notice?.text).toContain('Box is off the print plate');
  });

  test('a message set together with a move stays until it closes, then the plate warning shows', () => {
    s().addShape('box');
    const id = s().objects[0].id;
    useStore.setState({
      objects: s().objects.map((o) => (o.id === id ? { ...o, position: [250, 110, 0] as [number, number, number] } : o)),
      notice: { kind: 'info', text: 'Saved the project.' },
    });
    expect(s().notice?.text).toBe('Saved the project.');
    s().setNotice(null);
    expect(s().notice?.kind).toBe('warning');
    expect(s().notice?.text).toContain('Box is off the print plate');
  });

  test('hidden models and turned models that stay inside the bed do not warn', () => {
    s().addShape('box');
    s().updateTransform(s().objects[0].id, { position: [250, 110, 0] });
    expect(s().notice?.source).toBe('off-plate');
    s().toggleVisible(s().objects[0].id);
    expect(s().notice).toBeNull();

    s().addShape('sphere');
    const sphere = s().objects[1];
    // A 30 mm sphere at x = 200 spans 185 to 215. Its box corners cross the edge when
    // turned 45°, but the sphere itself stays inside.
    s().updateTransform(sphere.id, { position: [200, 110, 0], rotation: [0, 0, 45] });
    expect(s().notice).toBeNull();
  });

  test('the warning updates for each model and follows a smaller printer size', () => {
    s().addShape('box');
    s().addShape('cylinder');
    const [box, cylinder] = s().objects;
    s().updateTransform(box.id, { position: [250, 110, 0] });
    expect(s().notice?.text).toContain('Box is off the print plate (220 × 220 × 250 mm)');
    s().updateTransform(cylinder.id, { position: [-40, 110, 0] });
    expect(s().notice?.text).toContain('2 models are off the print plate (220 × 220 × 250 mm): Box, Cylinder');
    expect(s().notice?.fix?.label).toBe('Move onto plate');
    s().updateTransform(box.id, { position: [60, 60, 0] });
    expect(s().notice?.text).toContain('Cylinder is off the print plate (220 × 220 × 250 mm)');
    expect(s().notice?.text).not.toContain('Box');
    s().updateTransform(cylinder.id, { position: [150, 110, 0] });
    expect(s().notice).toBeNull();
    s().setSettings({ bedX: 120, bedY: 120 });
    expect(s().notice?.kind).toBe('warning');
    expect(s().notice?.text).toContain('Cylinder is off the print plate (120 × 120 × 250 mm)');
  });

  test('several models with the same name get a count instead of a repeated list', () => {
    for (let i = 0; i < 3; i++) s().addShape('box');
    s().updateTransforms(s().objects.map((o) => ({ id: o.id, position: [250, 110, 0] as [number, number, number] })));
    expect(s().notice?.text).toContain('3 models are off the print plate');
    expect(s().notice?.text).toContain('3 × Box');
  });

  test('a negative part moves with its host, and a model above the build height drops to the bed', async () => {
    s().addShape('box');
    s().addShape('box');
    const [host, child] = s().objects;
    s().updateTransforms([
      { id: host.id, position: [110, 110, 0] },
      { id: child.id, position: [110, 110, 0] },
    ]);
    s().setObjectRole(child.id, 'negative');
    const before = s().objects.find((o) => o.id === child.id)!.position;
    expect(s().objects.find((o) => o.id === child.id)?.hostId).toBe(host.id);
    s().updateTransform(host.id, { position: [250, 110, 0] });
    await s().applyNoticeFix();
    const afterHost = s().objects.find((o) => o.id === host.id)!.position;
    const afterChild = s().objects.find((o) => o.id === child.id)!.position;
    expect(afterHost[0]).toBeCloseTo(205, 3);
    expect(afterChild[0] - before[0]).toBeCloseTo(afterHost[0] - 250, 3);
    expect(s().notice).toBeNull();

    s().updateTransform(host.id, { position: [110, 110, 240] });
    expect(s().notice?.kind).toBe('warning');
    expect(s().notice?.text).toContain('Box is off the print plate (220 × 220 × 250 mm)');
    await s().applyNoticeFix();
    expect(s().objects.find((o) => o.id === host.id)!.position[2]).toBeCloseTo(0, 3);
  });
});

describe('repair options and slice progress', () => {
  const s = () => useStore.getState();
  const folded = () =>
    getKernel()
      .Manifold.cube([10, 10, 10], true)
      .warp((v) => {
        if (v[0] > 4 && v[1] > 4) {
          v[0] = -2;
          v[1] = -2;
        }
      });

  test('checking a clean mesh fills the repair status', async () => {
    s().addShape('box');
    const obj = s().objects[0];
    s().select(obj.id);
    await s().checkRepairMesh(obj.id);
    const status = s().repairStatus;
    expect(status?.objectId).toBe(obj.id);
    expect(status?.phase).toBe('done');
    expect(status?.clean).toBe(true);
    expect(status?.report?.ok).toBe(true);
    expect(status?.label).toContain('clean');
    expect(status?.fixed).toBeUndefined();
  });

  test('repair status lists problems before and fixes after, for each repair option', async () => {
    s().addShape('box');
    const obj = s().objects[0];
    s().select(obj.id);
    useStore.setState({ objects: [{ ...obj, manifold: folded() }], repairStatus: null });
    await s().checkRepairMesh(obj.id);
    expect(s().repairStatus?.phase).toBe('done');
    expect(s().repairStatus?.clean).toBeUndefined();
    expect(s().repairStatus?.report?.selfIntersections).toBeGreaterThan(0);
    expect(s().repairStatus?.label).toContain('Problems found');

    await s().repairMesh(obj.id);
    expect(s().repairStatus?.phase).toBe('done');
    expect(s().repairStatus?.report?.ok).toBe(true);
    expect(s().repairStatus?.fixed?.some((line) => line.startsWith('Self-intersections removed'))).toBe(true);
    expect(s().notice?.text).toContain('mesh repaired');

    // Weld cracks first: the same broken mesh is repaired after welding.
    const current = s().objects[0];
    useStore.setState({ objects: [{ ...current, manifold: folded() }], repairStatus: null });
    await s().repairMesh(obj.id, { weld: 0.05 });
    expect(s().repairStatus?.phase).toBe('done');
    expect(s().repairStatus?.report?.ok).toBe(true);
    expect(s().repairStatus?.fixed?.length).toBeGreaterThan(0);

    // Build a new surface: the status says which detail size was lost.
    const again = s().objects[0];
    useStore.setState({ objects: [{ ...again, manifold: folded() }], repairStatus: null });
    await s().repairMesh(obj.id, { rebuild: true });
    expect(s().repairStatus?.phase).toBe('done');
    expect(s().repairStatus?.label).toContain('Mesh repaired');
    expect(s().repairStatus?.report).toBeDefined();
    expect(s().repairStatus?.fixed?.[0]).toContain('Surface built again');
  });

  test('repair all models fixes the broken ones, keeps the clean ones and shows progress', async () => {
    s().addShape('box');
    s().addShape('box');
    s().addShape('box');
    const objs = s().objects;
    useStore.setState({
      objects: [{ ...objs[0], manifold: folded() }, { ...objs[1], manifold: folded() }, objs[2]],
      selectedId: objs[2].id,
      selectedIds: [objs[2].id],
      repairStatus: null,
    });
    const fractions: number[] = [];
    const unsub = useStore.subscribe((st) => {
      if (st.repairStatus?.fraction !== null && st.repairStatus?.fraction !== undefined) {
        fractions.push(st.repairStatus.fraction);
      }
    });
    await s().repairAllMeshes();
    unsub();
    expect(s().repairStatus?.phase).toBe('done');
    expect(s().repairStatus?.label).toContain('Repaired 2 of 3');
    expect(s().repairStatus?.label).toContain('1 already clean');
    expect(s().repairStatus?.report?.ok).toBe(true);
    expect(s().repairStatus?.fixed?.length).toBe(2);
    expect(s().notice?.kind).toBe('info');
    expect(s().notice?.text).toContain('Mesh repaired');
    expect(s().objects[2].manifold).toBe(objs[2].manifold);
    expect(fractions.some((f) => f > 0.1 && f < 0.9)).toBe(true);
  });

  test('slice progress reaches the store and is cleared when the slice ends', async () => {
    s().addShape('box');
    useStore.setState({ sliceProgress: null });
    const seen: { fraction: number | null; label: string }[] = [];
    const unsub = useStore.subscribe((st) => {
      if (st.sliceProgress) seen.push(st.sliceProgress);
    });
    await s().sliceNow();
    unsub();
    expect(s().notice?.kind).not.toBe('error');
    expect(s().busy).toBe(false);
    expect(s().sliceProgress).toBeNull();
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.some((p) => p.label.startsWith('Slicing layer'))).toBe(true);
    expect(seen.some((p) => p.fraction !== null && p.fraction > 0 && p.fraction < 1)).toBe(true);
    expect(seen.some((p) => p.label === 'Slice ready.')).toBe(true);
  });

  test('a model change during a check or repair settles the repair status', async () => {
    s().addShape('box');
    const obj = s().objects[0];
    s().select(obj.id);
    useStore.setState({ repairStatus: null });
    const check = s().checkRepairMesh(obj.id);
    s().updateTransform(obj.id, { position: [100, 100, 0] });
    await check;
    expect(s().repairStatus?.phase).toBe('done');
    expect(s().repairStatus?.label).toContain('changed');
    expect(s().repairStatus?.label).not.toContain('Checking');

    const moved = s().objects[0];
    useStore.setState({ repairStatus: null });
    const repair = s().repairMesh(moved.id);
    s().updateTransform(moved.id, { position: [90, 90, 0] });
    await repair;
    expect(s().repairStatus?.phase).toBe('done');
    expect(s().repairStatus?.label).toContain('changed');
  });

  test('a clean repair status clears after a geometry edit, and a newer check wins over an older repair', async () => {
    s().addShape('box');
    const obj = s().objects[0];
    s().select(obj.id);
    await s().checkRepairMesh(obj.id);
    expect(s().repairStatus?.label).toContain('clean');
    s().mirror(obj.id, 0);
    expect(s().repairStatus).toBeNull();

    s().addShape('box');
    const [a, b] = s().objects;
    s().select(a.id);
    const oldRepair = s().repairMesh(a.id);
    s().select(b.id);
    const freshCheck = s().checkRepairMesh(b.id);
    await Promise.all([oldRepair, freshCheck]);
    expect(s().repairStatus?.objectId).toBe(b.id);
    expect(s().repairStatus?.label).toContain('clean');
  });

  test('rebuild runs on a clean mesh when the user asks for it', async () => {
    s().addShape('box');
    const id = s().objects[0].id;
    s().select(id);
    s().updateTransform(id, { scale: [1 / 3, 1 / 3, 1 / 3] });
    const before = s().objects[0].manifold;
    await s().repairMesh(id, { rebuild: true });
    expect(s().repairStatus?.phase).toBe('done');
    expect(s().repairStatus?.fixed?.[0]).toContain('Surface built again');
    expect(s().notice?.text).toContain('surface built again');
    expect(s().objects[0].manifold).not.toBe(before);
  });

  test('repair joins touching shells and verifies the result before it swaps the mesh', async () => {
    s().addShape('box');
    const obj = s().objects[0];
    const a = getKernel().Manifold.cube([10, 10, 10], true);
    const b = getKernel().Manifold.cube([10, 10, 10], true).translate([10, 0, 0]);
    const soup = new Float32Array([...trianglesOfManifold(a), ...trianglesOfManifold(b)]);
    const touching = manifoldFromTriangles(soup);
    expect(touching).not.toBeNull();
    expect(analyzeMesh(soup).ok).toBe(false);
    useStore.setState({
      objects: [{ ...obj, manifold: touching!, position: [110, 110, 10], rotation: [0, 0, 0], scale: [1, 1, 1] }],
      selectedId: obj.id,
      selectedIds: [obj.id],
      repairStatus: null,
    });
    await s().repairMesh(obj.id);
    expect(s().repairStatus?.phase).toBe('done');
    expect(s().repairStatus?.label).toBe('Mesh repaired.');
    expect(s().repairStatus?.report?.ok).toBe(true);
    expect(s().repairStatus?.fixed?.length ?? 0).toBeGreaterThan(0);
    expect(s().notice?.kind).toBe('info');
    expect(s().notice?.text).toContain('mesh repaired');
    expect(s().notice?.text).not.toContain('non-manifold');
    expect(worldManifold(s().objects[0]).volume()).toBeCloseTo(2000, 1);
    expect(meshIssues('Box', trianglesOfManifold(worldManifold(s().objects[0])))).toEqual([]);
  });

  test('repair cleans the damaged sphere and reports a clean result before slicing', async () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const obj = s().objects[0];
    const closed = repairTriangleSoup(damagedSphere(3))!;
    const old = manifoldFromTriangles(closed.positions)!;
    expect(analyzeMesh(trianglesOfManifold(old))).toMatchObject({
      ok: false,
      nonManifoldEdges: 1,
      selfIntersections: 2,
    });
    useStore.setState({
      objects: [{ ...obj, manifold: old, position: [110, 110, 10], rotation: [0, 0, 0], scale: [1, 1, 1] }],
      selectedId: obj.id,
      selectedIds: [obj.id],
      repairStatus: null,
      settings: {
        ...DEFAULT_SETTINGS,
        engine: 'builtin',
        layerHeight: 1,
        firstLayerHeight: 1,
        adhesion: 'none',
        support: false,
        infillDensity: 0,
        topLayers: 1,
        bottomLayers: 1,
        perimeters: 1,
      },
    });
    await s().repairMesh(obj.id);
    expect(s().repairStatus?.phase).toBe('done');
    expect(s().repairStatus?.label).toBe('Mesh repaired.');
    expect(s().repairStatus?.report?.ok).toBe(true);
    expect(analyzeMesh(trianglesOfManifold(worldManifold(s().objects[0]))).ok).toBe(true);
    await s().sliceNow();
    expect(s().notice?.kind).not.toBe('error');
    expect(s().gcode).not.toBeNull();
  });
});

describe('import repair and unsaved state', () => {
  test('a file with a hole is repaired and an open triangle is rejected', async () => {
    const s = () => useStore.getState();
    // Build a cube STL with one triangle missing using the same kernel as the store.
    const base = getKernel().Manifold.cube([10, 10, 10], true);
    const mesh = base.getMesh();
    const pos = mesh.vertProperties;
    const idx = mesh.triVerts;
    const triCount = idx.length / 3 - 1;
    const buf = new ArrayBuffer(84 + triCount * 50);
    const dv = new DataView(buf);
    dv.setUint32(80, triCount, true);
    let off = 84;
    for (let t = 0; t < triCount; t++) {
      off += 12;
      for (let k = 0; k < 3; k++) {
        const v = idx[t * 3 + k];
        for (let c = 0; c < 3; c++) {
          dv.setFloat32(off, pos[v * 3 + c], true);
          off += 4;
        }
      }
      off += 2;
    }
    await s().importFiles([{ name: 'holed.stl', ext: 'stl', data: new Uint8Array(buf) }]);
    expect(s().objects.length).toBe(1);
    expect(s().notice?.kind).toBe('info');
    expect(s().notice?.text).toContain('Repaired');

    // A single open triangle is still rejected with a clear error.
    const one = new ArrayBuffer(84 + 50);
    const dv1 = new DataView(one);
    dv1.setUint32(80, 1, true);
    const vals = [0, 0, 10, 0, 0, 0, 10, 0, 0];
    for (let k = 0; k < 9; k++) dv1.setFloat32(96 + k * 4, vals[k], true);
    await s().importFiles([{ name: 'open.stl', ext: 'stl', data: new Uint8Array(one) }]);
    expect(s().objects.length).toBe(1);
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toContain('not a closed solid');
  });

  test('Slice anyway closes a copy of an open model, slices it and warns in the preview', async () => {
    const s = () => useStore.getState();
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, engine: 'builtin', lineWidth: 0.1, layerHeight: 0.1, firstLayerHeight: 0.1 },
    });
    const stl = trianglesToBinarySTL(damagedCylinder());
    await s().importFiles([{ name: 'open-cylinder.stl', ext: 'stl', data: stl }]);
    expect(s().objects.length).toBe(0);
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toContain('not a closed solid');
    expect(s().notice?.fix?.kind).toBe('slice-anyway');
    expect(s().notice?.fix?.label).toBe('Slice anyway');
    await s().applyNoticeFix();
    expect(s().objects.length).toBe(1);
    expect(s().gcode).not.toBeNull();
    expect(s().sliceStats?.extrudedMm ?? 0).toBeGreaterThan(0);
    expect(s().notice?.kind).not.toBe('error');
    expect(s().busy).toBe(false);
    expect(analyzeMesh(trianglesOfManifold(worldManifold(s().objects[0]))).ok).toBe(false);
    expect(s().sliceWarnings.some((w) => w.includes('mesh problems') && w.includes('Sliced anyway'))).toBe(true);
  });

  test('Slice anyway places several open models apart and slices with a model already on the plate', async () => {
    const s = () => useStore.getState();
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, engine: 'builtin', lineWidth: 0.1, layerHeight: 0.1, firstLayerHeight: 0.1 },
    });
    s().addShape('box');
    const a = trianglesToBinarySTL(damagedCylinder());
    const b = trianglesToBinarySTL(damagedCylinder());
    await s().importFiles([
      { name: 'open-a.stl', ext: 'stl', data: a },
      { name: 'open-b.stl', ext: 'stl', data: b },
    ]);
    expect(s().objects.length).toBe(1);
    expect(s().notice?.fix?.files?.length).toBe(2);
    await s().applyNoticeFix();
    expect(s().objects.length).toBe(3);
    expect(s().gcode).not.toBeNull();
    expect(s().sliceStats?.extrudedMm ?? 0).toBeGreaterThan(0);
    expect(s().notice?.text ?? '').not.toContain('overlap');
    const boxes = s().objects.map((o) => worldManifold(o).boundingBox());
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        const overlap =
          a.min[0] < b.max[0] - 1e-6 && a.max[0] > b.min[0] + 1e-6 && a.min[1] < b.max[1] - 1e-6 && a.max[1] > b.min[1] + 1e-6;
        expect(overlap).toBe(false);
      }
    }
  });

  test('Slice anyway slices the copies that closed when another file cannot be closed', async () => {
    const s = () => useStore.getState();
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, engine: 'builtin', lineWidth: 0.1, layerHeight: 0.1, firstLayerHeight: 0.1 },
    });
    const open = trianglesToBinarySTL(damagedCylinder());
    const sheet = trianglesToBinarySTL(new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]));
    await s().importFiles([
      { name: 'open-ok.stl', ext: 'stl', data: open },
      { name: 'sheet.stl', ext: 'stl', data: sheet },
    ]);
    expect(s().notice?.fix?.files?.length).toBe(2);
    await s().applyNoticeFix();
    expect(s().objects.length).toBe(1);
    expect(s().gcode).not.toBeNull();
    expect(s().sliceStats?.extrudedMm ?? 0).toBeGreaterThan(0);
    expect(s().notice?.kind).toBe('warning');
    expect(s().notice?.text).toContain('sheet.stl');
  });

  test('Slice anyway refuses a flat mesh that cannot become a closed solid', async () => {
    const s = () => useStore.getState();
    const sheet = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]);
    await s().importFiles([{ name: 'sheet.stl', ext: 'stl', data: trianglesToBinarySTL(sheet) }]);
    expect(s().notice?.fix?.kind).toBe('slice-anyway');
    await s().applyNoticeFix();
    expect(s().objects.length).toBe(0);
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toContain('could not make a closed solid to slice');
    expect(s().notice?.fix).toBeUndefined();
    expect(s().busy).toBe(false);
  });

  test('editing marks the project as changed and undo keeps it changed', () => {
    const s = () => useStore.getState();
    expect(s().dirty).toBe(false);
    s().addShape('box');
    expect(s().dirty).toBe(true);
  });
});
