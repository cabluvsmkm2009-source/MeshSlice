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

/** Options for the Hollow tool. */
export interface HollowOptions {
  /** Drain hole diameter in mm. 0 or missing = no drain holes. */
  drainDiameter?: number;
  /** Number of drain holes (1 to 6). Default 2. */
  drainCount?: number;
}

/**
 * Make a thin shell: keep the outer surface and remove an inner copy.
 * The inner copy is an erosion by a ball, so the wall has the same thickness on all sides.
 * With drain holes, round holes of the set diameter are cut through the bottom wall into the cavity,
 * so liquid resin or loose powder can run out. The holes stop before the top wall.
 */
export function hollowManifold(solid: Manifold, wall: number, drain?: HollowOptions): Manifold {
  checkPositive(wall, 'Wall thickness');
  if (wall * 2 >= smallestSide(solid)) {
    throw new Error('The wall is too thick for this object. Use a smaller wall.');
  }
  const { Manifold } = getKernel();
  const drainDia = drain?.drainDiameter ?? 0;
  if (!Number.isFinite(drainDia) || drainDia < 0) {
    throw new Error('Drain hole diameter must be 0 or greater.');
  }
  const withHoles = drainDia > 0;
  const holeCount = Math.round(drain?.drainCount ?? 2);
  if (withHoles) {
    if (drainDia < 0.5) throw new Error('The drain hole is too small. Use 0.5 mm or more, or 0 for no holes.');
    if (!Number.isFinite(drain?.drainCount ?? 2) || holeCount < 1 || holeCount > 6) {
      throw new Error('Enter 1 to 6 drain holes.');
    }
  }
  let shell: Manifold;
  try {
    const inner = solid.minkowskiDifference(Manifold.sphere(wall, 24));
    if (inner.isEmpty()) throw new Error('The wall is too thick for this object. Use a smaller wall.');
    shell = solid.subtract(inner);
    if (shell.isEmpty()) throw new Error('The wall is too thick for this object. Use a smaller wall.');
  } catch (err) {
    if (err instanceof Error && /too thick/.test(err.message)) throw err;
    throw new Error('Hollow failed on this object. Try a smaller wall.');
  }
  if (!withHoles) return shell;

  // Place the holes inside the bottom wall, around the middle of the footprint.
  const bb = solid.boundingBox();
  const w = bb.max[0] - bb.min[0];
  const d = bb.max[1] - bb.min[1];
  const h = bb.max[2] - bb.min[2];
  if (drainDia >= Math.min(w, d) - wall * 2 || drainDia >= h - wall * 2) {
    shell.delete();
    throw new Error('The drain hole is too large for this object. Use a smaller diameter.');
  }
  const cx = (bb.min[0] + bb.max[0]) / 2;
  const cy = (bb.min[1] + bb.max[1]) / 2;
  const z0 = bb.min[2];
  const radius = drainDia / 2;
  const ring = holeCount === 1 ? 0 : Math.min(w, d) * 0.22;
  // Cut from below the part up to the middle of the cavity: through the bottom wall only.
  const bottom = z0 - 1;
  const height = Math.min(h / 2, wall + drainDia + 2) + 1;
  const cutters: Manifold[] = [];
  try {
    for (let i = 0; i < holeCount; i++) {
      const a = (Math.PI * 2 * i) / holeCount;
      cutters.push(
        Manifold.cylinder(height, radius, radius, 48, true).translate([
          cx + ring * Math.cos(a),
          cy + ring * Math.sin(a),
          bottom + height / 2,
        ]),
      );
    }
    let res: Manifold = shell;
    for (const cutter of cutters) {
      const next = res.subtract(cutter);
      if (next.isEmpty()) {
        next.delete();
        throw new Error('The drain holes left nothing of the model. Use a smaller hole.');
      }
      if (res !== shell) res.delete();
      res = next;
    }
    if (res.volume() >= shell.volume() - 1e-7) {
      res.delete();
      throw new Error('The drain holes did not cut the model. Use a smaller wall or another hole size.');
    }
    shell.delete();
    return res;
  } catch (err) {
    for (const c of cutters) c.delete();
    shell.delete();
    if (err instanceof Error && /drain hole|left nothing/.test(err.message)) throw err;
    throw new Error('Hollow with drain holes failed on this object. Try a smaller hole.');
  } finally {
    for (const c of cutters) {
      try {
        c.delete();
      } catch {
        /* already deleted */
      }
    }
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

/**
 * Move every surface outward by the given distance with a ball. Walls get about twice the distance
 * thicker, holes get about twice the distance smaller, and outer edges get rounded.
 */
/**
 * How far each surface moves out for the Thin walls fix. One line width on each side makes
 * any wall under two line widths (the check limit) at least two line widths thick.
 */
export function thickenAmount(lineWidth: number): number {
  return Math.max(0.05, Number.isFinite(lineWidth) ? lineWidth : 0.45);
}

export function thickenManifold(solid: Manifold, grow: number): Manifold {
  checkPositive(grow, 'Thicken amount');
  const { Manifold } = getKernel();
  const ball = Manifold.sphere(grow, 20);
  let grown: Manifold | null = null;
  try {
    grown = solid.minkowskiSum(ball);
  } catch {
    grown = null;
  } finally {
    ball.delete();
  }
  if (!grown || grown.isEmpty()) {
    grown?.delete();
    throw new Error('Thickening failed on this object. Try a smaller amount.');
  }
  return grown;
}

export type ShapeOpKind = 'hollow' | 'fillet' | 'chamfer' | 'thicken';

/** Run one shape operation by name. */
export function applyShapeOp(kind: ShapeOpKind, solid: Manifold, amount: number, drain?: HollowOptions): Manifold {
  if (kind === 'hollow') return hollowManifold(solid, amount, drain);
  if (kind === 'thicken') return thickenManifold(solid, amount);
  if (kind === 'fillet') return filletManifold(solid, amount);
  return chamferManifold(solid, amount);
}
