import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import Module from 'manifold-3d';
import { getKernel, setKernel } from '../src/core/kernel';
import { manifoldPositions } from '../src/core/stl';
import { solidFromTriangles } from '../src/core/repair';
import {
  STEP_EXTENSIONS,
  STEP_PARAMS,
  isStepExt,
  parseStep,
  type StepKernel,
  type StepPart,
  type StepResult,
} from '../src/core/step';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { useStore, worldManifold } from '../src/renderer/store';
import { parseStepInMain, setStepWasmPath } from '../electron/step';
import type { ParseStepResult } from '../src/shared/api';

// Fixtures: see tests/fixtures/STEP-SOURCES.txt (FreeCAD exports and one CAx-IF sample).
const cubeBytes = new Uint8Array(fs.readFileSync(path.join(process.cwd(), 'tests/fixtures/step-cube.step')));
const roundedBytes = new Uint8Array(fs.readFileSync(path.join(process.cwd(), 'tests/fixtures/step-rounded-cube.step')));
const inchBytes = new Uint8Array(fs.readFileSync(path.join(process.cwd(), 'tests/fixtures/step-cube-inch.step')));
const assemblyBytes = new Uint8Array(fs.readFileSync(path.join(process.cwd(), 'tests/fixtures/step-assembly.stp')));
const occtWasm = path.join(process.cwd(), 'node_modules/occt-import-js/dist/occt-import-js.wasm');

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

beforeEach(() => {
  setStepWasmPath(occtWasm);
  installApi((name, data) => parseStepInMain(name, data));
  useStore.setState({
    objects: [],
    selectedId: null,
    selectedIds: [],
    mode: 'model',
    settings: { ...DEFAULT_SETTINGS },
    tool: null,
    preview: null,
    gcode: null,
    sliceStats: null,
    sliceSource: null,
    busy: false,
    busyText: '',
    notice: null,
    past: [],
    future: [],
    dirty: false,
    otherPlates: [],
    activePlateId: 'plate_test',
    activePlateName: 'Plate 1',
  });
});

afterAll(() => {
  delete (globalThis as { window?: unknown }).window;
});

/** Give the store a fake window.api, the way the renderer sees it. */
function installApi(parseStep: (name: string, data: Uint8Array) => Promise<ParseStepResult>): void {
  Object.defineProperty(globalThis, 'window', {
    value: { api: { parseStep, importCad: async () => ({ ok: false }) } },
    configurable: true,
    writable: true,
  });
}

const bounds = (positions: Float32Array) => {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], positions[i + k]);
      max[k] = Math.max(max[k], positions[i + k]);
    }
  }
  return { min, max, dims: max.map((v, k) => v - min[k]) };
};

const fakeKernel = (result: StepResult | (() => StepResult)): StepKernel => ({
  ReadStepFile: () => (typeof result === 'function' ? result() : result),
});

const tri = [0, 0, 0, 10, 0, 0, 0, 10, 0];
const meshOf = (name: string, positions: number[] = tri, index: number[] = [0, 1, 2]) => ({
  name,
  attributes: { position: { array: positions } },
  index: { array: index },
});

/** Triangle soup (9 floats per triangle) of a box with its center at cx, cy, cz. */
const boxSoup = (cx: number, cy: number, cz: number, size = 10): Float32Array => {
  const { Manifold } = getKernel();
  const { positions, indices } = manifoldPositions(Manifold.cube([size, size, size], true).translate([cx, cy, cz]));
  const out = new Float32Array(indices.length * 3);
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i] * 3;
    out[i * 3] = positions[v];
    out[i * 3 + 1] = positions[v + 1];
    out[i * 3 + 2] = positions[v + 2];
  }
  return out;
};

describe('STEP reader', () => {
  test('reads a 10 mm cube from a real STEP file as one closed solid in mm', async () => {
    const res = await parseStepInMain('step-cube.step', cubeBytes);
    expect(res.ok).toBe(true);
    const parts = res.parts!;
    expect(parts.length).toBe(1);
    expect(parts[0].name).toBe('Cube');
    const bb = bounds(parts[0].positions);
    expect(bb.dims[0]).toBeCloseTo(10, 2);
    expect(bb.dims[1]).toBeCloseTo(10, 2);
    expect(bb.dims[2]).toBeCloseTo(10, 2);
    const solid = solidFromTriangles(parts[0].positions);
    expect(solid).not.toBeNull();
    expect(solid!.manifold.volume()).toBeCloseTo(1000, 1);
  });

  test('a curved STEP model is meshed into a closed solid with the right volume', async () => {
    const res = await parseStepInMain('rounded.step', roundedBytes);
    expect(res.ok).toBe(true);
    const parts = res.parts!;
    expect(parts.length).toBe(1);
    expect(parts[0].name).toBe('Body');
    const bb = bounds(parts[0].positions);
    for (let k = 0; k < 3; k++) expect(bb.dims[k]).toBeCloseTo(10, 2);
    expect(parts[0].positions.length / 9).toBeGreaterThan(20);
    const solid = solidFromTriangles(parts[0].positions);
    expect(solid).not.toBeNull();
    // A 10 mm cube with rounded edges and corners: a little less than 1000 mm3.
    const vol = solid!.manifold.volume();
    expect(vol).toBeGreaterThan(850);
    expect(vol).toBeLessThan(1000);
  });

  test('file units are converted to millimeters (an inch STEP file comes out in mm)', async () => {
    const res = await parseStepInMain('inch.step', inchBytes);
    expect(res.ok).toBe(true);
    const parts = res.parts!;
    expect(parts.length).toBe(1);
    // The cube is 39.37 in wide in the file: 1000 mm (it would be 39.37 without conversion).
    const bb = bounds(parts[0].positions);
    for (let k = 0; k < 3; k++) expect(bb.dims[k]).toBeCloseTo(1000, 0);
  });

  test('a real multi-solid STEP assembly gives one named closed solid per part', async () => {
    const res = await parseStepInMain('as1.stp', assemblyBytes);
    expect(res.ok).toBe(true);
    const parts = res.parts!;
    expect(parts.length).toBe(18);
    expect(parts[0].name).toBe('PLATE');
    expect(parts.map((p) => p.name)).toContain('ROD_ASM');
    // Repeated assembly names get a number.
    expect(parts.map((p) => p.name)).toContain('L_BRACKET_ASSEMBLY_ASM (2)');
    for (const part of parts) expect(solidFromTriangles(part.positions)).not.toBeNull();
  });

  test('mesh names come from the assembly tree and repeated names get a number', () => {
    const result: StepResult = {
      success: true,
      root: {
        name: '',
        meshes: [],
        children: [
          { name: 'Bracket', meshes: [0], children: [] },
          { name: 'Bracket', meshes: [1], children: [] },
          { name: 'Base', meshes: [], children: [{ name: 'Plate', meshes: [2], children: [] }] },
        ],
      },
      meshes: [meshOf('SOLID'), meshOf('SOLID'), meshOf('Other')],
    };
    const parts = parseStep(new Uint8Array([1]), 'asm.stp', fakeKernel(result));
    expect(parts.map((p) => p.name)).toEqual(['Bracket', 'Bracket (2)', 'Plate']);
    expect(Array.from(parts[0].positions)).toEqual(tri);
    expect(STEP_PARAMS.linearUnit).toBe('millimeter');
  });

  test('a part without a tree name uses the mesh name, then the file name', () => {
    const result: StepResult = {
      success: true,
      root: { name: '', children: [{ name: 'Part', meshes: [], children: [] }] },
      meshes: [meshOf('Solid1'), meshOf('')],
    };
    const parts = parseStep(new Uint8Array([1]), 'C:\\cad\\my part.step', fakeKernel(result));
    expect(parts.map((p) => p.name)).toEqual(['Solid1', 'my part']);
  });

  test('meshes without triangles and bad triangle indices are dropped', () => {
    const empty = { name: 'Empty', attributes: { position: { array: [] } }, index: { array: [] } };
    const bad = meshOf('Bad', tri, [0, 1, 99]);
    const good = meshOf('Good', tri, [0, 1, 2]);
    const parts = parseStep(new Uint8Array([1]), 'x.step', fakeKernel({ success: true, meshes: [empty, bad, good] }));
    expect(parts.map((p) => p.name)).toEqual(['Good']);
  });

  test('a file without solid bodies, a damaged file and an empty file give clear errors', async () => {
    expect(() => parseStep(new Uint8Array([1]), 'x.step', fakeKernel({ success: true, meshes: [] }))).toThrow(
      'The STEP file has no solid bodies to import (only surfaces, wires or points).',
    );
    expect(() => parseStep(new Uint8Array([1]), 'x.step', fakeKernel({ success: false }))).toThrow('The STEP file is not valid');
    expect(() =>
      parseStep(
        new Uint8Array([1]),
        'x.step',
        fakeKernel(() => {
          throw new Error('reader crash');
        }),
      ),
    ).toThrow('The STEP file is not valid');
    expect(() => parseStep(new Uint8Array(0), 'x.step', fakeKernel({ success: true }))).toThrow('The STEP file is empty.');

    const empty = await parseStepInMain('empty.step', new Uint8Array(0));
    expect(empty.ok).toBe(false);
    expect(empty.error).toBe('The STEP file is empty.');
    const bad = await parseStepInMain('bad.step', new TextEncoder().encode('not a step file'));
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('The STEP file is not valid');
  });

  test('.step and .stp are the STEP file types', () => {
    expect(STEP_EXTENSIONS).toEqual(['step', 'stp']);
    expect(isStepExt('STEP')).toBe(true);
    expect(isStepExt('stp')).toBe(true);
    expect(isStepExt('stl')).toBe(false);
  });
});

describe('store STEP import', () => {
  test('imports a STEP file as one object in the middle of the plate, as one undo step', async () => {
    await useStore.getState().importFiles([{ name: 'cube.step', ext: 'step', data: cubeBytes }]);
    const st = useStore.getState();
    expect(st.notice).toBeNull();
    expect(st.objects.length).toBe(1);
    expect(st.objects[0].name).toBe('Cube');
    expect(st.objects[0].position).toEqual([110, 110, 0]);
    expect(st.dirty).toBe(true);
    expect(st.past.length).toBe(1);
    const bb = worldManifold(st.objects[0]).boundingBox();
    expect(bb.max[0] - bb.min[0]).toBeCloseTo(10, 2);
    expect(bb.max[1] - bb.min[1]).toBeCloseTo(10, 2);
    expect(bb.max[2] - bb.min[2]).toBeCloseTo(10, 2);
    expect(bb.min[2]).toBeCloseTo(0, 4);
    expect((bb.min[0] + bb.max[0]) / 2).toBeCloseTo(110, 2);
    expect((bb.min[1] + bb.max[1]) / 2).toBeCloseTo(110, 2);
    expect(worldManifold(st.objects[0]).volume()).toBeCloseTo(1000, 1);
    st.undo();
    expect(useStore.getState().objects.length).toBe(0);
  });

  test('.stp works and the parts of one file keep their names and layout', async () => {
    // Two 10 mm cubes 10 mm apart along X, as one assembly file.
    const parts: StepPart[] = [
      { name: 'Left', positions: boxSoup(5, 5, 5) },
      { name: 'Right', positions: boxSoup(25, 5, 5) },
    ];
    const seen: string[] = [];
    installApi(async (name, _data) => {
      seen.push(name);
      return { ok: true, parts };
    });
    await useStore.getState().importFiles([{ name: 'pair.stp', ext: 'stp', data: new Uint8Array([1]) }]);
    const st = useStore.getState();
    expect(seen).toEqual(['pair.stp']);
    expect(st.notice).toBeNull();
    expect(st.objects.map((o) => o.name)).toEqual(['Left', 'Right']);
    expect(st.past.length).toBe(1);
    const left = worldManifold(st.objects[0]).boundingBox();
    const right = worldManifold(st.objects[1]).boundingBox();
    // The pair is centered on the bed: left at 95..105, right at 115..125, gap 10 mm.
    expect(left.min[0]).toBeCloseTo(95, 3);
    expect(left.max[0]).toBeCloseTo(105, 3);
    expect(right.min[0]).toBeCloseTo(115, 3);
    expect(right.max[0]).toBeCloseTo(125, 3);
    expect(left.min[2]).toBeCloseTo(0, 3);
    expect(right.min[2]).toBeCloseTo(0, 3);
  });

  test('a bad part in a STEP file is reported and the good parts still come in', async () => {
    // The first mesh is one open triangle (not a closed solid); the second is a cube.
    const parts: StepPart[] = [
      { name: 'Open', positions: new Float32Array(tri) },
      { name: 'Cube', positions: boxSoup(5, 5, 5) },
    ];
    installApi(async () => ({ ok: true, parts }));
    await useStore.getState().importFiles([{ name: 'mixed.step', ext: 'step', data: cubeBytes }]);
    const st = useStore.getState();
    expect(st.objects.map((o) => o.name)).toEqual(['Cube']);
    expect(st.notice?.kind).toBe('error');
    expect(st.notice?.text).toContain('mixed.step: Open is not a closed solid');
  });

  test('parts that fit alone but not together are refused as a group', async () => {
    // Two 10 mm cubes 250 mm apart: each fits the 220 mm bed, the pair does not.
    const parts: StepPart[] = [
      { name: 'Near', positions: boxSoup(5, 5, 5) },
      { name: 'Far', positions: boxSoup(255, 5, 5) },
    ];
    installApi(async () => ({ ok: true, parts }));
    await useStore.getState().importFiles([{ name: 'wide.step', ext: 'step', data: cubeBytes }]);
    const st = useStore.getState();
    expect(st.objects.length).toBe(0);
    expect(st.notice?.kind).toBe('error');
    expect(st.notice?.text).toContain('wide.step: the parts together are larger than the build volume');
  });

  test('a damaged STEP file shows an error and adds nothing', async () => {
    await useStore.getState().importFiles([{ name: 'bad.step', ext: 'step', data: new TextEncoder().encode('not a step file') }]);
    const st = useStore.getState();
    expect(st.objects.length).toBe(0);
    expect(st.notice?.kind).toBe('error');
    expect(st.notice?.text).toContain('bad.step');
    expect(st.notice?.text).toContain('The STEP file is not valid');
  });

  test('a reader that cannot start shows a clear error and adds nothing', async () => {
    installApi(async () => ({ ok: true }));
    await useStore.getState().importFiles([{ name: 'part.step', ext: 'step', data: cubeBytes }]);
    const st = useStore.getState();
    expect(st.objects.length).toBe(0);
    expect(st.notice?.kind).toBe('error');
    expect(st.notice?.text).toContain('part.step: The STEP file could not be read.');
  });
});
