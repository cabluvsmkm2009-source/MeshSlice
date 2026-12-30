// The parts that keep the window free with detailed models: solids that wait for the kernel, meshes for the
// 3D view, jobs for the background worker, and the fast readers and writers. Each must give the same as the plain way.
import { beforeAll, describe, expect, test } from 'bun:test';
import Module from 'manifold-3d';
import * as THREE from 'three';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildPlate3mf } from '../electron/three-mf';
import { GrowingText } from '../electron/growing-text';
import { trianglesOfManifold } from '../src/core/direct';
import { Floats, readNumber } from '../src/core/growing';
import { getKernel, setKernel } from '../src/core/kernel';
import { isBuilt, lazySolid, meshKey } from '../src/core/lazySolid';
import { manifoldPositions, manifoldsToBinarySTL } from '../src/core/stl';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { viewMesh } from '../src/core/viewMesh';
import { packSolids, runMeshJob, solidFromData, unpackSolids } from '../src/renderer/mesh-jobs';

beforeAll(async () => {
  const wasm = await Module();
  wasm.setup();
  setKernel(wasm);
});

const part = () => {
  const { Manifold } = getKernel();
  return Manifold.cube([20, 12, 8], true).subtract(Manifold.cylinder(20, 3, 3, 40, true));
};
const lazyPart = () => lazySolid(manifoldPositions(part()));

describe('a solid that waits for the kernel', () => {
  test('is not built to look at it, move it and read its triangles', () => {
    const solid = lazyPart();
    const moved = solid.translate([5, 6, 7]).transform([2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const plain = part().translate([5, 6, 7]).transform([2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    expect(moved.numTri()).toBe(plain.numTri());
    expect(moved.boundingBox().min.map((v) => v.toFixed(4))).toEqual(plain.boundingBox().min.map((v) => v.toFixed(4)));
    expect(moved.boundingBox().max.map((v) => v.toFixed(4))).toEqual(plain.boundingBox().max.map((v) => v.toFixed(4)));
    expect(isBuilt(solid)).toBe(false);
    expect(moved.volume()).toBeCloseTo(plain.volume(), 2);
    expect(isBuilt(solid)).toBe(true);
  });

  test('works in edits together with plain solids, and a mirror image stays closed', () => {
    const { Manifold } = getKernel();
    const cut = lazyPart().subtract(Manifold.cube([4, 40, 40]));
    expect(cut.volume()).toBeCloseTo(
      part()
        .subtract(Manifold.cube([4, 40, 40]))
        .volume(),
      2,
    );
    expect(Manifold.union([lazyPart(), Manifold.cube([1, 1, 90])]).volume()).toBeCloseTo(
      Manifold.union([part(), Manifold.cube([1, 1, 90])]).volume(),
      2,
    );
    const mirrored = lazyPart().transform([-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    expect(mirrored.volume()).toBeCloseTo(part().volume(), 2);
    expect(mirrored instanceof Manifold).toBe(true);
  });

  test('moved back to its first place it has the same key again', () => {
    const solid = lazyPart();
    const away = solid.translate([3, 0, 0]);
    expect(meshKey(away)).not.toBe(meshKey(solid));
    expect(meshKey(away.translate([-3, 0, 0]))).toBe(meshKey(solid));
  });
});

test('the 3D view mesh has the same shading as before', () => {
  const solid = part();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(trianglesOfManifold(solid), 3));
  const old = toCreasedNormals(geometry, Math.PI / 5).getAttribute('normal').array;
  const { normals } = viewMesh(manifoldPositions(solid));
  expect(normals.length).toBe(old.length);
  let worst = 0;
  for (let i = 0; i < old.length; i++) worst = Math.max(worst, Math.abs(old[i] - normals[i]));
  expect(worst).toBeLessThan(0.001);
});

describe('jobs for the background worker', () => {
  test('a file becomes a closed solid at its place, with its check', () => {
    const data = runMeshJob({ kind: 'file', name: 'part.stl', ext: 'stl', data: manifoldsToBinarySTL([part().translate([30, 0, 4])]) });
    const solid = solidFromData(structuredClone(data!));
    expect(solid.boundingBox().min[0]).toBeCloseTo(20, 4);
    expect(solid.boundingBox().min[2]).toBeCloseTo(0, 4);
    expect(solid.volume()).toBeCloseTo(part().volume(), 1);
    expect(data!.report.ok).toBe(true);
    expect(data!.view.positions.length).toBe(part().numTri() * 9);
  });

  test('a project goes through the worker and back, and copies still share one solid', () => {
    const solid = part();
    const object = {
      id: 'a',
      name: 'A',
      color: '#ffffff',
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      visible: true,
      manifold: solid,
    };
    const packed = packSolids({ objects: [object, { ...object, id: 'b' }] } as never) as { objects: { manifold: unknown }[] };
    const extra = {} as never;
    const text = new TextDecoder().decode(
      runMeshJob({ kind: 'save', project: structuredClone({ objects: packed.objects, settings: DEFAULT_SETTINGS, extra }) as never }),
    );
    const opened = unpackSolids(structuredClone(runMeshJob({ kind: 'open', text }).project));
    expect(opened.objects.map((o) => o.name)).toEqual(['A', 'A']);
    expect(opened.objects[1].manifold.volume()).toBeCloseTo(solid.volume(), 1);
    const back = unpackSolids(structuredClone(packed) as never) as { objects: { manifold: unknown }[] };
    expect(back.objects[0].manifold).toBe(back.objects[1].manifold);
  });
});

test('numbers in G-code are read like parseFloat', () => {
  const texts = [
    '12.5',
    '-0.04',
    '+3',
    '.5',
    '5.',
    '1e3',
    '1.5E-2',
    '123456789012345678',
    '0.1234567890123456789',
    '',
    '-',
    'abc',
    '12abc',
    '1.2.3',
    '--4',
    '12.345',
    '-.25',
    '0.00001',
  ];
  for (const text of texts) expect(readNumber(`X${text}`, 1, text.length + 1)).toBe(parseFloat(text));
});

test('long lists and texts grow without losing anything', () => {
  const list = new Floats();
  for (let i = 0; i < 3000; i++) list.push3(i, i + 1, i + 2);
  const done = list.done();
  expect(done.length).toBe(9000);
  expect([...done.subarray(8997)]).toEqual([2999, 3000, 3001]);
  const text = new GrowingText();
  let plain = '';
  for (const n of [0, 9, 10, 99, 100, 4294967295]) {
    text.ascii('<v>').count(n).line('Größe ✓');
    plain += `<v>${n}Größe ✓\n`;
  }
  for (let i = 0; i < 20000; i++) text.count(i);
  for (let i = 0; i < 20000; i++) plain += i;
  expect(text.done().toString('utf8')).toBe(plain);
});

test('a plate from shared corners is the same file as one from STL', () => {
  for (const engine of ['orca', 'prusaslicer'] as const) {
    const plate = (stl: never) =>
      buildPlate3mf({ engine, objects: [{ name: 'part', stl }], blockers: [], settings: DEFAULT_SETTINGS }).toString('base64');
    expect(plate(manifoldPositions(part()) as never)).toBe(plate(manifoldsToBinarySTL([part()]) as never));
  }
});
