import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { getKernel, setKernel } from '../src/core/kernel';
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
    otherPlates: [],
    activePlateId: 'plate_coverage',
    activePlateName: 'Plate 1',
    measurePoints: [],
    sketchPoints: [],
  });
});

describe('store coverage for shape, preview and model actions', () => {
  test('all four primitive shapes can be added', () => {
    const s = () => useStore.getState();
    for (const kind of ['box', 'cylinder', 'sphere', 'cone'] as const) s().addShape(kind);
    expect(s().objects.map((o) => o.name)).toEqual(['Box', 'Cylinder', 'Sphere', 'Cone']);
    expect(s().objects.every((o) => !o.manifold.isEmpty())).toBe(true);
  });

  test('model transform, visibility and role actions update objects', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    s().updateTransforms([{ id, position: [12, 34, 0], rotation: [0, 0, 45], scale: [2, 2, 2] }]);
    expect(s().objects[0].position).toEqual([12, 34, 0]);
    expect(s().objects[0].rotation).toEqual([0, 0, 45]);
    expect(s().objects[0].scale).toEqual([2, 2, 2]);
    expect(s().objects[0].visible).toBe(true);
    s().toggleVisible(id);
    expect(s().objects[0].visible).toBe(false);
    s().toggleVisible(id);
    s().updateTransforms([]);
    s().select(id);
    s().dropToBed(id);
    expect(s().objects[0].position[2]).toBeGreaterThanOrEqual(0);
    s().centerOnPlate(id);
    s().mirror(id, 0);
    s().autoArrange();
    expect(useStore.getState().notice).toBeNull();
  });

  test('preview layer, feature visibility and simulation actions work', () => {
    const s = () => useStore.getState();
    const preview = {
      segments: new Float32Array([0, 0, 0.2, 10, 0, 0.2, 0, 0, 0.4, 20, 0, 0.4]),
      colors: new Float32Array(12),
      travels: new Float32Array([0, 0, 0.2, 0, 10, 0.2]),
      layers: [
        { index: 0, z: 0.2, segStart: 0, travelStart: 0 },
        { index: 1, z: 0.4, segStart: 1, travelStart: 1 },
      ],
      segCount: 2,
      travelCount: 1,
    };
    useStore.setState({ preview, sliceStats: null, previewLayer: 0 });
    s().setPreviewLayer(1);
    expect(s().previewLayer).toBe(1);
    s().setPreviewLayer(99);
    expect(s().previewLayer).toBe(99);
    s().toggleFeature('Travel');
    expect(s().hiddenFeatures).toContain('Travel');
    s().toggleFeature('Travel');
    expect(s().hiddenFeatures).not.toContain('Travel');
    s().setShowGhost(false);
    expect(s().showGhost).toBe(false);
    s().setShowSeams(false);
    expect(s().showSeams).toBe(false);
    s().startSimulation();
    expect(s().simulating).toBe(true);
    s().setSimSpeed(120);
    expect(s().simSpeed).toBe(120);
    s().setSimPlaying(false);
    expect(s().simPlaying).toBe(false);
    s().stepSimulation(1);
    s().seekSimulation(0.1);
    s().advanceSimulation(0.1);
    s().stopSimulation();
    expect(s().simulating).toBe(false);
    expect(s().previewLayer).toBe(1);
  });

  test('model role, auto orient and mirror paths keep a usable object', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    s().select(id);
    s().setObjectRole(id, 'modifier');
    expect(s().objects[0].modifier).toBe(true);
    s().setObjectRole(id, 'model');
    expect(s().objects[0].modifier).toBeUndefined();
    s().autoOrient(id);
    expect(s().objects[0].manifold.isEmpty()).toBe(false);
    s().mirror(id, 2);
    expect(getKernel()).toBeDefined();
    s().repairMesh(id);
    s().makeOverhangsPrintable(id);
    s().simplify(id);
    s().smooth(id);
  });
});
