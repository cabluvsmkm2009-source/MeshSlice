// Scene helpers: shape primitives, plate transforms and object construction.
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import type { Manifold, Mat4 } from 'manifold-3d';
import { getKernel } from '../core/kernel';
import { findSharpEdges, trianglesOfManifold, type SharpEdge } from '../core/direct';
import type { Vec3 } from '../core/types';

export type ShapeKind = 'box' | 'cylinder' | 'sphere' | 'cone';

export interface PlateObject {
  id: string;
  name: string;
  color: string;
  manifold: Manifold;
  position: Vec3;
  rotation: Vec3; // degrees, XYZ
  scale: Vec3;
  visible: boolean;
}

export const SHAPE_DIMS: Record<ShapeKind, Vec3> = {
  box: [30, 30, 30],
  cylinder: [24, 24, 30],
  sphere: [30, 30, 30],
  cone: [24, 24, 30],
};

export const SHAPE_LABELS: Record<ShapeKind, string> = {
  box: 'Box',
  cylinder: 'Cylinder',
  sphere: 'Sphere',
  cone: 'Cone',
};

const DEG = Math.PI / 180;

export function mat4For(object: { position: Vec3; rotation: Vec3; scale: Vec3 }): Matrix4 {
  const q = new Quaternion().setFromEuler(
    new Euler(object.rotation[0] * DEG, object.rotation[1] * DEG, object.rotation[2] * DEG, 'XYZ'),
  );
  return new Matrix4().compose(
    new Vector3(object.position[0], object.position[1], object.position[2]),
    q,
    new Vector3(object.scale[0], object.scale[1], object.scale[2]),
  );
}

/** Geometry of the object in plate coordinates (transforms baked in). */
export function worldManifold(obj: { manifold: Manifold; position: Vec3; rotation: Vec3; scale: Vec3 }): Manifold {
  return obj.manifold.transform(Array.from(mat4For(obj).elements) as unknown as Mat4);
}

/** Move local triangle groups into plate coordinates with the object transform. */
function trianglesToWorld(
  groups: { positions: Float32Array }[] | undefined,
  m: ReturnType<typeof mat4For>,
): Float32Array[] {
  const v = new Vector3();
  const out: Float32Array[] = [];
  for (const g of groups ?? []) {
    if (g.positions.length < 9) continue;
    const positions = new Float32Array(g.positions.length);
    for (let i = 0; i + 2 < g.positions.length; i += 3) {
      v.set(g.positions[i], g.positions[i + 1], g.positions[i + 2]).applyMatrix4(m);
      positions[i] = v.x;
      positions[i + 1] = v.y;
      positions[i + 2] = v.z;
    }
    out.push(positions);
  }
  return out;
}

/** Support enforcer and blocker paint of an object, in plate coordinates. */
export function worldSupportPaint(obj: {
  supportPaint?: { mode: 'enforce' | 'block'; positions: Float32Array }[];
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
}): { mode: 'enforce' | 'block'; positions: Float32Array }[] {
  if (!obj.supportPaint?.length) return [];
  const out: { mode: 'enforce' | 'block'; positions: Float32Array }[] = [];
  const groups = trianglesToWorld(obj.supportPaint, mat4For(obj));
  obj.supportPaint.forEach((g, i) => {
    if (g.mode !== 'enforce' && g.mode !== 'block') return;
    const positions = groups[i];
    if (positions) out.push({ mode: g.mode, positions });
  });
  return out;
}

/**
 * Painted triangles of an object, moved into plate coordinates with the object transform.
 * Paint groups are in the object's local space, the same space as obj.manifold.
 */
export function worldPaint(obj: {
  paint?: { color: string; positions: Float32Array }[];
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
}): { color: string; positions: Float32Array }[] {
  if (!obj.paint?.length) return [];
  const m = mat4For(obj);
  const v = new Vector3();
  const out: { color: string; positions: Float32Array }[] = [];
  for (const g of obj.paint) {
    if (g.positions.length < 9) continue;
    const positions = new Float32Array(g.positions.length);
    for (let i = 0; i + 2 < g.positions.length; i += 3) {
      v.set(g.positions[i], g.positions[i + 1], g.positions[i + 2]).applyMatrix4(m);
      positions[i] = v.x;
      positions[i + 1] = v.y;
      positions[i + 2] = v.z;
    }
    out.push({ color: g.color, positions });
  }
  return out;
}

/**
 * All triangles of an object in plate (world) coordinates, 9 numbers per triangle,
 * in the same triangle order as the 3D view mesh.
 */
export function worldTrianglePositions(obj: {
  manifold: Manifold;
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
}): Float32Array {
  const tris = trianglesOfManifold(obj.manifold);
  const m = mat4For(obj);
  const v = new Vector3();
  for (let i = 0; i + 2 < tris.length; i += 3) {
    v.set(tris[i], tris[i + 1], tris[i + 2]).applyMatrix4(m);
    tris[i] = v.x;
    tris[i + 1] = v.y;
    tris[i + 2] = v.z;
  }
  return tris;
}

/**
 * Sharp edges of an object in plate coordinates. Cached per solid, transform and angle limit,
 * so the viewport hit test and the store pick share one scan per click.
 */
const sharpCache = new WeakMap<Manifold, Map<string, SharpEdge[]>>();

export function sharpEdgesForObject(
  obj: {
    manifold: Manifold;
    position: Vec3;
    rotation: Vec3;
    scale: Vec3;
  },
  minAngleDeg = 36,
): SharpEdge[] {
  const angle = Math.round(Math.min(89, Math.max(1, minAngleDeg)) * 10) / 10;
  const key = `${obj.position.join(',')}|${obj.rotation.join(',')}|${obj.scale.join(',')}|${angle}`;
  let byKey = sharpCache.get(obj.manifold);
  if (!byKey) {
    byKey = new Map<string, SharpEdge[]>();
    sharpCache.set(obj.manifold, byKey);
  }
  const hit = byKey.get(key);
  if (hit) return hit;
  const edges = findSharpEdges(worldTrianglePositions(obj), angle);
  if (byKey.size > 16) byKey.clear();
  byKey.set(key, edges);
  return edges;
}

export function basePrimitive(kind: ShapeKind): Manifold {
  const { Manifold } = getKernel();
  const d = SHAPE_DIMS[kind];
  switch (kind) {
    case 'box':
      return Manifold.cube(d, true);
    case 'cylinder':
      return Manifold.cylinder(d[2], d[0] / 2, d[0] / 2, 64, true);
    case 'sphere':
      return Manifold.sphere(d[0] / 2, 48);
    case 'cone':
      return Manifold.cylinder(d[2], d[0] / 2, 0.05, 64, true);
  }
}

/** Normalize a world-space solid into an object that stays in place on the plate. */
export function objectFromWorld(name: string, world: Manifold, color: string, id: string): PlateObject {
  const bb = world.boundingBox();
  const cx = (bb.min[0] + bb.max[0]) / 2;
  const cy = (bb.min[1] + bb.max[1]) / 2;
  const minZ = bb.min[2];
  const geom = world.translate([-cx, -cy, -minZ]);
  return {
    id,
    name,
    color,
    manifold: geom,
    position: [cx, cy, minZ],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    visible: true,
  };
}

export function formatDims(m: Manifold): string {
  const b = m.boundingBox();
  return `${(b.max[0] - b.min[0]).toFixed(1)} × ${(b.max[1] - b.min[1]).toFixed(1)} × ${(b.max[2] - b.min[2]).toFixed(1)} mm`;
}

/** Bounding-box size of an object in plate coordinates (after its position, rotation and scale). */
export function worldDims(obj: { manifold: Manifold; position: Vec3; rotation: Vec3; scale: Vec3 }): Vec3 {
  const bb = obj.manifold.boundingBox();
  const m = mat4For(obj);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  const v = new Vector3();
  for (const x of [bb.min[0], bb.max[0]]) {
    for (const y of [bb.min[1], bb.max[1]]) {
      for (const z of [bb.min[2], bb.max[2]]) {
        v.set(x, y, z).applyMatrix4(m);
        min[0] = Math.min(min[0], v.x);
        min[1] = Math.min(min[1], v.y);
        min[2] = Math.min(min[2], v.z);
        max[0] = Math.max(max[0], v.x);
        max[1] = Math.max(max[1], v.y);
        max[2] = Math.max(max[2], v.z);
      }
    }
  }
  return [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
}
