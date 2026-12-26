import { beforeAll, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { unzipSync } from 'fflate';
import { getKernel, setKernel } from '../src/core/kernel';
import { decodeSupportState, parse3mf } from '../src/core/threemf';
import { manifoldsToBinarySTL, stlToPositions } from '../src/core/stl';
import { worldPaint, worldSupportPaint } from '../src/renderer/scene';
import { useStore, worldTrianglePositions } from '../src/renderer/store';
import { buildZip } from '../electron/zip';
import { sceneObjectFrom3mf } from '../src/renderer/store-helpers';
import { buildPlate3mf, needsPlate3mf, type MfObject } from '../electron/three-mf';
import { DEFAULT_SETTINGS, type PrintSettings } from '../src/core/types';

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

const S: PrintSettings = { ...DEFAULT_SETTINGS };
const solid = () => getKernel().Manifold.cube([10, 10, 10], true).translate([5, 5, 5]);
const stl = () => manifoldsToBinarySTL([solid()]);

function triAt(positions: Float32Array, t: number): Float32Array {
  return positions.slice(t * 9, t * 9 + 9);
}

function objectWithSupport(engine: 'orca' | 'prusaslicer' = 'orca') {
  const buf = stl();
  const positions = stlToPositions(buf);
  const enforce = triAt(positions, 0);
  const block = triAt(positions, 1);
  const obj: MfObject = {
    name: 'Painted',
    stl: buf,
    color: '#6ea8fe',
    supportPaint: [
      { mode: 'enforce', positions: enforce },
      { mode: 'block', positions: block },
    ],
  };
  const zip = buildPlate3mf({ engine, objects: [obj], blockers: [], settings: S });
  const files = unzipSync(zip);
  const model = new TextDecoder().decode(files['3D/3dmodel.model']);
  return { zip, model, enforce, block };
}

describe('support paint in 3MF export and import', () => {
  test('OrcaSlicer 3MF marks support enforcer and blocker triangles with paint_supports', () => {
    const { model, zip, enforce, block } = objectWithSupport('orca');
    // 4 = enforcer, 8 = blocker in the triangle paint code.
    expect(model.match(/paint_supports="4"/g)?.length).toBe(1);
    expect(model.match(/paint_supports="8"/g)?.length).toBe(1);
    const res = parse3mf(zip, 'plate.3mf');
    expect(res.objects.length).toBe(1);
    const sp = res.objects[0].supportPaint;
    expect(sp.length).toBe(2);
    const en = sp.find((g) => g.mode === 'enforce')!;
    const bl = sp.find((g) => g.mode === 'block')!;
    expect(en.positions.length).toBe(9);
    expect(bl.positions.length).toBe(9);
    expect(Array.from(en.positions).map((n) => Math.round(n * 1000) / 1000)).toEqual(
      Array.from(enforce).map((n) => Math.round(n * 1000) / 1000),
    );
    expect(Array.from(bl.positions).map((n) => Math.round(n * 1000) / 1000)).toEqual(
      Array.from(block).map((n) => Math.round(n * 1000) / 1000),
    );
  });

  test('PrusaSlicer 3MF declares the slic3rpe namespace and writes custom_supports', () => {
    const { model, zip } = objectWithSupport('prusaslicer');
    expect(model).toContain('xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06"');
    expect(model.match(/slic3rpe:custom_supports="4"/g)?.length).toBe(1);
    expect(model.match(/slic3rpe:custom_supports="8"/g)?.length).toBe(1);
    const res = parse3mf(zip, 'plate.3mf');
    expect(res.source).toBe('prusaslicer');
    const modes = res.objects[0].supportPaint.map((g) => g.mode).sort();
    expect(modes).toEqual(['block', 'enforce']);
  });

  test('a plate with only support paint still needs a 3MF file for the external slicer', () => {
    const buf = stl();
    const positions = stlToPositions(buf);
    const plain: MfObject = { name: 'Plain', stl: buf, color: '#6ea8fe' };
    const painted: MfObject = {
      name: 'Painted',
      stl: buf,
      color: '#6ea8fe',
      supportPaint: [{ mode: 'enforce', positions: triAt(positions, 0) }],
    };
    expect(needsPlate3mf([plain], [], S)).toBe(false);
    expect(needsPlate3mf([painted], [], S)).toBe(true);
    expect(needsPlate3mf([{ ...painted, supportPaint: [] }], [], S)).toBe(false);
  });

  test('support paint codes decode: 4 is enforcer, 8 is blocker, colors are not support paint', () => {
    expect(decodeSupportState('4')).toBe('enforce');
    expect(decodeSupportState('8')).toBe('block');
    expect(decodeSupportState('0c')).toBeNull();
    expect(decodeSupportState('')).toBeNull();
    expect(decodeSupportState('zz')).toBeNull();
  });

  test('an imported 3MF object keeps its support paint on the right triangles', () => {
    const { zip } = objectWithSupport('orca');
    const res = parse3mf(zip, 'plate.3mf');
    const o = res.objects[0];
    const obj = sceneObjectFrom3mf(o, { manifold: solid() }, 'id-1');
    expect(obj.supportPaint?.length).toBe(2);
    // Local paint moves back to plate coordinates with the object.
    const world = worldSupportPaint(obj);
    const en = world.find((g) => g.mode === 'enforce')!;
    const parsedEn = o.supportPaint.find((g) => g.mode === 'enforce')!;
    expect(en.positions.length).toBe(parsedEn.positions.length);
    for (let i = 0; i < en.positions.length; i++) {
      expect(en.positions[i]).toBeCloseTo(parsedEn.positions[i], 3);
    }
  });

  test('an external 3MF with per-triangle support paint imports both modes', () => {
    // A plain plate, then add support attributes like a slicer would.
    const buf = stl();
    const zip = buildPlate3mf({ engine: 'orca', objects: [{ name: 'B', stl: buf, color: '#cccccc' }], blockers: [], settings: S });
    const files = unzipSync(zip);
    const modelText = new TextDecoder().decode(files['3D/3dmodel.model']);
    let n = 0;
    const patched = modelText.replace(/<triangle\b([^>]*)\/>/g, (m, attrs: string) => {
      const idx = n++;
      if (idx === 0) return `<triangle${attrs} paint_supports="4"/>`;
      if (idx === 1) return `<triangle${attrs} paint_supports="8"/>`;
      return m;
    });
    expect(patched.match(/paint_supports="4"/g)?.length).toBe(1);
    expect(patched.match(/paint_supports="8"/g)?.length).toBe(1);
    const rebuilt = buildZip(
      Object.entries(files).map(([name, data]) => ({
        name,
        data: Buffer.from(name === '3D/3dmodel.model' ? patched : data),
      })),
    );
    const res = parse3mf(rebuilt, 'external.3mf');
    const sp = res.objects[0].supportPaint;
    expect(sp.length).toBe(2);
    expect(sp.find((g) => g.mode === 'enforce')!.positions.length).toBe(9);
    expect(sp.find((g) => g.mode === 'block')!.positions.length).toBe(9);
  });

  test('worldSupportPaint moves local paint into plate space like color paint', () => {
    const obj = {
      position: [10, 20, 30] as [number, number, number],
      rotation: [0, 0, 90] as [number, number, number],
      scale: [1, 1, 1] as [number, number, number],
      supportPaint: [{ mode: 'enforce' as const, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]) }],
      paint: [{ color: '#ff0000', positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]) }],
    };
    const wp = worldSupportPaint(obj)[0];
    const cp = worldPaint(obj)[0];
    expect(wp.mode).toBe('enforce');
    for (let i = 0; i < 9; i++) expect(wp.positions[i]).toBeCloseTo(cp.positions[i], 5);
    // The 90 degree turn sends local +X to world +Y.
    expect(wp.positions[0]).toBeCloseTo(10, 5);
    expect(wp.positions[1]).toBeCloseTo(20, 5);
    expect(wp.positions[3]).toBeCloseTo(10, 5);
    expect(wp.positions[4]).toBeCloseTo(21, 5);
  });

  test('exportModel3mf sends the object support paint with the STL', async () => {
    useStore.setState({
      objects: [
        {
          id: 'box-1',
          name: 'Box',
          color: '#6ea8fe',
          manifold: getKernel().Manifold.cube([20, 20, 10], true).translate([110, 110, 5]),
          position: [0, 0, 0],
          rotation: [0, 0, 0],
          scale: [1, 1, 1],
          visible: true,
        },
      ],
      selectedId: 'box-1',
      selectedIds: ['box-1'],
      settings: { ...DEFAULT_SETTINGS },
      tool: null,
      notice: null,
      gcode: null,
      sliceStats: null,
      preview: null,
      mode: 'model',
    });
    const id = useStore.getState().objects[0].id;
    const all = worldTrianglePositions(useStore.getState().objects[0]);
    useStore.getState().paintSupportTriangles(id, all.slice(0, 18), 'enforce', false);
    const calls: { objects: { paint?: { color: string }[]; supportPaint?: { mode: string; positions: Float32Array }[] }[] }[] = [];
    Object.defineProperty(globalThis, 'window', {
      value: {
        api: {
          save3mf: async (_name: string, req: (typeof calls)[number]) => {
            calls.push(req);
            return '/tmp/out.3mf';
          },
        },
      },
      configurable: true,
      writable: true,
    });
    try {
      await useStore.getState().exportModel3mf();
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
    expect(calls.length).toBe(1);
    const sp = calls[0].objects[0].supportPaint;
    expect(sp?.length).toBe(1);
    expect(sp![0].mode).toBe('enforce');
    // Two triangles were painted, so 18 numbers travel with the STL.
    expect(sp![0].positions.length).toBe(18);
    expect(useStore.getState().notice?.kind).toBe('info');
  });

  test('worldTrianglePositions stays world-space for building paint input', () => {
    const shape = solid();
    const obj = {
      id: 'x',
      name: 'x',
      color: '#6ea8fe',
      manifold: shape,
      position: [0, 0, 0] as [number, number, number],
      rotation: [0, 0, 0] as [number, number, number],
      scale: [1, 1, 1] as [number, number, number],
      visible: true,
    };
    const all = worldTrianglePositions(obj);
    expect(all.length).toBe(12 * 9);
  });
});
