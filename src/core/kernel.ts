import type { ManifoldToplevel } from 'manifold-3d';

let kernel: ManifoldToplevel | null = null;

export function setKernel(k: ManifoldToplevel): void {
  kernel = k;
}

export function getKernel(): ManifoldToplevel {
  if (!kernel) throw new Error('Geometry kernel is not loaded yet.');
  return kernel;
}
