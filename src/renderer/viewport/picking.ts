// Pointer picking in the 3D view: paint faces, Face & edge, lay flat, measure/sketch and selection.
import * as THREE from 'three';
import { coplanarFace, triangleKey } from '../../core/paint';
import type { Vec3 } from '../../core/types';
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

/** Raycast under the cursor and return the flat face around the hit triangle for the paint tool. */
export function paintPick(
  raycaster: THREE.Raycaster,
  objects: SceneObject[],
  meshOf: MeshLookup,
  color: string,
  erase: boolean,
): PaintHit | null {
  const hit = raycaster.intersectObjects(visibleMeshes(objects, meshOf, false), false)[0];
  if (!hit || hit.faceIndex == null) return null;
  const mesh = hit.object as THREE.Mesh;
  const pos = mesh.geometry.getAttribute('position');
  const f = hit.faceIndex;
  if (!pos || f * 3 + 2 >= pos.count) return null;
  const faces = coplanarFace(pos.array as ArrayLike<number>, f);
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
