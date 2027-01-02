// Object meshes of the 3D view: geometry, materials, transforms and paint overlays.
import * as THREE from 'three';
import type { Manifold } from 'manifold-3d';
import { manifoldPositions } from '../../core/stl';
import { viewMesh } from '../../core/viewMesh';
import { takeViewMesh } from '../mesh-client';
import { FEATURE_PAINT_COLORS, SUPPORT_PAINT_COLORS } from '../../core/paint';
import { SHAPE_DIMS, type ShapeKind } from '../scene';
import type { Vec3 } from '../../core/types';
import type { SceneObject } from '../store-types';
import type { MeshLookup } from './picking';
import { DEG2RAD, RAD2DEG, sameVec } from './math';
import type { ViewportState } from './types';

function geometryFromManifold(m: Manifold): THREE.BufferGeometry {
  const { positions, normals } = takeViewMesh(m) ?? viewMesh(manifoldPositions(m));
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return geometry;
}

/** Geometry of a Boolean operand or blocker shape. */
export function shapeGeometry(kind: ShapeKind): THREE.BufferGeometry {
  const d = SHAPE_DIMS[kind];
  switch (kind) {
    case 'box':
      return new THREE.BoxGeometry(d[0], d[1], d[2]);
    case 'cylinder':
      return new THREE.CylinderGeometry(d[0] / 2, d[0] / 2, d[2], 48).rotateX(Math.PI / 2);
    case 'sphere':
      return new THREE.SphereGeometry(d[0] / 2, 32, 20);
    case 'cone':
      return new THREE.CylinderGeometry(0.05, d[0] / 2, d[2], 48).rotateX(Math.PI / 2);
  }
}

interface MeshEntry {
  mesh: THREE.Mesh;
  manifold: Manifold;
  material: THREE.MeshStandardMaterial;
  paint?: SceneObject['paint'];
  supportPaint?: SceneObject['supportPaint'];
  seamPaint?: Float32Array;
  fuzzyPaint?: Float32Array;
  paintMeshes: THREE.Mesh[];
}

export interface HeldObjects {
  dragging: boolean;
  attached: THREE.Object3D | null;
  groupDragIds: ReadonlySet<string>;
}

export class ObjectMeshes {
  readonly group = new THREE.Group();
  private entries = new Map<string, MeshEntry>();
  /** Layer view clipping plane, applied to the models and their paint only (not tools, gizmo or shadows helpers). */
  private clipPlanes: THREE.Plane[] | null = null;
  readonly meshOf: MeshLookup = (id) => this.entries.get(id)?.mesh;

  mesh(id: string): THREE.Mesh | undefined {
    return this.entries.get(id)?.mesh;
  }

  /** Clip the model and paint materials at the layer view plane, or clear the clip. */
  setClipping(planes: THREE.Plane[] | null): void {
    this.clipPlanes = planes;
    for (const entry of this.entries.values()) {
      entry.material.clippingPlanes = planes;
      entry.material.clipShadows = planes !== null;
      entry.material.needsUpdate = true;
      for (const child of entry.paintMeshes) {
        const material = child.material as THREE.MeshStandardMaterial;
        material.clippingPlanes = planes;
        material.clipShadows = planes !== null;
        material.needsUpdate = true;
      }
    }
  }

  /** Add, update and remove the meshes of the store objects. */
  sync(state: ViewportState, held: HeldObjects): void {
    const seen = new Set<string>();
    for (const obj of state.objects) {
      seen.add(obj.id);
      let entry = this.entries.get(obj.id);
      if (!entry || entry.manifold !== obj.manifold) {
        const geometry = geometryFromManifold(obj.manifold);
        if (entry) {
          entry.mesh.geometry.dispose();
          entry.mesh.geometry = geometry;
          entry.manifold = obj.manifold;
        } else {
          const material = new THREE.MeshStandardMaterial({
            color: obj.color,
            roughness: 0.58,
            metalness: 0.08,
            emissive: new THREE.Color(obj.color),
            emissiveIntensity: 0,
            clippingPlanes: this.clipPlanes,
            clipShadows: this.clipPlanes !== null,
          });
          const mesh = new THREE.Mesh(geometry, material);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          mesh.userData.objectId = obj.id;
          this.group.add(mesh);
          entry = { mesh, manifold: obj.manifold, material, paintMeshes: [] };
          this.entries.set(obj.id, entry);
        }
      }
      entry.mesh.visible = obj.visible;
      entry.material.color.set(obj.color);
      // Support blockers show as a see-through box.
      const isBlocker = obj.blocker === true;
      entry.material.transparent = isBlocker;
      entry.material.opacity = isBlocker ? 0.35 : 1;
      entry.material.depthWrite = !isBlocker;
      const selected = state.selectedIds.includes(obj.id) || obj.id === state.selectedId;
      entry.material.emissive.set(obj.color);
      entry.material.emissiveIntensity = selected ? 0.22 : 0;
      this.syncPaint(entry, obj, selected);
      const isDragged = held.dragging && (held.attached === entry.mesh || held.groupDragIds.has(obj.id));
      if (!isDragged) {
        if (!sameVec([entry.mesh.position.x, entry.mesh.position.y, entry.mesh.position.z], obj.position)) {
          entry.mesh.position.set(obj.position[0], obj.position[1], obj.position[2]);
        }
        const rot: Vec3 = [entry.mesh.rotation.x * RAD2DEG, entry.mesh.rotation.y * RAD2DEG, entry.mesh.rotation.z * RAD2DEG];
        if (!sameVec(rot, obj.rotation, 1e-4)) {
          entry.mesh.rotation.set(obj.rotation[0] * DEG2RAD, obj.rotation[1] * DEG2RAD, obj.rotation[2] * DEG2RAD, 'XYZ');
        }
        const sc: Vec3 = [entry.mesh.scale.x, entry.mesh.scale.y, entry.mesh.scale.z];
        if (!sameVec(sc, obj.scale)) entry.mesh.scale.set(obj.scale[0], obj.scale[1], obj.scale[2]);
      }
    }
    for (const [id, entry] of [...this.entries]) {
      if (!seen.has(id)) {
        this.group.remove(entry.mesh);
        for (const child of entry.paintMeshes) {
          child.geometry.dispose();
          (child.material as THREE.Material).dispose();
        }
        entry.mesh.geometry.dispose();
        entry.material.dispose();
        this.entries.delete(id);
      }
    }
  }

  /** Paint and support paint areas are child meshes of the object, drawn a little in front of its surface. */
  private syncPaint(entry: MeshEntry, obj: SceneObject, selected: boolean): void {
    if (
      entry.paint !== obj.paint ||
      entry.supportPaint !== obj.supportPaint ||
      entry.seamPaint !== obj.seamPaint ||
      entry.fuzzyPaint !== obj.fuzzyPaint
    ) {
      for (const child of entry.paintMeshes) {
        entry.mesh.remove(child);
        child.geometry.dispose();
        (child.material as THREE.Material).dispose();
      }
      entry.paintMeshes = [];
      entry.paint = obj.paint;
      entry.supportPaint = obj.supportPaint;
      entry.seamPaint = obj.seamPaint;
      entry.fuzzyPaint = obj.fuzzyPaint;
      const overlays: { color: string; positions: Float32Array; layer: number }[] = [];
      for (const group of obj.paint ?? []) overlays.push({ color: group.color, positions: group.positions, layer: 2 });
      for (const group of obj.supportPaint ?? []) {
        overlays.push({
          color: SUPPORT_PAINT_COLORS[group.mode] ?? SUPPORT_PAINT_COLORS.enforce,
          positions: group.positions,
          layer: 3,
        });
      }
      if (obj.seamPaint?.length) overlays.push({ color: FEATURE_PAINT_COLORS.seam, positions: obj.seamPaint, layer: 4 });
      if (obj.fuzzyPaint?.length) overlays.push({ color: FEATURE_PAINT_COLORS.fuzzy, positions: obj.fuzzyPaint, layer: 5 });
      for (const group of overlays) {
        if (group.positions.length < 9) continue;
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(group.positions, 3));
        geometry.computeVertexNormals();
        const material = new THREE.MeshStandardMaterial({
          color: group.color,
          roughness: 0.58,
          metalness: 0.08,
          // Paint triangles keep their file winding, which a mesh repair may have flipped.
          side: THREE.DoubleSide,
          emissive: new THREE.Color(group.color),
          emissiveIntensity: 0,
          polygonOffset: true,
          polygonOffsetFactor: -group.layer,
          polygonOffsetUnits: -group.layer,
          clippingPlanes: this.clipPlanes,
          clipShadows: this.clipPlanes !== null,
        });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.renderOrder = group.layer === 3 ? 2 : 1;
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.raycast = () => {};
        entry.mesh.add(mesh);
        entry.paintMeshes.push(mesh);
      }
    }
    for (const child of entry.paintMeshes) {
      (child.material as THREE.MeshStandardMaterial).emissiveIntensity = selected ? 0.22 : 0;
      child.visible = obj.visible;
    }
  }

  dispose(): void {
    for (const entry of this.entries.values()) {
      for (const child of entry.paintMeshes) {
        child.geometry.dispose();
        (child.material as THREE.Material).dispose();
      }
      entry.mesh.geometry.dispose();
      entry.material.dispose();
    }
    this.entries.clear();
  }
}
