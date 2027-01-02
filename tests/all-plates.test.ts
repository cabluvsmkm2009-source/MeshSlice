import { afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { getKernel, setKernel } from '../src/core/kernel';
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
      runSlicer: async () => ({ ok: true, gcode: 'G92 E0\n;LAYER_CHANGE\n;Z:0.2\nG1 X0 Y0 Z0.2\nG1 X10 Y0 E1\n' }),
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
    busyText: '',
    canCancelSlice: false,
    sliceProgress: null,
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

function foldedBox() {
  return getKernel()
    .Manifold.cube([10, 10, 10], true)
    .warp((v) => {
      if (v[0] > 4 && v[1] > 4) {
        v[0] = -2;
        v[1] = -2;
      }
    });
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

test('Slice all plates offers a fix for a failed plate that is not open, and slices again', async () => {
  s().addShape('box');
  s().addPlate();
  s().addShape('cylinder');
  const first = s().otherPlates.find((p) => p.name === 'Plate 1')!;
  useStore.setState((st) => ({
    otherPlates: st.otherPlates.map((p) =>
      p.id === first.id ? { ...p, objects: p.objects.map((o) => ({ ...o, position: [250, 110, 0] as [number, number, number] })) } : p,
    ),
  }));
  expect(await s().sliceAllPlates()).toBe(false);
  expect(s().notice?.fix).toEqual({
    kind: 'place-on-bed',
    label: 'Move onto bed and slice',
    sliceAll: true,
    plateId: first.id,
  });
  await s().applyNoticeFix();
  expect(s().notice?.kind).not.toBe('error');
  expect(s().notice?.text).toMatch(/^Sliced 2 of 2 plates/);
  expect(s().plateSlices[first.id]).toBeDefined();
  expect(s().plateSlices[s().activePlateId]).toBeDefined();
});

test('a folded plate the geometry engine accepts slices with the other plates through an external engine', async () => {
  threePlates();
  const foldedPlateId = s().activePlateId;
  const obj = s().objects[0];
  useStore.setState((st) => ({
    objects: [{ ...obj, manifold: foldedBox(), position: [110, 110, 10], rotation: [0, 0, 0], scale: [1, 1, 1] }],
    settings: { ...st.settings, engine: 'orca', externalPath: '/opt/orca' },
  }));
  s().switchPlate('p1');
  expect(await s().sliceAllPlates()).toBe(true);
  expect(s().notice?.kind).not.toBe('error');
  expect(s().notice?.text).toMatch(/^Sliced 3 of 3 plates/);
  expect(s().plateSlices.p1).toBeDefined();
  expect(s().plateSlices[foldedPlateId]).toBeDefined();
});

test('a folded plate on the open plate in Slice all plates also slices', async () => {
  s().addPlate();
  s().addShape('box');
  const obj = s().objects[0];
  useStore.setState((st) => ({
    objects: [{ ...obj, manifold: foldedBox(), position: [110, 110, 10], rotation: [0, 0, 0], scale: [1, 1, 1] }],
    settings: { ...st.settings, engine: 'orca', externalPath: '/opt/orca' },
  }));
  const openId = s().activePlateId;
  expect(await s().sliceAllPlates()).toBe(true);
  expect(s().notice?.kind).not.toBe('error');
  expect(s().plateSlices[openId]).toBeDefined();
});

test('export writes one file for each plate, also when two plates have the same name', async () => {
  threePlates();
  s().renamePlate('Plate 1');
  await s().exportAllPlates();
  expect(saved.map((f) => f.name)).toEqual(['vase-Plate 1.gcode', 'vase-Plate 1-2.gcode', 'vase-Plate 2.gcode']);
  expect(new TextDecoder().decode(saved[0].data)).toContain('G1');
});

test('slice all plates reports progress with the plate name and clears it', async () => {
  threePlates();
  const seen: { fraction: number | null; label: string }[] = [];
  const busyTexts = new Set<string>();
  const unsub = useStore.subscribe((st) => {
    if (st.sliceProgress) seen.push(st.sliceProgress);
    if (st.busy) busyTexts.add(st.busyText);
  });
  expect(await s().sliceAllPlates()).toBe(true);
  unsub();
  expect(s().sliceProgress).toBeNull();
  expect(seen.some((p) => p.label.includes('Plate 2') && p.label.includes('(2 of 3)'))).toBe(true);
  expect(seen.some((p) => p.fraction !== null && p.fraction > 0.3 && p.fraction < 0.7)).toBe(true);
  // The plate name and count stay in the progress label, not repeated in the title.
  expect([...busyTexts]).toEqual(['Slicing all plates…']);
});
