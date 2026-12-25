import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { setKernel } from '../src/core/kernel';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { deserializeProject, serializeProject } from '../src/core/project';
import { changePaint, coplanarFace, normalizeHex, triangleKey } from '../src/core/paint';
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
    recovery: null,
    recentProjects: [],
    otherPlates: [],
    activePlateId: 'plate_test',
    activePlateName: 'Plate 1',
    projectName: 'project',
    measurePoints: [],
    sketchPoints: [],
    paintColor: '#e5484d',
    paintErase: false,
  });
});

const TRI_A = [0, 0, 0, 10, 0, 0, 10, 10, 0];
const TRI_B = [0, 0, 0, 10, 10, 0, 0, 10, 0];
// Same triangle as TRI_A with the vertices in another order.
const TRI_A_REORDERED = [10, 10, 0, 0, 0, 0, 10, 0, 0];

describe('paint tool', () => {
  test('paint color must be a hex color', () => {
    const s = () => useStore.getState();
    expect(s().paintColor).toBe('#e5484d');
    s().setPaintColor('#00FF88');
    expect(s().paintColor).toBe('#00ff88');
    s().setPaintColor('red');
    expect(s().paintColor).toBe('#00ff88');
  });

  test('paint mode is kept while the tool is off and updates a running paint tool', () => {
    const s = () => useStore.getState();
    s().setPaintErase(true);
    expect(s().paintErase).toBe(true);
    expect(s().tool).toBeNull();
    s().addShape('box');
    s().startTool({ kind: 'paint', erase: true });
    s().setPaintErase(false);
    expect(s().paintErase).toBe(false);
    expect(s().tool).toEqual({ kind: 'paint', erase: false });
    // A new start uses the saved mode.
    s().setPaintErase(true);
    s().startTool({ kind: 'paint', erase: true });
    expect(s().paintErase).toBe(true);
    expect(s().tool).toEqual({ kind: 'paint', erase: true });
  });

  test('the paint tool needs a visible model', () => {
    const s = () => useStore.getState();
    s().startTool({ kind: 'paint', erase: false });
    expect(s().tool).toBeNull();
    expect(s().notice?.kind).toBe('error');
    s().addShape('box');
    s().startTool({ kind: 'paint', erase: false });
    expect(s().tool).toEqual({ kind: 'paint', erase: false });
  });

  test('starting another tool replaces the running one at once', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    s().startTool({ kind: 'paint', erase: false });
    s().startTool({ kind: 'direct' });
    expect(s().tool).toEqual({ kind: 'direct' });
    s().startTool({ kind: 'measure' });
    expect(s().tool).toEqual({ kind: 'measure' });
    s().startTool({ kind: 'sketch' });
    expect(s().tool).toEqual({ kind: 'sketch' });
    s().startTool({ kind: 'layflat' });
    expect(s().tool).toEqual({ kind: 'layflat' });
    s().cancelTool();
    expect(s().tool).toBeNull();
  });

  test('painting a triangle adds a group, another triangle joins it, and undo works', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    const pastBefore = s().past.length;
    s().paintTriangles(id, TRI_A, '#22c55e');
    let obj = s().objects[0];
    expect(obj.paint?.length).toBe(1);
    expect(obj.paint![0].color).toBe('#22c55e');
    expect(Array.from(obj.paint![0].positions)).toEqual(TRI_A);
    expect(s().dirty).toBe(true);
    expect(s().past.length).toBe(pastBefore + 1);

    s().paintTriangles(id, TRI_B, '#22C55E');
    obj = s().objects[0];
    expect(obj.paint?.length).toBe(1);
    expect(obj.paint![0].positions.length).toBe(18);

    s().undo();
    expect(s().objects[0].paint![0].positions.length).toBe(9);
    s().undo();
    expect(s().objects[0].paint).toBeUndefined();
    s().redo();
    expect(s().objects[0].paint?.length).toBe(1);
  });

  test('repainting a triangle moves it to the new color group and paints with the base color erase it', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    const base = s().objects[0].color;
    s().paintTriangles(id, TRI_A, '#22c55e', false);
    s().paintTriangles(id, TRI_B, '#22c55e', false);
    s().paintTriangles(id, TRI_A, '#3b82f6', false);
    let obj = s().objects[0];
    expect(obj.paint?.length).toBe(2);
    expect(obj.paint!.find((g) => g.color === '#3b82f6')?.positions.length).toBe(9);
    expect(obj.paint!.find((g) => g.color === '#22c55e')?.positions.length).toBe(9);

    s().paintTriangles(id, TRI_A, base, false);
    obj = s().objects[0];
    expect(obj.paint?.length).toBe(1);
    expect(obj.paint![0].color).toBe('#22c55e');

    s().paintTriangles(id, TRI_B, base, true);
    obj = s().objects[0];
    expect(obj.paint).toBeUndefined();
  });

  test('the same triangle with vertices in another order counts as one triangle', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    s().paintTriangles(id, TRI_A, '#22c55e', false);
    s().paintTriangles(id, TRI_A_REORDERED, '#22c55e', false);
    expect(s().objects[0].paint![0].positions.length).toBe(9);
    s().paintTriangles(id, TRI_A_REORDERED, '#3b82f6', false);
    expect(s().objects[0].paint?.length).toBe(1);
    expect(s().objects[0].paint![0].color).toBe('#3b82f6');
    expect(s().objects[0].paint![0].positions.length).toBe(9);
  });

  test('erase removes a triangle and a no-op paint adds no undo step', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    const past = s().past.length;
    s().paintTriangles(id, TRI_A, '#22c55e', true);
    expect(s().objects[0].paint).toBeUndefined();
    expect(s().past.length).toBe(past);
    s().paintTriangles(id, TRI_A, '#22c55e', false);
    const afterPaint = s().past.length;
    s().paintTriangles(id, TRI_A, '#22c55e', false);
    expect(s().past.length).toBe(afterPaint);
    s().paintTriangles(id, TRI_A, '#22c55e', true);
    expect(s().objects[0].paint).toBeUndefined();
    s().paintTriangles(id, TRI_A, '#22c55e', true);
    expect(s().past.length).toBe(afterPaint + 1);
  });

  test('support blockers and bad numbers are rejected', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    s().select(id);
    s().startTool({ kind: 'blocker' });
    s().applyTool();
    const blockerId = s().objects[1].id;
    s().paintTriangles(blockerId, TRI_A, '#22c55e', false);
    expect(s().objects[1].paint).toBeUndefined();
    s().paintTriangles(id, [0, 0, 0], '#22c55e', false);
    expect(s().objects[0].paint).toBeUndefined();
    s().paintTriangles(id, [0, 0, 0, 1, 0, 0, 0, Number.NaN, 0], '#22c55e', false);
    expect(s().objects[0].paint).toBeUndefined();
    s().paintTriangles('missing', TRI_A, '#22c55e', false);
    expect(s().objects[0].paint).toBeUndefined();
  });

  test('paint follows a duplicate and stays in a saved project', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    s().paintTriangles(id, TRI_A, '#22c55e', false);
    s().duplicate(id);
    const copy = s().objects[1];
    expect(copy.paint?.[0].color).toBe('#22c55e');
    const text = serializeProject(s().objects, s().settings, {});
    const loaded = deserializeProject(text);
    expect(loaded.objects[1].paint?.length).toBe(1);
    expect(loaded.objects[1].paint![0].color).toBe('#22c55e');
    expect(Array.from(loaded.objects[1].paint![0].positions)).toEqual(TRI_A);
  });

  test('a mesh edit that changes the shape drops the paint', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    s().paintTriangles(id, TRI_A, '#22c55e', false);
    s().mirror(id, 0);
    expect(s().objects[0].paint).toBeUndefined();
  });

  test('a region of triangles paints and erases together', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    const region = [...TRI_A, ...TRI_B];
    s().paintTriangles(id, region, '#22c55e', false);
    expect(s().objects[0].paint![0].positions.length).toBe(18);
    // A second click on the same face changes nothing.
    const past = s().past.length;
    s().paintTriangles(id, region, '#22c55e', false);
    expect(s().past.length).toBe(past);
    s().paintTriangles(id, region, '#22c55e', true);
    expect(s().objects[0].paint).toBeUndefined();
  });

  test('one stroke stays one undo step, even after a long pause', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    const past = s().past.length;
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    try {
      s().paintTriangles(id, TRI_A, '#22c55e', false, 1);
      expect(s().past.length).toBe(past + 1);
      now += 5000;
      s().paintTriangles(id, TRI_B, '#22c55e', false, 1);
      expect(s().past.length).toBe(past + 1);
      expect(s().objects[0].paint![0].positions.length).toBe(18);
      s().paintTriangles(id, TRI_A, '#3b82f6', false, 2);
      expect(s().past.length).toBe(past + 2);
    } finally {
      Date.now = realNow;
    }
    s().undo();
    expect(s().objects[0].paint![0].color).toBe('#22c55e');
    s().undo();
    expect(s().objects[0].paint).toBeUndefined();
  });

  test('clear paint removes all groups, can be undone, and is a no-op without paint', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    const past = s().past.length;
    s().clearPaint(id);
    expect(s().past.length).toBe(past);
    s().paintTriangles(id, TRI_A, '#22c55e', false);
    s().paintTriangles(id, TRI_B, '#3b82f6', false);
    expect(s().objects[0].paint?.length).toBe(2);
    s().clearPaint(id);
    expect(s().objects[0].paint).toBeUndefined();
    s().undo();
    expect(s().objects[0].paint?.length).toBe(2);
  });
});

describe('paint helpers', () => {
  test('normalizeHex keeps lower-case #rrggbb only', () => {
    expect(normalizeHex('#00FF88')).toBe('#00ff88');
    expect(normalizeHex('red')).toBeNull();
    expect(normalizeHex('#fff')).toBeNull();
    expect(normalizeHex(undefined)).toBeNull();
  });

  test('triangleKey does not depend on vertex order', () => {
    expect(triangleKey(TRI_A)).toBe(triangleKey(TRI_A_REORDERED));
    expect(triangleKey(TRI_A)).not.toBe(triangleKey(TRI_B));
  });

  test('changePaint returns null when nothing changes', () => {
    expect(changePaint(undefined, TRI_A, null)).toBeNull();
    expect(changePaint(undefined, [1, 2], '#22c55e')).toBeNull();
    const groups = changePaint(undefined, TRI_A, '#22c55e');
    expect(groups?.length).toBe(1);
    expect(changePaint(groups!, TRI_A, '#22c55e')).toBeNull();
  });

  test('coplanarFace finds joined triangles in the same plane only', () => {
    // A flat quad of two triangles, a second coplanar triangle that does not touch it, and one upright triangle.
    const far = [100, 0, 0, 110, 0, 0, 110, 10, 0];
    const upright = [0, 0, 0, 10, 0, 0, 0, 0, 10];
    const all = new Float32Array([...TRI_A, ...TRI_B, ...far, ...upright]);
    const face = coplanarFace(all, 0);
    expect(face.length).toBe(2);
    expect(new Set(face.map((t) => triangleKey(t)))).toEqual(new Set([triangleKey(TRI_A), triangleKey(TRI_B)]));
    // Starting from the far triangle finds only itself.
    expect(coplanarFace(all, 2).length).toBe(1);
    // Starting from the upright triangle finds only itself.
    expect(coplanarFace(all, 3).length).toBe(1);
    expect(coplanarFace(all, -1)).toEqual([]);
    expect(coplanarFace(all, 9)).toEqual([]);
  });

  test('coplanarFace on a default box returns both triangles of the clicked side', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const solid = s().objects[0].manifold;
    const mesh = solid.getMesh();
    const triCount = mesh.triVerts.length / 3;
    const pos = new Float32Array(triCount * 9);
    for (let t = 0; t < triCount; t++) {
      for (let i = 0; i < 3; i++) {
        const v = mesh.triVerts[t * 3 + i];
        pos[t * 9 + i * 3] = mesh.vertProperties[v * mesh.numProp];
        pos[t * 9 + i * 3 + 1] = mesh.vertProperties[v * mesh.numProp + 1];
        pos[t * 9 + i * 3 + 2] = mesh.vertProperties[v * mesh.numProp + 2];
      }
    }
    expect(triCount).toBe(12);
    const face = coplanarFace(pos, 0);
    expect(face.length).toBe(2);
  });
});
