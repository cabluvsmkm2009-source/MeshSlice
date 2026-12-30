// A solid that keeps its triangles and only goes to the geometry kernel when an edit needs it. Building a very
// detailed solid stops the window for a moment and takes memory, and most models are only looked at and sliced.
import type { Box, Manifold, Mat4 } from 'manifold-3d';
import { getKernel } from './kernel';
import { manifoldFromTriangles } from './stl';

type Vec3Like = readonly [number, number, number];

export interface SolidMesh {
  /** Shared corners, 3 numbers each. */
  positions: Float32Array;
  /** Three corner numbers per triangle. */
  indices: Uint32Array;
}

interface Root extends SolidMesh {
  solid: Manifold | null;
}

interface Inside {
  root: Root;
  /** Column-major matrix from the root triangles to this solid, or null when they are the same. */
  matrix: number[] | null;
}

const insides = new WeakMap<object, Inside>();

function rootSolid(root: Root): Manifold {
  if (root.solid) return root.solid;
  const { Manifold: Solid, Mesh } = getKernel();
  let solid: Manifold | null = null;
  try {
    solid = new Solid(new Mesh({ numProp: 3, vertProperties: root.positions, triVerts: root.indices }));
    if (solid.status() !== 'NoError' || solid.isEmpty()) {
      solid.delete();
      solid = null;
    }
  } catch {
    solid = null;
  }
  solid ??= manifoldFromTriangles(root.positions, root.indices);
  if (!solid) throw new Error('The model is not a closed solid.');
  root.solid = solid;
  return solid;
}

function movedPositions(positions: Float32Array, m: number[]): Float32Array {
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    out[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
    out[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    out[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
  }
  return out;
}

function boxOf(positions: Float32Array): Box {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = positions[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return { min, max } as Box;
}

function multiply(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = sum;
    }
  }
  return out;
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const isIdentity = (m: readonly number[]) => m.every((v, i) => v === IDENTITY[i]);

/** True when the matrix turns a shape into its mirror image. */
function mirrors(m: readonly number[]): boolean {
  return (
    m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]) <= 0
  );
}

function make(inside: Inside, knownBox?: Box): Manifold {
  const { root, matrix } = inside;
  let box = knownBox ?? null;
  let solid: Manifold | null = null;
  const real = (): Manifold => (solid ??= matrix ? rootSolid(root).transform(matrix as unknown as Mat4) : rootSolid(root));
  const move = (m: readonly number[]): Manifold => {
    if (mirrors(m)) return real().transform(m as unknown as Mat4);
    const next = matrix ? multiply(m, matrix) : [...m];
    return make({ root, matrix: isIdentity(next) ? null : next });
  };
  const quick: Record<string, unknown> = {
    boundingBox: (): Box => {
      box ??= boxOf(matrix ? movedPositions(root.positions, matrix) : root.positions);
      return { min: [...box.min], max: [...box.max] } as Box;
    },
    getMesh: () => {
      const { Mesh } = getKernel();
      return new Mesh({
        numProp: 3,
        vertProperties: matrix ? movedPositions(root.positions, matrix) : root.positions.slice(),
        triVerts: root.indices.slice(),
      });
    },
    isEmpty: () => root.indices.length === 0,
    status: () => 'NoError',
    numTri: () => root.indices.length / 3,
    transform: (m: readonly number[]) => move(m),
    translate: (x: number | Vec3Like, y = 0, z = 0) => {
      const t = typeof x === 'number' ? [x, y, z] : x;
      return move([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, t[0], t[1], t[2] ?? 0, 1]);
    },
    // The triangles can be shared with other solids, so only a moved copy of the kernel's solid is freed.
    delete: () => {
      if (matrix) solid?.delete();
    },
  };
  const proxy = new Proxy(Object.create(getKernel().Manifold.prototype) as Manifold, {
    get(_target, key) {
      if (typeof key === 'string' && Object.hasOwn(quick, key)) return quick[key];
      if (key === 'constructor') return getKernel().Manifold;
      const from = real() as unknown as Record<PropertyKey, unknown>;
      const value = from[key];
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(from) : value;
    },
  });
  insides.set(proxy, inside);
  return proxy;
}

/** A solid from a closed mesh. */
export function lazySolid(mesh: SolidMesh): Manifold {
  return make({ root: { ...mesh, solid: null }, matrix: null });
}

/** The same, moved to another place. `box` is its size there, so moving it back by that box gives the mesh itself. */
export function lazySolidAt(mesh: SolidMesh, at: Vec3Like, box: Box): Manifold {
  return make({ root: { ...mesh, solid: null }, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...at, 1] }, box);
}

/** The key that solids with exactly the same triangles share. Other solids are their own key. */
export function meshKey(solid: Manifold): object {
  const inside = insides.get(solid);
  return inside && !inside.matrix ? inside.root.positions : solid;
}

/** True when the kernel has already built this solid. For tests. */
export function isBuilt(solid: Manifold): boolean {
  const inside = insides.get(solid);
  return !inside || inside.root.solid !== null;
}
