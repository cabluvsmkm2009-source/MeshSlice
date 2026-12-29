import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { getKernel, setKernel } from '../src/core/kernel';
import {
  applyBrushDab,
  SCULPT_MAX_CELLS,
  sculptGridFromManifold,
  sculptGridInsideCount,
  sculptManifoldFromGrid,
  sampleSculptGrid,
} from '../src/core/sculpt';
import { useStore, worldManifold } from '../src/renderer/store';
import { activeSculptGrid } from '../src/renderer/store-tools';
import { DEFAULT_SETTINGS } from '../src/core/types';

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

beforeEach(() => {
  useStore.getState().cancelTool();
  useStore.setState({
    objects: [],
    selectedId: null,
    selectedIds: [],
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
    dirty: false,
    printerPreset: 'generic-220',
    materialPreset: 'pla',
    userPrinterPresets: [],
    userMaterialPresets: [],
    recentProjects: [],
    otherPlates: [],
    activePlateId: 'plate_test',
    activePlateName: 'Plate 1',
    measurePoints: [],
    sketchPoints: [],
    sculptBrush: 'inflate',
    sculptRadius: 8,
    sculptStrength: 0.5,
    sculptVoxel: 2,
  });
});

const cube = (size = 30) => getKernel().Manifold.cube([size, size, size], true);

describe('voxel remesh', () => {
  test('samples a cube into a voxel grid and builds a closed solid back', () => {
    const grid = sculptGridFromManifold(cube(), 3);
    expect(grid.dims).toEqual([15, 15, 15]);
    expect(sculptGridInsideCount(grid)).toBe(9 * 9 * 9);
    const m = sculptManifoldFromGrid(grid);
    expect(m.status()).toBe('NoError');
    // The voxel cube keeps almost all of the 30 mm cube volume.
    expect(m.volume()).toBeGreaterThan(27000 * 0.96);
    expect(m.volume()).toBeLessThanOrEqual(27000 * 1.02);
    // The remesh is dense: many more triangles than the 12 of a box.
    expect(m.numTri()).toBeGreaterThan(500);
  });

  test('a smaller voxel gives a denser mesh', () => {
    const coarse = sculptManifoldFromGrid(sculptGridFromManifold(cube(), 3));
    const fine = sculptManifoldFromGrid(sculptGridFromManifold(cube(), 1.5));
    expect(fine.numTri()).toBeGreaterThan(coarse.numTri() * 2);
  });

  test('rejects a voxel size out of range', () => {
    expect(() => sculptGridFromManifold(cube(), 0)).toThrow('Enter a voxel size from 0.5 to 20 mm.');
    expect(() => sculptGridFromManifold(cube(), 50)).toThrow('Enter a voxel size from 0.5 to 20 mm.');
  });

  test('rejects a voxel size that needs too many cells', () => {
    const big = cube(120);
    let message = '';
    try {
      sculptGridFromManifold(big, 1);
    } catch (err) {
      message = err instanceof Error ? err.message : '';
    }
    expect(message).toContain('The voxel size is too small for this model');
    expect(message).toContain('1,500,000');
    // A larger voxel for the same model fits.
    const grid = sculptGridFromManifold(big, 4);
    expect(grid.values.length).toBeLessThanOrEqual(SCULPT_MAX_CELLS);
  });
});

describe('sculpt brushes', () => {
  const top = { center: [0, 0, 15] as [number, number, number], normal: [0, 0, 1] as [number, number, number] };

  test('inflate pushes the surface out and negative strength pushes it in', () => {
    const base = sculptGridFromManifold(cube(), 2);
    const baseVol = sculptManifoldFromGrid(base).volume();
    const up = sculptGridFromManifold(cube(), 2);
    expect(applyBrushDab(up, { brush: 'inflate', ...top, radius: 12, strength: 0.6 })).toBe(true);
    const upM = sculptManifoldFromGrid(up);
    expect(upM.volume()).toBeGreaterThan(baseVol + 40);
    expect(upM.boundingBox().max[2]).toBeGreaterThan(15.3);
    const down = sculptGridFromManifold(cube(), 2);
    applyBrushDab(down, { brush: 'inflate', ...top, radius: 12, strength: -0.6 });
    const downM = sculptManifoldFromGrid(down);
    expect(downM.volume()).toBeLessThan(baseVol - 40);
    // The surface under the brush point sits lower than the top face.
    expect(sampleSculptGrid(down, [0, 0, 15])).toBeLessThan(-0.2);
  });

  test('grab drags the surface along the drag vector and keeps the solid closed', () => {
    const grid = sculptGridFromManifold(cube(), 2);
    expect(
      applyBrushDab(grid, { brush: 'grab', ...top, radius: 10, strength: 0.7, delta: [8, 0, 4] }),
    ).toBe(true);
    const m = sculptManifoldFromGrid(grid);
    expect(m.status()).toBe('NoError');
    const bb = m.boundingBox();
    // The dragged patch moves up in +Z. The side faces at X = 15 are outside the brush.
    expect(bb.max[2]).toBeGreaterThan(15.5);
    expect(bb.max[0]).toBeCloseTo(15, 1);
  });

  test('grab with no drag vector does nothing', () => {
    const grid = sculptGridFromManifold(cube(), 2);
    const before = grid.values.slice();
    expect(applyBrushDab(grid, { brush: 'grab', ...top, radius: 10, strength: 0.7 })).toBe(false);
    expect(grid.values).toEqual(before);
  });

  test('flatten presses a bump down to the brush plane', () => {
    const grid = sculptGridFromManifold(cube(), 2);
    // Make a bump first.
    for (let i = 0; i < 3; i++) applyBrushDab(grid, { brush: 'inflate', ...top, radius: 10, strength: 0.8 });
    const bump = sculptManifoldFromGrid(grid);
    const bumpVol = bump.volume();
    const bumpTop = bump.boundingBox().max[2];
    expect(bumpTop).toBeGreaterThan(15.4);
    // Flatten with the plane through the original top face (z = 15).
    const flat = { center: [0, 0, 15] as [number, number, number], normal: [0, 0, 1] as [number, number, number] };
    applyBrushDab(grid, { brush: 'flatten', ...flat, radius: 14, strength: 0.9 });
    applyBrushDab(grid, { brush: 'flatten', ...flat, radius: 14, strength: 0.9 });
    const after = sculptManifoldFromGrid(grid);
    expect(after.status()).toBe('NoError');
    expect(after.boundingBox().max[2]).toBeLessThan(bumpTop);
    expect(after.volume()).toBeLessThan(bumpVol);
  });

  test('smooth softens a bump and lowers its peak', () => {
    const grid = sculptGridFromManifold(cube(), 2);
    for (let i = 0; i < 3; i++) applyBrushDab(grid, { brush: 'inflate', ...top, radius: 8, strength: 0.9 });
    const bump = sculptManifoldFromGrid(grid);
    const bumpTop = bump.boundingBox().max[2];
    for (let i = 0; i < 6; i++) applyBrushDab(grid, { brush: 'smooth', ...top, radius: 10, strength: 0.8 });
    const after = sculptManifoldFromGrid(grid);
    expect(after.status()).toBe('NoError');
    expect(after.boundingBox().max[2]).toBeLessThan(bumpTop);
  });

  test('pinch pulls surface material toward the brush centre', () => {
    const grid = sculptGridFromManifold(cube(), 2);
    for (let i = 0; i < 2; i++) applyBrushDab(grid, { brush: 'inflate', center: [0, 0, 15], normal: [0, 0, 1], radius: 6, strength: 0.8 });
    const before = sculptManifoldFromGrid(grid);
    // Pinch next to the bump so material has somewhere to move along the top face.
    const changed = applyBrushDab(grid, { brush: 'pinch', center: [4, 0, 15], normal: [0, 0, 1], radius: 12, strength: 0.9 });
    expect(changed).toBe(true);
    const after = sculptManifoldFromGrid(grid);
    expect(after.status()).toBe('NoError');
    expect(after.volume()).not.toBe(before.volume());
    expect(after.volume()).toBeGreaterThan(0);
  });
});

describe('store: sculpt mode', () => {
  const topPoint = () => {
    const obj = useStore.getState().objects[0];
    return [obj.position[0], obj.position[1], obj.position[2] + 30] as [number, number, number];
  };

  test('start sculpt voxel remeshes the selected model and Undo removes one stroke at a time', () => {
    const s = useStore.getState();
    s.addShape('box');
    const id = useStore.getState().selectedId!;
    const beforeVol = worldManifold(useStore.getState().objects[0]).volume();
    const pastBefore = useStore.getState().past.length;

    useStore.getState().startTool({ kind: 'sculpt' });
    let st = useStore.getState();
    expect(st.tool?.kind).toBe('sculpt');
    expect(st.past.length).toBe(pastBefore + 1);
    expect(st.notice?.text).toBe('Sculpt is on with a 2 mm voxel size.');
    expect(activeSculptGrid()).not.toBeNull();
    const remeshed = worldManifold(st.objects[0]);
    expect(remeshed.numTri()).toBeGreaterThan(500);

    // Inflate on the top face grows the model.
    st.setSculptBrush('inflate');
    st.setSculptRadius(12);
    st.setSculptStrength(0.6);
    st.sculptPointer({ phase: 'start', point: topPoint(), normal: [0, 0, 1], delta: null });
    st = useStore.getState();
    const grew = worldManifold(st.objects[0]);
    expect(grew.volume()).toBeGreaterThan(remeshed.volume() + 30);
    expect(grew.boundingBox().max[2]).toBeGreaterThan(remeshed.boundingBox().max[2]);
    st.sculptPointer({ phase: 'end', point: null, normal: null, delta: null });

    // The stroke added one undo step after the start remesh step.
    expect(useStore.getState().past.length).toBe(pastBefore + 2);
    useStore.getState().undo();
    st = useStore.getState();
    // Undo removes the stroke only: sculpt stays on and the remeshed shape is back.
    expect(st.tool?.kind).toBe('sculpt');
    expect(activeSculptGrid()).not.toBeNull();
    expect(worldManifold(st.objects[0]).volume()).toBeCloseTo(remeshed.volume(), 3);
    // The next Undo removes the start remesh and brings the original box back.
    useStore.getState().undo();
    st = useStore.getState();
    expect(st.tool).toBeNull();
    expect(activeSculptGrid()).toBeNull();
    expect(st.objects[0].manifold.volume()).toBeCloseTo(beforeVol, 3);
    expect(st.objects[0].id).toBe(id);
  });

  test('each sculpt stroke is its own undo step, stays live after Undo, and Redo puts it back', () => {
    useStore.getState().addShape('box');
    useStore.getState().startTool({ kind: 'sculpt' });
    const remeshed = worldManifold(useStore.getState().objects[0]);
    const remeshedVol = remeshed.volume();
    const pos = useStore.getState().objects[0].position;
    const top = [pos[0], pos[1], pos[2] + 30] as [number, number, number];
    const basePast = useStore.getState().past.length;
    let st = useStore.getState();
    st.setSculptBrush('inflate');
    st.setSculptRadius(12);
    st.setSculptStrength(0.6);

    // Stroke 1: inflate the top face.
    useStore.getState().sculptPointer({ phase: 'start', point: top, normal: [0, 0, 1], delta: null });
    useStore.getState().sculptPointer({ phase: 'end', point: null, normal: null, delta: null });
    const v1 = worldManifold(useStore.getState().objects[0]).volume();
    expect(v1).toBeGreaterThan(remeshedVol + 30);
    expect(useStore.getState().past.length).toBe(basePast + 1);

    // Stroke 2: inflate the same spot harder.
    useStore.getState().setSculptStrength(1);
    useStore.getState().sculptPointer({ phase: 'start', point: top, normal: [0, 0, 1], delta: null });
    useStore.getState().sculptPointer({ phase: 'end', point: null, normal: null, delta: null });
    const v2 = worldManifold(useStore.getState().objects[0]).volume();
    expect(v2).toBeGreaterThan(v1 + 5);
    expect(useStore.getState().past.length).toBe(basePast + 2);

    // One Undo removes stroke 2 alone and leaves the sculpt tool on.
    useStore.getState().undo();
    st = useStore.getState();
    expect(st.tool?.kind).toBe('sculpt');
    expect(activeSculptGrid()).not.toBeNull();
    expect(worldManifold(st.objects[0]).volume()).toBeCloseTo(v1, 4);
    expect(st.past.length).toBe(basePast + 1);

    // Redo puts stroke 2 back, again with the tool still on.
    useStore.getState().redo();
    st = useStore.getState();
    expect(st.tool?.kind).toBe('sculpt');
    expect(activeSculptGrid()).not.toBeNull();
    expect(worldManifold(st.objects[0]).volume()).toBeCloseTo(v2, 4);

    // Undo both strokes: the remeshed model is back and sculpt is still on.
    useStore.getState().undo();
    useStore.getState().undo();
    st = useStore.getState();
    expect(st.tool?.kind).toBe('sculpt');
    expect(activeSculptGrid()).not.toBeNull();
    expect(worldManifold(st.objects[0]).volume()).toBeCloseTo(remeshedVol, 4);

    // A new stroke after Undo works from the restored grid and clears Redo.
    st.setSculptStrength(0.8);
    useStore.getState().sculptPointer({ phase: 'start', point: top, normal: [0, 0, 1], delta: null });
    useStore.getState().sculptPointer({ phase: 'end', point: null, normal: null, delta: null });
    const v3 = worldManifold(useStore.getState().objects[0]).volume();
    expect(v3).toBeGreaterThan(remeshedVol + 20);
    expect(useStore.getState().future.length).toBe(0);

    // Undo the new stroke, then the start remesh: the original 12-triangle box is back.
    useStore.getState().undo();
    useStore.getState().undo();
    st = useStore.getState();
    expect(st.tool).toBeNull();
    expect(activeSculptGrid()).toBeNull();
    expect(worldManifold(st.objects[0]).numTri()).toBe(12);
  });

  test('a sculpt stroke on the top face pushes the surface out', () => {
    useStore.getState().addShape('box');
    useStore.getState().startTool({ kind: 'sculpt' });
    const start = worldManifold(useStore.getState().objects[0]);
    const topZ = start.boundingBox().max[2];
    const pos = useStore.getState().objects[0].position;
    useStore.getState().sculptPointer({
      phase: 'start',
      point: [pos[0], pos[1], topZ],
      normal: [0, 0, 1],
      delta: null,
    });
    const after = worldManifold(useStore.getState().objects[0]);
    expect(after.boundingBox().max[2]).toBeGreaterThan(topZ + 0.2);
  });

  test('grab pointer moves the surface with the drag', () => {
    useStore.getState().addShape('box');
    useStore.getState().startTool({ kind: 'sculpt' });
    const st = useStore.getState();
    st.setSculptBrush('grab');
    st.setSculptRadius(10);
    st.setSculptStrength(0.7);
    const obj = useStore.getState().objects[0];
    const top = [obj.position[0], obj.position[1], obj.position[2] + 30] as [number, number, number];
    useStore.getState().sculptPointer({ phase: 'start', point: top, normal: [0, 0, 1], delta: null });
    useStore.getState().sculptPointer({ phase: 'move', point: top, normal: [0, 0, 1], delta: [6, 0, 3] });
    const bb = worldManifold(useStore.getState().objects[0]).boundingBox();
    expect(bb.max[2]).toBeGreaterThan(top[2] + 0.5);
    expect(bb.max[0]).toBeGreaterThan(top[0] + 14.5);
  });

  test('voxel remesh at a finer size makes a denser model and works only in sculpt mode', () => {
    useStore.getState().addShape('box');
    useStore.getState().remeshSculpt();
    expect(useStore.getState().notice).toBeNull();
    useStore.getState().startTool({ kind: 'sculpt' });
    const coarse = worldManifold(useStore.getState().objects[0]).numTri();
    useStore.getState().setSculptVoxel(1.5);
    expect(useStore.getState().sculptVoxel).toBe(1.5);
    useStore.getState().remeshSculpt();
    const st = useStore.getState();
    expect(st.notice?.text).toBe('Voxel remesh done with a 1.5 mm voxel size.');
    expect(worldManifold(st.objects[0]).numTri()).toBeGreaterThan(coarse);
  });

  test('sculpt needs one non-blocker model and gives clear errors', () => {
    useStore.getState().startTool({ kind: 'sculpt' });
    expect(useStore.getState().tool).toBeNull();
    expect(useStore.getState().notice?.text).toBe('Select one model first, then start sculpt.');

    useStore.getState().addShape('box');
    // A 90 mm box at 0.5 mm needs about 180^3 cells: more than the 1,500,000 cell limit.
    useStore.getState().updateTransform(useStore.getState().selectedId!, { scale: [3, 3, 3] });
    useStore.getState().setSculptVoxel(0.5);
    useStore.getState().startTool({ kind: 'sculpt' });
    expect(useStore.getState().tool).toBeNull();
    expect(useStore.getState().notice?.text).toContain('The voxel size is too small for this model');
    expect(useStore.getState().notice?.text).toContain('1,500,000');
  });

  test('brush settings stay in range and stop sculpt clears the session', () => {
    const st = useStore.getState();
    st.setSculptRadius(0);
    expect(useStore.getState().sculptRadius).toBe(1);
    st.setSculptRadius(999);
    expect(useStore.getState().sculptRadius).toBe(200);
    st.setSculptStrength(-9);
    expect(useStore.getState().sculptStrength).toBe(-1);
    st.setSculptStrength(9);
    expect(useStore.getState().sculptStrength).toBe(1);
    st.setSculptVoxel(0);
    expect(useStore.getState().sculptVoxel).toBe(0.5);
    st.setSculptVoxel(99);
    expect(useStore.getState().sculptVoxel).toBe(20);
    st.setSculptBrush('grab');
    st.setSculptVoxel(3);
    st.addShape('box');
    st.startTool({ kind: 'sculpt' });
    expect(activeSculptGrid()).not.toBeNull();
    useStore.getState().cancelTool();
    expect(useStore.getState().tool).toBeNull();
    expect(activeSculptGrid()).toBeNull();
    // The remeshed shape stays after stop; Undo brings the original back.
    expect(worldManifold(useStore.getState().objects[0]).numTri()).toBeGreaterThan(100);
  });
});

describe('sculpt review fixes', () => {
  test('grab strength scales how far the surface moves', () => {
    const gridAt = (strength: number) => {
      const g = sculptGridFromManifold(getKernel().Manifold.cube([30, 30, 30], true), 2);
      applyBrushDab(g, { brush: 'grab', center: [0, 0, 15], normal: [0, 0, 1], radius: 10, strength, delta: [0, 0, 6] });
      return g;
    };
    const full = sculptManifoldFromGrid(gridAt(1)).boundingBox().max[2];
    const light = sculptManifoldFromGrid(gridAt(0.25)).boundingBox().max[2];
    const none = sculptManifoldFromGrid(gridAt(0)).boundingBox().max[2];
    expect(full).toBeGreaterThan(15.4);
    expect(light).toBeGreaterThan(15.05);
    expect(full).toBeGreaterThan(light + 0.5);
    expect(none).toBeCloseTo(15, 1);
  });

  test('sculpt refuses a hidden model and clears the sculpt grid on Undo', () => {
    useStore.getState().addShape('box');
    const id = useStore.getState().objects[0].id;
    useStore.getState().toggleVisible(id);
    useStore.getState().startTool({ kind: 'sculpt' });
    let st = useStore.getState();
    expect(st.tool).toBeNull();
    expect(st.notice?.text).toBe('Show the model first, then start sculpt.');
    expect(activeSculptGrid()).toBeNull();

    useStore.getState().toggleVisible(id);
    useStore.getState().startTool({ kind: 'sculpt' });
    st = useStore.getState();
    expect(st.tool?.kind).toBe('sculpt');
    expect(activeSculptGrid()).not.toBeNull();

    useStore.getState().undo();
    st = useStore.getState();
    expect(st.tool).toBeNull();
    expect(activeSculptGrid()).toBeNull();
  });
});
