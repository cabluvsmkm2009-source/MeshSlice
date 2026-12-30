import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { getKernel, setKernel } from '../src/core/kernel';
import { compareSlices } from '../src/core/compare';
import { DEFAULT_SETTINGS } from '../src/core/types';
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
    selectedIds: [],
    tool: null,
    past: [],
    future: [],
    dirty: false,
    busy: false,
    busyText: '',
    notice: null,
    settings: { ...DEFAULT_SETTINGS },
    sliceCompare: null,
    sliceStats: null,
    gcode: null,
    preview: null,
  });
});

const box = () => getKernel().Manifold.cube([30, 30, 30], true).translate([80, 80, 15]);

describe('Slice Compare core', () => {
  test('compares coarse and fine layers on the same plate', () => {
    const objects = [{ id: 'a', name: 'Box', manifold: box() }];
    const settings = { ...DEFAULT_SETTINGS };
    const res = compareSlices(objects, [], settings, { layerHeight: 0.3 }, 'Draft');
    expect(res.left.ok).toBe(true);
    expect(res.right.ok).toBe(true);
    expect(res.left.stats!.layers).toBeGreaterThan(res.right.stats!.layers);
    expect(res.right.stats!.timeSec).toBeLessThan(res.left.stats!.timeSec);
    expect(res.left.segments).toBeGreaterThan(0);
    expect(res.left.gcodeBytes).toBeGreaterThan(0);
    expect(res.left.grams).toBeGreaterThan(0);
    expect(res.left.settings.layerHeight).toBe(0.2);
    expect(res.right.settings.layerHeight).toBe(0.3);
    expect(res.right.label).toBe('Draft');
    expect(res.left.warnings).toEqual([]);
    expect(res.right.warnings).toEqual([]);
  });

  test('lower infill changes the filament estimate and the support setting carries into the slice', () => {
    const objects = [{ id: 'a', name: 'Box', manifold: box() }];
    const settings = { ...DEFAULT_SETTINGS, infillDensity: 20 };
    const res = compareSlices(objects, [], settings, { infillDensity: 10, support: true }, 'Lighter');
    expect(res.left.ok).toBe(true);
    expect(res.right.ok).toBe(true);
    expect(res.right.grams!).toBeLessThan(res.left.grams!);
    expect(res.left.settings.support).toBe(false);
    expect(res.right.settings.support).toBe(true);
  });

  test('an empty plate gives a clear error row, not a crash', () => {
    const res = compareSlices([], [], DEFAULT_SETTINGS, { layerHeight: 0.3 });
    expect(res.left.ok).toBe(false);
    expect(res.right.ok).toBe(false);
    expect(res.left.error).toContain('plate is empty');
    expect(res.left.stats).toBeNull();
  });
});

describe('Slice Compare store action', () => {
  test('slices the plate two ways and clears the answer when the settings change', async () => {
    useStore.getState().addShape('box');
    useStore.getState().setSettings({ engine: 'builtin' });
    await useStore.getState().runSliceCompare({ layerHeight: 0.3, infillDensity: 15 }, 'Draft');
    const st = useStore.getState();
    expect(st.busy).toBe(false);
    expect(st.sliceCompare).not.toBeNull();
    expect(st.sliceCompare!.left.ok).toBe(true);
    expect(st.sliceCompare!.right.ok).toBe(true);
    expect(st.sliceCompare!.right.label).toBe('Draft');
    expect(st.sliceCompare!.right.stats!.layers).toBeLessThan(st.sliceCompare!.left.stats!.layers);
    expect(st.sliceCompare!.right.settings.layerHeight).toBe(0.3);

    useStore.getState().setSettings({ layerHeight: 0.25 });
    expect(useStore.getState().sliceCompare).toBeNull();
  });

  test('an empty plate reports an error and leaves no compare result', async () => {
    await useStore.getState().runSliceCompare({ layerHeight: 0.3 });
    const st = useStore.getState();
    expect(st.busy).toBe(false);
    expect(st.sliceCompare).toBeNull();
    expect(st.notice?.kind).toBe('error');
    expect(st.notice?.text).toContain('plate is empty');
  });
});
