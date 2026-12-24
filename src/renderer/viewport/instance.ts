import type { Viewport3D } from './Viewport3D';

let current: Viewport3D | null = null;

export function setViewport(vp: Viewport3D | null): void {
  current = vp;
}

export function getViewport(): Viewport3D | null {
  return current;
}
