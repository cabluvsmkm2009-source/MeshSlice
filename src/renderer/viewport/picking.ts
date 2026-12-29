// Pointer picking in the 3D view: paint faces, Face & edge, lay flat, measure/sketch and selection.
import * as THREE from 'three';
import { brushTriangles, coplanarFace, triangleKey } from '../../core/paint';
import type { Vec3 } from '../../core/types';
import type { SharpEdge } from '../../core/direct';
import type { SceneObject } from '../store-types';
import { sharpEdgesForObject } from '../scene';
import { nearSharpEdgeOnScreen } from './directPick';

export type MeshLookup = (id: string) => THREE.Mesh | undefined;

/** Point the raycaster from the camera through a pointer position in canvas pixels. */
export function aimRay(
  raycaster: THREE.Raycaster,
  camera: THREE.Camera,
  rect: DOMRect,
  clientX: number,
  clientY: number,
): void {
  const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
  const ny = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(new THREE.Vector2(nx, ny), camera);
}

function visibleMeshes(objects: SceneObject[], meshOf: MeshLookup, includeBlockers: boolean): THREE.Object3D[] {
  const targets: THREE.Object3D[] = [];
  for (const obj of objects) {
    if (!obj.visible) continue;
    if (!includeBlockers && obj.blocker) continue;
    const mesh = meshOf(obj.id);
    if (mesh?.visible) targets.push(mesh);
  }
  return targets;
}

export interface PaintHit {
  id: string;
  tris: Float32Array;
  /** Stroke key: the same face and color in one stroke paints once. */
  key: string;
}

/**
 * Raycast under the cursor for the paint tool. With radius > 0 (mm) the brush paints every
 * triangle near the hit point. With radius 0 it paints the whole flat face around the hit.
 */
export function paintPick(
  raycaster: THREE.Raycaster,
  objects: SceneObject[],
  meshOf: MeshLookup,
  color: string,
  erase: boolean,
  radius = 0,
): PaintHit | null {
  const hit = raycaster.intersectObjects(visibleMeshes(objects, meshOf, false), false)[0];
  if (!hit || hit.faceIndex == null) return null;
  const mesh = hit.object as THREE.Mesh;
  const pos = mesh.geometry.getAttribute('position');
  const f = hit.faceIndex;
  if (!pos || f * 3 + 2 >= pos.count) return null;
  let faces: Float32Array[];
  if (radius > 0) {
    // Move the hit point into the mesh's local space; the mesh is in local coordinates.
    const local = mesh.worldToLocal(hit.point.clone());
    const scale = mesh.getWorldScale(new THREE.Vector3());
    const avgScale = Math.max(0.01, (Math.abs(scale.x) + Math.abs(scale.y) + Math.abs(scale.z)) / 3);
    faces = brushTriangles(pos.array as ArrayLike<number>, [local.x, local.y, local.z], radius / avgScale);
    if (faces.length === 0) {
      const one = new Float32Array(9);
      for (let j = 0; j < 9; j++) one[j] = pos.array[f * 9 + j];
      faces = [one];
    }
  } else {
    faces = coplanarFace(pos.array as ArrayLike<number>, f);
  }
  if (faces.length === 0) return null;
  const id = String(mesh.userData.objectId);
  const key = `${id}|${color}|${erase ? 1 : 0}|${faces.map((t) => triangleKey(t)).sort().join(';')}`;
  const tris = new Float32Array(faces.length * 9);
  faces.forEach((t, i) => tris.set(t, i * 9));
  return { id, tris, key };
}

export interface DirectPickResult {
  objectId: string | null;
  faceIndex: number;
  point: Vec3;
  nearEdge: boolean;
}

/** Pick a face or edge of a model for the Face & edge tool. Null = nothing to send. */
export function directPickAt(
  raycaster: THREE.Raycaster,
  objects: SceneObject[],
  meshOf: MeshLookup,
  camera: THREE.Camera,
  rect: DOMRect,
  clientX: number,
  clientY: number,
  angleDeg = 36,
): DirectPickResult | null {
  const hit = raycaster.intersectObjects(visibleMeshes(objects, meshOf, false), false)[0];
  if (!hit || hit.faceIndex == null) return { objectId: null, faceIndex: -1, point: [0, 0, 0], nearEdge: false };
  const objId = String(hit.object.userData.objectId);
  const obj = objects.find((o) => o.id === objId);
  if (!obj) return null;
  const edges = sharpEdgesForObject(obj, angleDeg);
  const nearEdge = nearSharpEdgeOnScreen(edges, camera, rect, clientX, clientY, hit.point);
  return {
    objectId: objId,
    faceIndex: hit.faceIndex,
    point: [hit.point.x, hit.point.y, hit.point.z],
    nearEdge,
  };
}

/** Face normal in world space under the cursor for the lay flat tool. */
export function layFlatPick(
  raycaster: THREE.Raycaster,
  objects: SceneObject[],
  meshOf: MeshLookup,
): { id: string; normal: Vec3 } | null {
  const hit = raycaster.intersectObjects(visibleMeshes(objects, meshOf, false), false)[0];
  if (!hit || !hit.face) return null;
  hit.object.updateMatrixWorld();
  const normal = hit.face.normal
    .clone()
    .applyMatrix3(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld))
    .normalize();
  return { id: String(hit.object.userData.objectId), normal: [normal.x, normal.y, normal.z] };
}

/** Point for the measure or sketch tool: the model when useModel is true, else the bed plane. */
export function pointerPoint(
  raycaster: THREE.Raycaster,
  objects: SceneObject[],
  meshOf: MeshLookup,
  bedX: number,
  bedY: number,
  useModel: boolean,
): Vec3 | null {
  if (useModel) {
    const hit = raycaster.intersectObjects(visibleMeshes(objects, meshOf, false), false)[0];
    if (hit) return [hit.point.x, hit.point.y, hit.point.z];
  }
  const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  const out = new THREE.Vector3();
  if (
    raycaster.ray.intersectPlane(plane, out) &&
    out.x >= -1e-6 && out.x <= bedX + 1e-6 &&
    out.y >= -1e-6 && out.y <= bedY + 1e-6
  ) {
    return [out.x, out.y, out.z];
  }
  return null;
}

/** Object id under the cursor for a plain selection click; null = empty bed. */
export function selectPick(raycaster: THREE.Raycaster, objects: SceneObject[], meshOf: MeshLookup): string | null {
  const hits = raycaster.intersectObjects(visibleMeshes(objects, meshOf, true), false);
  return hits.length ? (hits[0].object.userData.objectId as string) : null;
}

/** Screen rectangle in client pixels, left/top smaller than right/bottom. */
export interface ScreenRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function projectPoint(
  p: THREE.Vector3,
  camera: THREE.Camera,
  viewRect: DOMRect,
): [number, number] | null {
  const e = camera.matrixWorldInverse.elements;
  const depth = e[2] * p.x + e[6] * p.y + e[10] * p.z + e[14];
  if (depth >= 0) return null;
  const v = p.clone().project(camera);
  return [viewRect.left + (v.x * 0.5 + 0.5) * viewRect.width, viewRect.top + (-v.y * 0.5 + 0.5) * viewRect.height];
}

function inRect(x: number, y: number, r: ScreenRect): boolean {
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
}

function segmentHitsRect(a: [number, number], b: [number, number], r: ScreenRect): boolean {
  if (inRect(a[0], a[1], r) || inRect(b[0], b[1], r)) return true;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-9) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  return clip(-dx, a[0] - r.left) && clip(dx, r.right - a[0]) && clip(-dy, a[1] - r.top) && clip(dy, r.bottom - a[1]);
}

/** Visible object ids whose on-screen bounds touch the drag rectangle. */
export function selectObjectsInRect(
  objects: SceneObject[],
  meshOf: MeshLookup,
  camera: THREE.Camera,
  viewRect: DOMRect,
  box: ScreenRect,
): string[] {
  camera.updateMatrixWorld();
  camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
  const out: string[] = [];
  const p = new THREE.Vector3();
  for (const obj of objects) {
    if (!obj.visible) continue;
    const mesh = meshOf(obj.id);
    if (!mesh?.visible) continue;
    mesh.updateWorldMatrix(true, false);
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const bb = mesh.geometry.boundingBox;
    if (!bb) continue;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let any = false;
    for (const x of [bb.min.x, bb.max.x]) {
      for (const y of [bb.min.y, bb.max.y]) {
        for (const z of [bb.min.z, bb.max.z]) {
          p.set(x, y, z).applyMatrix4(mesh.matrixWorld);
          const s = projectPoint(p, camera, viewRect);
          if (!s) continue;
          any = true;
          if (s[0] < minX) minX = s[0];
          if (s[0] > maxX) maxX = s[0];
          if (s[1] < minY) minY = s[1];
          if (s[1] > maxY) maxY = s[1];
        }
      }
    }
    if (any && minX <= box.right && maxX >= box.left && minY <= box.bottom && maxY >= box.top) out.push(obj.id);
  }
  return out;
}

/** Front-facing triangles of each visible model whose on-screen triangle touches the drag rectangle. */
export function facesInRect(
  objects: SceneObject[],
  meshOf: MeshLookup,
  camera: THREE.Camera,
  viewRect: DOMRect,
  box: ScreenRect,
): { objectId: string; faceIndices: number[] }[] {
  camera.updateMatrixWorld();
  camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
  const out: { objectId: string; faceIndices: number[] }[] = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const n = new THREE.Vector3();
  const mid = new THREE.Vector3();
  for (const obj of objects) {
    if (!obj.visible || obj.blocker) continue;
    const mesh = meshOf(obj.id);
    if (!mesh?.visible) continue;
    mesh.updateWorldMatrix(true, false);
    const pos = mesh.geometry.getAttribute('position');
    if (!pos) continue;
    const index = mesh.geometry.getIndex();
    const triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
    const faceIndices: number[] = [];
    for (let f = 0; f < triCount; f++) {
      const i0 = index ? index.getX(f * 3) : f * 3;
      const i1 = index ? index.getX(f * 3 + 1) : f * 3 + 1;
      const i2 = index ? index.getX(f * 3 + 2) : f * 3 + 2;
      a.fromBufferAttribute(pos, i0).applyMatrix4(mesh.matrixWorld);
      b.fromBufferAttribute(pos, i1).applyMatrix4(mesh.matrixWorld);
      c.fromBufferAttribute(pos, i2).applyMatrix4(mesh.matrixWorld);
      e1.copy(b).sub(a);
      e2.copy(c).sub(a);
      n.copy(e1).cross(e2);
      if (n.lengthSq() < 1e-12) continue;
      mid.copy(a).add(b).add(c).multiplyScalar(1 / 3);
      // Back faces do not take part: a box over the front of a model must not pick its hidden back.
      if (n.dot(mid.clone().sub(camera.position).multiplyScalar(-1)) <= 0) continue;
      const pa = projectPoint(a, camera, viewRect);
      const pb = projectPoint(b, camera, viewRect);
      const pc = projectPoint(c, camera, viewRect);
      const pm = projectPoint(mid, camera, viewRect);
      const hit =
        (pa && inRect(pa[0], pa[1], box)) ||
        (pb && inRect(pb[0], pb[1], box)) ||
        (pc && inRect(pc[0], pc[1], box)) ||
        (pm && inRect(pm[0], pm[1], box));
      if (hit) faceIndices.push(f);
    }
    if (faceIndices.length > 0) out.push({ objectId: obj.id, faceIndices });
  }
  return out;
}

/** Sharp edges of each visible model whose on-screen line crosses the drag rectangle. */
export function edgesInRect(
  objects: SceneObject[],
  meshOf: MeshLookup,
  camera: THREE.Camera,
  viewRect: DOMRect,
  box: ScreenRect,
  angleDeg = 36,
): { objectId: string; edges: SharpEdge[] }[] {
  camera.updateMatrixWorld();
  camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
  const out: { objectId: string; edges: SharpEdge[] }[] = [];
  for (const obj of objects) {
    if (!obj.visible || obj.blocker) continue;
    const mesh = meshOf(obj.id);
    if (!mesh?.visible) continue;
    const picked: SharpEdge[] = [];
    for (const edge of sharpEdgesForObject(obj, angleDeg)) {
      // Inner edges cannot be chamfered or rounded, so a box drag picks outer edges only.
      if (!edge.convex) continue;
      const pa = projectPoint(new THREE.Vector3(edge.a[0], edge.a[1], edge.a[2]), camera, viewRect);
      const pb = projectPoint(new THREE.Vector3(edge.b[0], edge.b[1], edge.b[2]), camera, viewRect);
      if (!pa || !pb) continue;
      if (segmentHitsRect(pa, pb, box)) picked.push(edge);
    }
    if (picked.length > 0) out.push({ objectId: obj.id, edges: picked });
  }
  return out;
}
