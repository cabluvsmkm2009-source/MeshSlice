import { beforeAll, describe, expect, test } from 'bun:test';
import Module from 'manifold-3d';
import { getKernel, setKernel } from '../src/core/kernel';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { packSolids, packSolidsInSteps } from '../src/renderer/mesh-jobs';

beforeAll(async () => {
  const wasm = await Module();
  wasm.setup();
  setKernel(wasm);
});

describe('packing a project in steps', () => {
  test('packs each shared solid once, yields, and gives the same triangles as packSolids', async () => {
    const { Manifold } = getKernel();
    const cube = Manifold.cube([10, 12, 14], true);
    const base = {
      name: 'Cube',
      color: '#ffffff',
      position: [0, 0, 0] as [number, number, number],
      rotation: [0, 0, 0] as [number, number, number],
      scale: [1, 1, 1] as [number, number, number],
      visible: true,
      manifold: cube,
    };
    const project = {
      objects: [
        { ...base, id: 'a' },
        { ...base, id: 'b' },
      ],
      otherPlates: [
        {
          id: 'plate-2',
          name: 'Plate 2',
          settings: DEFAULT_SETTINGS,
          objects: [{ ...base, id: 'c' }],
        },
      ],
    };

    let yields = 0;
    const stepped = await packSolidsInSteps(project, async () => {
      yields++;
    });
    const plain = packSolids(project);

    const meshesOf = (packed: typeof project) =>
      [...packed.objects, ...packed.otherPlates.flatMap((p) => p.objects)].map(
        (o) => o.manifold as unknown as { positions: Float32Array; indices: Uint32Array },
      );
    const steppedMeshes = meshesOf(stepped);
    const plainMeshes = meshesOf(plain);

    expect(steppedMeshes).toHaveLength(3);
    for (let i = 0; i < steppedMeshes.length; i++) {
      expect(Array.from(steppedMeshes[i].positions)).toEqual(Array.from(plainMeshes[i].positions));
      expect(Array.from(steppedMeshes[i].indices)).toEqual(Array.from(plainMeshes[i].indices));
    }
    expect(steppedMeshes[0]).toBe(steppedMeshes[1]);
    expect(steppedMeshes[0]).toBe(steppedMeshes[2]);
    expect(yields).toBe(1);
  });
});
