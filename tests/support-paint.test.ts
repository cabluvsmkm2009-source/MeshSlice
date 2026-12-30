import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { getKernel, setKernel } from '../src/core/kernel';
import { manifoldPositions } from '../src/core/stl';
import { slice } from '../src/core/slicer';
import { changeSupportPaint } from '../src/core/paint';
import { deserializeProject, serializeProject } from '../src/core/project';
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
    paintSupport: null,
    paintErase: false,
  });
});

const s = () => useStore.getState();
const S: PrintSettings = { ...DEFAULT_SETTINGS };
const TRI_A = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 10]);
const TRI_B = new Float32Array([20, 0, 0, 30, 0, 0, 20, 10, 10]);

/** X/Y/Z bounds of extruding moves inside one ";TYPE:" block. */
function boundsOf(gcode: string, typeFilter?: string): { minX: number; maxX: number; minZ: number; maxZ: number } {
  let minX = Infinity,
    maxX = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  let x = 0,
    y = 0,
    z = 0;
  let type = '';
  for (const line of gcode.split('\n')) {
    if (line.startsWith(';TYPE:')) {
      type = line.slice(6).trim();
      continue;
    }
    const m = /^G[01] .*X([-\d.]+) Y([-\d.]+)/.exec(line);
    if (!m) {
      const zz = /^G[01] .*Z([-\d.]+)/.exec(line);
      if (zz) z = parseFloat(zz[1]);
      continue;
    }
    x = parseFloat(m[1]);
    y = parseFloat(m[2]);
    if (typeFilter && type !== typeFilter) continue;
    if (line.includes(' E')) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
  }
  return { minX, maxX, minZ, maxZ };
}

describe('support paint (enforce and block)', () => {
  const cube = (size: [number, number, number], at: [number, number, number]) => getKernel().Manifold.cube(size, true).translate(at);
  // A pillar with a wide cap: the cap overhangs on both sides.
  const part = () => cube([12, 12, 20], [110, 110, 10]).add(cube([46, 12, 8], [110, 110, 24]));
  const supportSettings = {
    ...S,
    support: true,
    supportOverhangAngle: 50,
    supportDensity: 20,
    supportInterfaceLayers: 3,
    layerHeight: 0.2,
    firstLayerHeight: 0.2,
    skirtLoops: 0,
  };

  test('blocking the overhang underside removes its supports', () => {
    // The two triangles of the cap underside at z = 20 mm, x = 87..133, y = 104..116.
    const under = new Float32Array([87, 104, 20, 133, 104, 20, 133, 116, 20, 87, 104, 20, 133, 116, 20, 87, 116, 20]);
    const plain = slice([{ id: 'a', name: 'part', manifold: part() }], supportSettings);
    expect(plain.gcode).toContain(';TYPE:Support');
    const blocked = slice(
      [{ id: 'a', name: 'part', manifold: part(), supportPaint: [{ mode: 'block', positions: under }] }],
      supportSettings,
    );
    expect(blocked.gcode).not.toContain(';TYPE:Support');

    // Enforce paint on the same underside still gives supports (it is an overhang anyway).
    const enforced = slice(
      [{ id: 'a', name: 'part', manifold: part(), supportPaint: [{ mode: 'enforce', positions: under }] }],
      supportSettings,
    );
    expect(enforced.gcode).toContain(';TYPE:Support');
  });

  test('enforcing a steep cone that needs no support adds support under the painted faces', () => {
    // A cone that widens upward at about 40° from vertical: no support at a 50° overhang limit.
    const cone = getKernel().Manifold.cylinder(12, 8, 18, 48).translate([110, 110, 0]);
    const settings = { ...supportSettings, supportOverhangAngle: 50 };
    const plain = slice([{ id: 'a', name: 'part', manifold: cone }], settings);
    expect(plain.gcode).not.toContain(';TYPE:Support');

    // Paint every slanted side triangle of the cone (all but the flat top and bottom caps) as enforce.
    const { positions, indices } = manifoldPositions(cone);
    const tris: number[] = [];
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const a = indices[i] * 3,
        b = indices[i + 1] * 3,
        c = indices[i + 2] * 3;
      const zs = [positions[a + 2], positions[b + 2], positions[c + 2]];
      if (Math.max(...zs) - Math.min(...zs) <= 1) continue;
      tris.push(
        positions[a],
        positions[a + 1],
        positions[a + 2],
        positions[b],
        positions[b + 1],
        positions[b + 2],
        positions[c],
        positions[c + 1],
        positions[c + 2],
      );
    }
    expect(tris.length).toBeGreaterThan(0);
    const enforced = slice(
      [{ id: 'a', name: 'part', manifold: cone, supportPaint: [{ mode: 'enforce', positions: new Float32Array(tris) }] }],
      settings,
    );
    expect(enforced.gcode).toContain(';TYPE:Support');
    const b = boundsOf(enforced.gcode, 'Support');
    // Support rises from the bed beside the cone, below its painted top (12 mm).
    expect(b.minZ).toBeLessThan(0.5);
    expect(b.maxZ).toBeGreaterThan(6);
    expect(b.maxZ).toBeLessThanOrEqual(12.01);
    expect(enforced.gcode.includes('NaN')).toBe(false);
  });

  test('changeSupportPaint moves triangles between enforce, block and none', () => {
    const a = changeSupportPaint(undefined, TRI_A, 'enforce');
    expect(a?.length).toBe(1);
    expect(a![0].mode).toBe('enforce');
    expect(a![0].positions.length).toBe(9);
    const moved = changeSupportPaint(a!, TRI_A, 'block');
    expect(moved?.length).toBe(1);
    expect(moved![0].mode).toBe('block');
    const both = changeSupportPaint(moved!, TRI_B, 'enforce');
    expect(both?.length).toBe(2);
    expect(changeSupportPaint(both, TRI_A, null)?.length).toBe(1);
    // The same mode on the same face changes nothing.
    expect(changeSupportPaint(both, TRI_A, 'block')).toBeNull();
    expect(changeSupportPaint(a!, TRI_A, 'enforce')).toBeNull();
    // Moving the other face to block merges both into one block group.
    const merged = changeSupportPaint(both, TRI_B, 'block');
    expect(merged?.length).toBe(1);
    expect(merged![0].mode).toBe('block');
    expect(merged![0].positions.length).toBe(18);
  });

  test('Paint tool support modes and store actions', () => {
    s().addShape('box');
    const id = s().selectedId!;
    s().startTool({ kind: 'paint', erase: false });
    expect(s().paintSupport).toBeNull();

    s().setPaintSupport('enforce');
    expect(s().paintSupport).toBe('enforce');
    expect(s().paintErase).toBe(false);
    expect(s().tool).toEqual({ kind: 'paint', erase: false, support: 'enforce' });

    // One stroke of two faces is one undo step.
    s().paintSupportTriangles(id, TRI_A, 'enforce', false, 1);
    s().paintSupportTriangles(id, TRI_B, 'enforce', false, 1);
    let obj = s().objects.find((o) => o.id === id)!;
    expect(obj.supportPaint?.length).toBe(1);
    expect(obj.supportPaint![0].mode).toBe('enforce');
    expect(obj.supportPaint![0].positions.length).toBe(18);
    expect(obj.paint).toBeUndefined();
    s().undo();
    obj = s().objects.find((o) => o.id === id)!;
    expect(obj.supportPaint).toBeUndefined();

    // Block overrides enforce on the same face; erase removes it.
    s().paintSupportTriangles(id, TRI_A, 'enforce');
    s().paintSupportTriangles(id, TRI_A, 'block');
    obj = s().objects.find((o) => o.id === id)!;
    expect(obj.supportPaint?.length).toBe(1);
    expect(obj.supportPaint![0].mode).toBe('block');
    s().paintSupportTriangles(id, TRI_A, 'block', true);
    expect(s().objects.find((o) => o.id === id)!.supportPaint).toBeUndefined();

    // Erase mode goes back to color erase and clears support paint mode.
    s().startTool({ kind: 'paint', erase: false });
    s().setPaintSupport('block');
    s().setPaintErase(true);
    expect(s().paintSupport).toBeNull();
    expect(s().paintErase).toBe(true);
    expect(s().tool).toEqual({ kind: 'paint', erase: true });

    // Clear paint removes color paint and support paint together.
    s().setPaintErase(false);
    s().paintTriangles(id, TRI_A, '#22c55e');
    s().paintSupportTriangles(id, TRI_B, 'enforce');
    s().clearPaint(id);
    obj = s().objects.find((o) => o.id === id)!;
    expect(obj.paint).toBeUndefined();
    expect(obj.supportPaint).toBeUndefined();
  });

  test('support paint is saved in the project file and loaded back', () => {
    s().addShape('box');
    const id = s().selectedId!;
    s().paintSupportTriangles(id, TRI_A, 'block');
    s().paintSupportTriangles(id, TRI_B, 'enforce');
    const obj = s().objects.find((o) => o.id === id)!;
    const text = serializeProject([obj], { ...DEFAULT_SETTINGS });
    const loaded = deserializeProject(text);
    const back = loaded.objects.find((o) => o.id === id)!;
    expect(back.supportPaint?.length).toBe(2);
    const modes = back.supportPaint!.map((g) => g.mode).sort();
    expect(modes).toEqual(['block', 'enforce']);
    expect(back.supportPaint!.find((g) => g.mode === 'block')!.positions.length).toBe(9);
  });
});
