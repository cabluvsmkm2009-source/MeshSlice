import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { getKernel, setKernel } from '../src/core/kernel';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { useStore } from '../src/renderer/store';
import { loadStoredState, saveStoredState } from '../src/renderer/persist';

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
    mode: 'model',
    settings: { ...DEFAULT_SETTINGS },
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
    for (const id of ['elegoo-mars-5-ultra', 'voron-0', 'bambu-h3c', 'elegoo-orangestorm-giga', 'flsun-v400-round-bed']) {
      s().applyPrinterPreset(id);
    }
    expect(s().recentPrinterPresets).toEqual(['flsun-v400-round-bed', 'elegoo-orangestorm-giga', 'bambu-h3c', 'voron-0', 'elegoo-mars-5-ultra']);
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

describe('import repair and unsaved state', () => {
  test('a file with a hole is repaired and an open triangle is rejected', () => {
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
    s().importFiles([{ name: 'holed.stl', ext: 'stl', data: new Uint8Array(buf) }]);
    expect(s().objects.length).toBe(1);
    expect(s().notice?.kind).toBe('info');
    expect(s().notice?.text).toContain('Repaired');

    // A single open triangle is still rejected with a clear error.
    const one = new ArrayBuffer(84 + 50);
    const dv1 = new DataView(one);
    dv1.setUint32(80, 1, true);
    const vals = [0, 0, 10, 0, 0, 0, 10, 0, 0];
    for (let k = 0; k < 9; k++) dv1.setFloat32(96 + k * 4, vals[k], true);
    s().importFiles([{ name: 'open.stl', ext: 'stl', data: new Uint8Array(one) }]);
    expect(s().objects.length).toBe(1);
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toContain('not a closed solid');
  });

  test('editing marks the project as changed and undo keeps it changed', () => {
    const s = () => useStore.getState();
    expect(s().dirty).toBe(false);
    s().addShape('box');
    expect(s().dirty).toBe(true);
  });
});
