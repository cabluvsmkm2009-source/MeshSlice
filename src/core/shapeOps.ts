// Shape operations built on the Manifold kernel: hollow shell, round edges and chamfer edges.
import type { Manifold } from 'manifold-3d';
import { getKernel } from './kernel';

function checkPositive(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${label} must be greater than zero.`);
}

/** Smallest bounding-box side of the solid. */
function smallestSide(solid: Manifold): number {
  const b = solid.boundingBox();
  return Math.min(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
}

/**
 * Make a thin shell: keep the outer surface and remove an inner copy.
 * The inner copy is an erosion by a ball, so the wall has the same thickness on all sides.
 */
export function hollowManifold(solid: Manifold, wall: number): Manifold {
  checkPositive(wall, 'Wall thickness');
  if (wall * 2 >= smallestSide(solid)) {
    throw new Error('The wall is too thick for this object. Use a smaller wall.');
  }
  const { Manifold } = getKernel();
  try {
    const inner = solid.minkowskiDifference(Manifold.sphere(wall, 24));
    if (inner.isEmpty()) throw new Error('The wall is too thick for this object. Use a smaller wall.');
    const shell = solid.subtract(inner);
    if (shell.isEmpty()) throw new Error('The wall is too thick for this object. Use a smaller wall.');
    return shell;
  } catch (err) {
    if (err instanceof Error && /too thick/.test(err.message)) throw err;
    throw new Error('Hollow failed on this object. Try a smaller wall.');
  }
}

/**
 * Round sharp outer edges. Erosion then dilation by a ball rounds convex edges and keeps the size.
 */
export function filletManifold(solid: Manifold, radius: number): Manifold {
  checkPositive(radius, 'Radius');
  if (radius * 2 >= smallestSide(solid)) {
    throw new Error('The radius is too large for this object. Use a smaller radius.');
  }
  const { Manifold } = getKernel();
  try {
    const ball = Manifold.sphere(radius, 20);
    const rounded = solid.minkowskiDifference(ball).minkowskiSum(ball);
    if (rounded.isEmpty()) throw new Error('The radius is too large for this object. Use a smaller radius.');
    return rounded;
  } catch (err) {
    if (err instanceof Error && /too large/.test(err.message)) throw err;
    throw new Error('Round edges failed on this object. Try a smaller radius.');
  }
}

/**
 * Bevel sharp outer edges at 45 degrees. Erosion then dilation by an octahedron cuts each edge flat.
 */
export function chamferManifold(solid: Manifold, size: number): Manifold {
  checkPositive(size, 'Chamfer size');
  if (size * 2 >= smallestSide(solid)) {
    throw new Error('The chamfer is too large for this object. Use a smaller size.');
  }
  const { Manifold } = getKernel();
  try {
    const kernel = Manifold.hull([
      [size, 0, 0],
      [-size, 0, 0],
      [0, size, 0],
      [0, -size, 0],
      [0, 0, size],
      [0, 0, -size],
    ]);
    const beveled = solid.minkowskiDifference(kernel).minkowskiSum(kernel);
    if (beveled.isEmpty()) throw new Error('The chamfer is too large for this object. Use a smaller size.');
    return beveled;
  } catch (err) {
    if (err instanceof Error && /too large/.test(err.message)) throw err;
    throw new Error('Chamfer failed on this object. Try a smaller size.');
  }
}

export type ShapeOpKind = 'hollow' | 'fillet' | 'chamfer';

/** Run one shape operation by name. */
export function applyShapeOp(kind: ShapeOpKind, solid: Manifold, amount: number): Manifold {
  if (kind === 'hollow') return hollowManifold(solid, amount);
  if (kind === 'fillet') return filletManifold(solid, amount);
  return chamferManifold(solid, amount);
}
