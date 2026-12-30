import { afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { setKernel } from '../src/core/kernel';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { useStore } from '../src/renderer/store';
import { allPlates, plateSliceOf } from '../src/renderer/store-slice';

const s = () => useStore.getState();
const realWindow = (globalThis as any).window;
let saved: { name: string; data: Uint8Array }[] = [];

beforeAll(async () => {
  const wasm = await Module({ locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm') });
  wasm.setup();
  setKernel(wasm);
});

beforeEach(() => {
  saved = [];
  (globalThis as any).window = {
    api: {
      saveFiles: async (_: string, files: typeof saved) => {
        saved = files;
        return { folder: '/tmp/out', count: files.length };
      },
    },
  };
  useStore.setState({
    objects: [],
    otherPlates: [],
    activePlateId: 'p1',
    activePlateName: 'Plate 1',
    projectName: 'vase',
    plateSlices: {},
    selectedId: null,
    selectedIds: [],
    tool: null,
    busy: false,
    notice: null,
    gcode: null,
    preview: null,
    mode: 'model',
    settings: { ...DEFAULT_SETTINGS, engine: 'builtin' },
  });
});

afterEach(() => {
  (globalThis as any).window = realWindow;
  useStore.setState({ objects: [], otherPlates: [], plateSlices: {}, gcode: null, preview: null, projectName: '' });
});

function threePlates(): void {
  s().addShape('box');
  s().addPlate();
  s().addShape('cylinder');
  s().addPlate();
  s().addShape('box');
}

test('one call slices three plates, and a second call slices only what changed', async () => {
  threePlates();
  expect(await s().sliceAllPlates()).toBe(true);
  expect(allPlates(s()).map((p) => p.name)).toEqual(['Plate 1', 'Plate 2', 'Plate 3']);
  expect(s().notice?.text).toMatch(/^Sliced 3 of 3 plates/);
  expect(s().mode).toBe('preview');
  const first = { ...s().plateSlices };
  s().addShape('sphere');
  const open = allPlates(s()).find((p) => p.id === s().activePlateId)!;
  expect(plateSliceOf(s().plateSlices, open)).toBeNull();
  await s().sliceAllPlates();
  expect(s().plateSlices.p1).toBe(first.p1);
});

test('a plate that was sliced keeps its layers when the user comes back to it', async () => {
  threePlates();
  await s().sliceAllPlates();
  s().switchPlate('p1');
  expect(s().mode).toBe('model');
  expect(s().preview).toBe(s().plateSlices.p1.preview);
  expect(s().gcode).toBe(s().plateSlices.p1.gcode);
});

test('a plate that fails is named, and the others are still sliced', async () => {
  threePlates();
  s().addPlate();
  s().addShape('box');
  useStore.setState((st) => ({ objects: st.objects.map((o) => ({ ...o, position: [5000, 0, 0] as [number, number, number] })) }));
  expect(await s().sliceAllPlates()).toBe(false);
  expect(s().notice?.kind).toBe('error');
  expect(s().notice?.text).toMatch(/Sliced 3 of 4 plates.*Plate 4 was not sliced: .*outside the bed/);
  await s().exportAllPlates();
  expect(saved).toEqual([]);
});

test('export writes one file for each plate, also when two plates have the same name', async () => {
  threePlates();
  s().renamePlate('Plate 1');
  await s().exportAllPlates();
  expect(saved.map((f) => f.name)).toEqual(['vase-Plate 1.gcode', 'vase-Plate 1-2.gcode', 'vase-Plate 2.gcode']);
  expect(new TextDecoder().decode(saved[0].data)).toContain('G1');
});
