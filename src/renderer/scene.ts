// Scene helpers: shape primitives, plate transforms and object construction.
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import type { Manifold, Mat4 } from 'manifold-3d';
import { getKernel } from '../core/kernel';
import { findSharpEdges, trianglesOfManifold, type SharpEdge } from '../core/direct';
import type { Vec3 } from '../core/types';
import { triangleKey } from '../core/paint';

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
  const q = new Quaternion().setFromEuler(new Euler(object.rotation[0] * DEG, object.rotation[1] * DEG, object.rotation[2] * DEG, 'XYZ'));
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
function trianglesToWorld(groups: { positions: Float32Array }[] | undefined, m: ReturnType<typeof mat4For>): Float32Array[] {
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

/** Seam paint triangles of an object, moved into plate coordinates. */
export function worldSeamPaint(obj: { seamPaint?: Float32Array; position: Vec3; rotation: Vec3; scale: Vec3 }): Float32Array | undefined {
  if (!obj.seamPaint || obj.seamPaint.length < 9) return undefined;
  return trianglesToWorld([{ positions: obj.seamPaint }], mat4For(obj))[0];
}

/** Fuzzy skin paint triangles of an object, moved into plate coordinates. */
export function worldFuzzyPaint(obj: { fuzzyPaint?: Float32Array; position: Vec3; rotation: Vec3; scale: Vec3 }): Float32Array | undefined {
  if (!obj.fuzzyPaint || obj.fuzzyPaint.length < 9) return undefined;
  return trianglesToWorld([{ positions: obj.fuzzyPaint }], mat4For(obj))[0];
}

/** All world-space paint of an object, for carrying paint to cut pieces. */
export interface WorldPaintData {
  paint: { color: string; positions: Float32Array }[];
  supportPaint: { mode: 'enforce' | 'block'; positions: Float32Array }[];
  seamPaint?: Float32Array;
  fuzzyPaint?: Float32Array;
}

export function worldPaintData(obj: {
  paint?: { color: string; positions: Float32Array }[];
  supportPaint?: { mode: 'enforce' | 'block'; positions: Float32Array }[];
  seamPaint?: Float32Array;
  fuzzyPaint?: Float32Array;
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
}): WorldPaintData {
  const seam = worldSeamPaint(obj);
  const fuzzy = worldFuzzyPaint(obj);
  return {
    paint: worldPaint(obj),
    supportPaint: worldSupportPaint(obj),
    ...(seam ? { seamPaint: seam } : {}),
    ...(fuzzy ? { fuzzyPaint: fuzzy } : {}),
  };
}

/**
 * Copy the world-space paint that falls on a freshly cut piece onto the piece, in its local space.
 * Call this right after objectFromWorld, before the piece is moved or turned.
 */
export function transferPaintFromWorld(
  piece: {
    manifold: Manifold;
    position: Vec3;
    rotation: Vec3;
    scale: Vec3;
    paint?: { color: string; positions: Float32Array }[];
    supportPaint?: { mode: 'enforce' | 'block'; positions: Float32Array }[];
    seamPaint?: Float32Array;
    fuzzyPaint?: Float32Array;
  },
  src: WorldPaintData,
): void {
  const hasAny =
    src.paint.length > 0 || src.supportPaint.length > 0 || (src.seamPaint?.length ?? 0) > 0 || (src.fuzzyPaint?.length ?? 0) > 0;
  if (!hasAny) return;
  // The piece is new (no rotation or scale yet), so world = local + position.
  const wt = worldTrianglePositions(piece);
  const [cx, cy, cz] = piece.position;

  /** True when point p is inside triangle abc (same plane, within tolerance). */
  const inTri = (p: [number, number, number], o: number, s: Float32Array): boolean => {
    const ax = s[o],
      ay = s[o + 1],
      az = s[o + 2];
    const bx = s[o + 3],
      by = s[o + 4],
      bz = s[o + 5];
    const cxx = s[o + 6],
      cyy = s[o + 7],
      czz = s[o + 8];
    const v0x = bx - ax,
      v0y = by - ay,
      v0z = bz - az;
    const v1x = cxx - ax,
      v1y = cyy - ay,
      v1z = czz - az;
    const nx = v0y * v1z - v0z * v1y;
    const ny = v0z * v1x - v0x * v1z;
    const nz = v0x * v1y - v0y * v1x;
    const nl = Math.hypot(nx, ny, nz);
    if (nl < 1e-9) return false;
    const v2x = p[0] - ax,
      v2y = p[1] - ay,
      v2z = p[2] - az;
    if (Math.abs(v2x * nx + v2y * ny + v2z * nz) / nl > 0.05) return false;
    const d00 = v0x * v0x + v0y * v0y + v0z * v0z;
    const d01 = v0x * v1x + v0y * v1y + v0z * v1z;
    const d11 = v1x * v1x + v1y * v1y + v1z * v1z;
    const d20 = v2x * v0x + v2y * v0y + v2z * v0z;
    const d21 = v2x * v1x + v2y * v1y + v2z * v1z;
    const den = d00 * d11 - d01 * d01;
    if (Math.abs(den) < 1e-12) return false;
    const u = (d11 * d20 - d01 * d21) / den;
    const v = (d00 * d21 - d01 * d20) / den;
    return u >= -1e-5 && v >= -1e-5 && u + v <= 1 + 1e-5;
  };

  /** Triangle corners (9 numbers) of one world triangle, moved back to piece-local space. */
  const emit = (out: number[], t: number): void => {
    for (let n = 0; n < 9; n += 3) {
      out.push(wt[t + n] - cx, wt[t + n + 1] - cy, wt[t + n + 2] - cz);
    }
  };

  /**
   * World triangles of a painted group that are on this piece. A triangle that keeps its exact
   * shape (same vertices) is found by key. A triangle cut into new shapes (by a plane cut) is found
   * when the new triangle's centre lies on the painted face.
   */
  const localPart = (positions: Float32Array): Float32Array => {
    const sourceKeys = new Set<string>();
    const targetKeys = new Set<string>();
    for (let t = 0; t + 8 < wt.length; t += 9) targetKeys.add(triangleKey(wt, t));
    const boxes: { o: number; minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number }[] = [];
    for (let o = 0; o + 8 < positions.length; o += 9) {
      sourceKeys.add(triangleKey(positions, o));
      const xs = [positions[o], positions[o + 3], positions[o + 6]];
      const ys = [positions[o + 1], positions[o + 4], positions[o + 7]];
      const zs = [positions[o + 2], positions[o + 5], positions[o + 8]];
      boxes.push({
        o,
        minX: Math.min(...xs),
        maxX: Math.max(...xs),
        minY: Math.min(...ys),
        maxY: Math.max(...ys),
        minZ: Math.min(...zs),
        maxZ: Math.max(...zs),
      });
    }
    if (boxes.length === 0) return new Float32Array(0);
    const out: number[] = [];
    // Exact triangles: keep the painted triangle as it is (same vertices, same order).
    for (const b of boxes) {
      if (!targetKeys.has(triangleKey(positions, b.o))) continue;
      for (let n = 0; n < 9; n += 3) {
        out.push(positions[b.o + n] - cx, positions[b.o + n + 1] - cy, positions[b.o + n + 2] - cz);
      }
    }
    // New triangles from a cut or split: paint the new triangle when its centre lies on the painted face.
    for (let t = 0; t + 8 < wt.length; t += 9) {
      if (sourceKeys.has(triangleKey(wt, t))) continue;
      const px = (wt[t] + wt[t + 3] + wt[t + 6]) / 3;
      const py = (wt[t + 1] + wt[t + 4] + wt[t + 7]) / 3;
      const pz = (wt[t + 2] + wt[t + 5] + wt[t + 8]) / 3;
      for (const b of boxes) {
        if (
          px < b.minX - 1e-4 ||
          px > b.maxX + 1e-4 ||
          py < b.minY - 1e-4 ||
          py > b.maxY + 1e-4 ||
          pz < b.minZ - 1e-4 ||
          pz > b.maxZ + 1e-4
        )
          continue;
        if (inTri([px, py, pz], b.o, positions)) {
          emit(out, t);
          break;
        }
      }
    }
    return Float32Array.from(out);
  };
  const paint = src.paint.map((g) => ({ color: g.color, positions: localPart(g.positions) })).filter((g) => g.positions.length > 0);
  if (paint.length) piece.paint = paint;
  const supportPaint = src.supportPaint
    .map((g) => ({ mode: g.mode, positions: localPart(g.positions) }))
    .filter((g) => g.positions.length > 0);
  if (supportPaint.length) piece.supportPaint = supportPaint;
  if (src.seamPaint?.length) {
    const seam = localPart(src.seamPaint);
    if (seam.length) piece.seamPaint = seam;
  }
  if (src.fuzzyPaint?.length) {
    const fuzzy = localPart(src.fuzzyPaint);
    if (fuzzy.length) piece.fuzzyPaint = fuzzy;
  }
}

/**
 * All triangles of an object in plate (world) coordinates, 9 numbers per triangle,
 * in the same triangle order as the 3D view mesh.
 */
export function worldTrianglePositions(obj: { manifold: Manifold; position: Vec3; rotation: Vec3; scale: Vec3 }): Float32Array {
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

/**
 * Fast box around the transformed local box of an object. It can be larger than a turned solid;
 * use worldManifold(obj).boundingBox() when the exact box is needed.
 */
export function worldBox(obj: { manifold: Manifold; position: Vec3; rotation: Vec3; scale: Vec3 }): { min: Vec3; max: Vec3 } {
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
  return { min, max };
}

/** Bounding-box size of an object in plate coordinates (after its position, rotation and scale). */
export function worldDims(obj: { manifold: Manifold; position: Vec3; rotation: Vec3; scale: Vec3 }): Vec3 {
  const { min, max } = worldBox(obj);
  return [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
}

/** Highest point of an object in plate coordinates (after its position, rotation and scale). */
export function worldTop(obj: { manifold: Manifold; position: Vec3; rotation: Vec3; scale: Vec3 }): number {
  return worldBox(obj).max[2];
}

/** Cut height of the Checks layer view, clamped to the height of the visible models. */
export function layerViewCut(
  objects: (PlateObject & { blocker?: boolean; negative?: boolean; modifier?: boolean })[],
  layerHeightInput: number,
  checkLayer: number | null,
): { layer: number; layerCount: number; layerZ: number } {
  const layerHeight = Math.max(0.02, layerHeightInput);
  let top = 0;
  for (const o of objects) {
    if (!o.visible || o.blocker || o.negative || o.modifier) continue;
    top = Math.max(top, worldTop(o));
  }
  const layerCount = Math.max(1, Math.ceil((top - 1e-6) / layerHeight));
  const layer = checkLayer === null ? 0 : Math.min(checkLayer, layerCount);
  return { layer, layerCount, layerZ: layer * layerHeight };
}
