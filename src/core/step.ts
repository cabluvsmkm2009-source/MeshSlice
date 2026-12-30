// STEP (ISO 10303-21) import. The CAD reader (OpenCascade, as WebAssembly) turns each
// solid body of the file into a triangle mesh. The reader runs in the Electron main
// process (electron/step.ts); parseStep is pure so tests can pass their own kernel.

/** File extensions that hold STEP data. */
export const STEP_EXTENSIONS = ['step', 'stp'];

/** One mesh of the reader result: indexed triangles in millimeters. */
export interface StepMesh {
  name?: string;
  attributes?: { position?: { array?: ArrayLike<number> } };
  index?: { array?: ArrayLike<number> };
}

/** Node of the assembly tree. Meshes listed on a node take the name of the node. */
export interface StepNode {
  name?: string;
  meshes?: number[];
  children?: StepNode[];
}

export interface StepResult {
  success: boolean;
  root?: StepNode;
  meshes?: StepMesh[];
}

/** The part of the CAD reader that MeshSlice uses. */
export interface StepKernel {
  ReadStepFile(content: Uint8Array, params: Record<string, unknown> | null): StepResult;
}

/** Convert the file units to mm and mesh curved faces with a fine tolerance. */
export const STEP_PARAMS = {
  linearUnit: 'millimeter',
  linearDeflectionType: 'bounding_box_ratio',
  linearDeflection: 0.001,
  angularDeflection: 0.5,
};

/** One solid body, as a triangle soup: 9 floats (x, y, z) per triangle, in mm, as in the file. */
export interface StepPart {
  name: string;
  positions: Float32Array;
}

export function isStepExt(ext: string): boolean {
  return STEP_EXTENSIONS.includes(ext.toLowerCase());
}

/** Names in mesh order: the assembly tree names first, then the mesh name, then the file name. Duplicates get " (2)". */
function meshNames(root: StepNode | undefined, meshes: StepMesh[], fileName: string): string[] {
  const fromTree: (string | undefined)[] = new Array(meshes.length).fill(undefined);
  const walk = (node: StepNode) => {
    const nodeName = typeof node.name === 'string' ? node.name.trim() : '';
    for (const mi of node.meshes ?? []) {
      if (Number.isInteger(mi) && mi >= 0 && mi < meshes.length && !fromTree[mi] && nodeName) fromTree[mi] = nodeName;
    }
    for (const child of node.children ?? []) walk(child);
  };
  if (root) walk(root);
  const stem =
    fileName
      .replace(/^.*[\\/]/, '')
      .replace(/\.(step|stp)$/i, '')
      .trim() || 'Part';
  const used = new Map<string, number>();
  return meshes.map((mesh, i) => {
    const meshName = typeof mesh.name === 'string' ? mesh.name.trim() : '';
    const base = fromTree[i] || meshName || stem;
    const key = base.toLowerCase();
    const n = (used.get(key) ?? 0) + 1;
    used.set(key, n);
    return n === 1 ? base : `${base} (${n})`;
  });
}

/** Read STEP bytes into one triangle mesh per solid body. Throws a clear error for bad or empty files. */
export function parseStep(data: Uint8Array, fileName: string, kernel: StepKernel): StepPart[] {
  if (!data || data.length === 0) throw new Error('The STEP file is empty.');
  let result: StepResult;
  try {
    result = kernel.ReadStepFile(data, STEP_PARAMS);
  } catch {
    throw new Error('The STEP file is not valid: the CAD reader could not read it.');
  }
  if (!result || !result.success) throw new Error('The STEP file is not valid: the CAD reader could not read it.');
  const meshes = result.meshes ?? [];
  const names = meshNames(result.root, meshes, fileName);
  const parts: StepPart[] = [];
  for (let i = 0; i < meshes.length; i++) {
    const pos = meshes[i].attributes?.position?.array;
    const idx = meshes[i].index?.array;
    if (!pos || !idx || idx.length < 3) continue;
    const out = new Float32Array(idx.length * 3);
    let w = 0;
    for (let k = 0; k + 2 < idx.length; k += 3) {
      const a = Number(idx[k]) * 3;
      const b = Number(idx[k + 1]) * 3;
      const c = Number(idx[k + 2]) * 3;
      if (![a, b, c].every((v) => Number.isInteger(v) && v >= 0 && v + 2 < pos.length)) continue;
      for (const v of [a, b, c]) {
        out[w++] = Number(pos[v]);
        out[w++] = Number(pos[v + 1]);
        out[w++] = Number(pos[v + 2]);
      }
    }
    if (w === 0) continue;
    parts.push({ name: names[i], positions: out.slice(0, w) });
  }
  if (parts.length === 0) throw new Error('The STEP file has no solid bodies to import (only surfaces, wires or points).');
  return parts;
}
