// Links between objects on the plate and their CAD history: placement, picking and exact STEP export.
import type { Manifold } from 'manifold-3d';
import { Matrix4, Triangle, Vector3 } from 'three';
import {
  edgeRef,
  faceRef,
  flatFaceAt,
  nearestPartEdge,
  sameEdge,
  toFrame,
  type CadPart,
  type EdgeRef,
  type FaceRef,
  type PartFace,
  type PartMesh,
} from '../core/cadPart';
import type { Pt2 } from '../core/sketch';
import { manifoldFromTriangles } from '../core/stl';
import type { Vec3 } from '../core/types';
import type { StepPart } from '../core/step';
import type { CadExportItem } from '../shared/api';
import { mat4For, worldManifold } from './scene';
import type { DirectSelection, SceneObject } from './store-types';

/** Faces and edges of built parts. The CAD engine can make them again, so projects do not save them. */
const meshes = new WeakMap<Manifold, PartMesh>();

/** True while the model still has the shape that its CAD history makes. */
export const cadIsCurrent = (o: SceneObject): boolean => !!o.cad && o.cadSolid === o.manifold;

function closedSolid(mesh: PartMesh): Manifold {
  const raw = manifoldFromTriangles(mesh.positions);
  if (!raw || raw.isEmpty()) throw new Error('The CAD engine made a shape that is not closed. Change the last step a little.');
  return raw;
}

/** Turn an engine result into a solid that stands on its own zero point. */
export function solidFromPart(mesh: PartMesh): { manifold: Manifold; origin: Vec3 } {
  const raw = closedSolid(mesh);
  const bb = raw.boundingBox();
  const origin: Vec3 = [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, bb.min[2]];
  const manifold = raw.translate([-origin[0], -origin[1], -origin[2]]);
  meshes.set(manifold, mesh);
  return { manifold, origin };
}

/** Faces and edges of a CAD object, built again after a project was opened. */
export async function partMeshOf(o: SceneObject): Promise<PartMesh> {
  const known = meshes.get(o.manifold);
  if (known) return known;
  const res = await window.api.buildCad(o.cad!.features);
  if (!res.ok) throw new Error(res.error);
  meshes.set(o.manifold, res.mesh);
  return res.mesh;
}

/** Matrix from part coordinates to plate coordinates. */
function partMatrix(o: SceneObject, origin = o.cad!.origin): Matrix4 {
  return mat4For(o).multiply(new Matrix4().makeTranslation(-origin[0], -origin[1], -origin[2]));
}

const lowest = (o: SceneObject) => worldManifold(o).boundingBox().min[2];

/** The object with a new shape. Its part zero point stays where it is, and a model on the bed stays on the bed. */
export function withPart(o: SceneObject, part: CadPart, manifold: Manifold): SceneObject {
  const { base: _b, features: _f, featureOrigin: _o, paint: _p, supportPaint: _sp, seamPaint: _s, fuzzyPaint: _fz, ...rest } = o;
  const next: SceneObject = { ...rest, manifold, cad: part, cadSolid: manifold };
  if (cadIsCurrent(o)) {
    const p = new Vector3(...part.origin).applyMatrix4(partMatrix(o));
    next.position = [p.x, p.y, p.z];
  } else {
    // The model was changed outside the history, so only its place on the plate is known.
    const [was, is] = [worldManifold(o).boundingBox(), worldManifold(next).boundingBox()];
    next.position = [0, 1, 2].map((k) =>
      k === 2 ? next.position[2] + was.min[2] - is.min[2] : next.position[k] + (was.min[k] + was.max[k] - is.min[k] - is.max[k]) / 2,
    ) as Vec3;
  }
  if (Math.abs(lowest(o)) < 0.01) next.position[2] -= lowest(next);
  return next;
}

/** The flat part face under a picked face, with the picked point in part coordinates. */
export function pickedFace(o: SceneObject, mesh: PartMesh, sel: DirectSelection | null): { face: PartFace; point: Vec3 } | null {
  if (sel?.kind !== 'face' || sel.objectId !== o.id) return null;
  const m = partMatrix(o);
  const p = new Vector3(...sel.point).applyMatrix4(m.clone().invert());
  // Normals turn with the transpose of the matrix when they go from the plate to the part.
  const n = new Vector3(...sel.normal).applyMatrix4(m.clone().setPosition(0, 0, 0).transpose()).normalize();
  const point: Vec3 = [p.x, p.y, p.z];
  const face = flatFaceAt(mesh, point, [n.x, n.y, n.z]);
  return face ? { face, point } : null;
}

/** The round part face at a place on the plate, or null for any other face. */
export async function roundFaceAt(
  o: SceneObject,
  point: Vec3,
): Promise<{ face: FaceRef; faceTriangles: Float32Array; radius: number } | null> {
  const mesh = await partMeshOf(o);
  const m = partMatrix(o);
  const p = new Vector3(...point).applyMatrix4(m.clone().invert());
  const [t, near] = [new Triangle(), new Vector3()];
  const load = (i: number) => [t.a, t.b, t.c].forEach((v, k) => v.fromArray(mesh.positions, i * 9 + k * 3));
  let best = -1;
  let limit = 0.1;
  mesh.triFace.forEach((f, i) => {
    load(i);
    const d = t.closestPointToPoint(p, near).distanceTo(p);
    if (d < limit) [limit, best] = [d, f];
  });
  const face = mesh.faces[best];
  if (face?.type !== 'CYLINDRE') return null;
  const out: number[] = [];
  mesh.triFace.forEach((f, i) => {
    if (f !== best) return;
    load(i);
    for (const v of [t.a, t.b, t.c]) out.push(...v.applyMatrix4(m).toArray());
  });
  return { face: faceRef(face), faceTriangles: new Float32Array(out), radius: face.radius ?? 0 };
}

const evenScale = ({ scale: [x, y, z] }: SceneObject) => x > 0 && Math.abs(x - y) < 1e-9 && Math.abs(x - z) < 1e-9;

/** Place of another CAD part in the coordinates of this one: 16 numbers, column by column. */
export function placeInPart(o: SceneObject, other: SceneObject): number[] {
  if (!evenScale(o) || !evenScale(other))
    throw new Error('A part that is stretched in one direction cannot be combined. Reset its size first.');
  return [...partMatrix(o).invert().multiply(partMatrix(other)).elements];
}

/** Part edges under the picked edges. One round edge is picked as many short lines. */
export function pickedEdges(o: SceneObject, mesh: PartMesh, sel: DirectSelection | null): EdgeRef[] {
  if (sel?.kind !== 'edge' || sel.objectId !== o.id) return [];
  const back = partMatrix(o).invert();
  const out: EdgeRef[] = [];
  for (const e of sel.edges) {
    const p = new Vector3(...e.a)
      .add(new Vector3(...e.b))
      .multiplyScalar(0.5)
      .applyMatrix4(back);
    const found = nearestPartEdge(mesh, [p.x, p.y, p.z], 0.3);
    if (found && !out.some((x) => sameEdge(x, found))) out.push(edgeRef(found));
  }
  return out;
}

/** Edges around a face, as lines in the frame of the face. */
export function faceOutline(mesh: PartMesh, face: PartFace): Pt2[][] {
  const { frame } = face;
  if (!frame) return [];
  const flat = (p: Vec3) => Math.abs([0, 1, 2].reduce((d, k) => d + (p[k] - frame.o[k]) * frame.n[k], 0)) < 1e-3;
  return mesh.edges
    .filter((e) => (e.a === face.face || e.b === face.face) && e.line.every(flat))
    .map((e) => e.line.map((p) => toFrame(frame, p)));
}

/** STEP item with true curves, or null when the model no longer is an exact CAD shape. */
export function exactStepItem(o: SceneObject): CadExportItem | null {
  if (!cadIsCurrent(o) || !evenScale(o)) return null;
  return { name: o.name, color: o.color, features: o.cad!.features, matrix: [...partMatrix(o).elements] };
}

const sizeBox = (p: Float32Array): number[] => {
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i++) {
    box[i % 3] = Math.min(box[i % 3], p[i]);
    box[3 + (i % 3)] = Math.max(box[3 + (i % 3)], p[i]);
  }
  return box;
};

/**
 * Exact solids for the parts of a STEP file, in the same order. The two readers can sort parts differently, so
 * parts are matched by their size and place. A part without a match keeps its triangles only.
 */
export async function exactParts(
  parts: StepPart[],
  data: Uint8Array,
  source: string,
): Promise<({ manifold: Manifold; cad: CadPart } | undefined)[]> {
  // Without the engine the parts still come in, as plain triangles.
  const free = ((await window.api.importCad(data)).parts ?? []).map((p) => ({ ...p, box: sizeBox(p.mesh.positions) }));
  return parts.map((part) => {
    const box = sizeBox(part.positions);
    const limit = 0.05 + 0.02 * Math.max(box[3] - box[0], box[4] - box[1], box[5] - box[2]);
    const at = free.findIndex((f) => f.box.every((v, k) => Math.abs(v - box[k]) < limit));
    if (at < 0) return undefined;
    const [{ brep, mesh }] = free.splice(at, 1);
    try {
      const manifold = closedSolid(mesh);
      meshes.set(manifold, mesh);
      return { manifold, cad: { features: [{ id: 'f1', kind: 'import', brep, source }], origin: [0, 0, 0] } };
    } catch {
      return undefined;
    }
  });
}

/** Connect an object to the CAD part it was made from. Its solid was moved to stand on its own zero point. */
export function linkPart(o: SceneObject, part: CadPart, before: Manifold): void {
  const [was, is] = [before.boundingBox().min, o.manifold.boundingBox().min];
  o.cad = { ...part, origin: [0, 1, 2].map((k) => part.origin[k] + was[k] - is[k]) as Vec3 };
  o.cadSolid = o.manifold;
  const mesh = meshes.get(before);
  if (mesh) meshes.set(o.manifold, mesh);
}
