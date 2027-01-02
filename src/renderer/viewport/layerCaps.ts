// Cut caps for the Checks layer view: fill each model's cross-section at the cut height,
// so a cut model looks solid from above instead of hollow.
import * as THREE from 'three';
import type { Manifold } from 'manifold-3d';
import { crossSectionPolygons } from '../../core/crossSection';
import { worldManifold } from '../scene';
import type { SceneObject } from '../store-types';

/** The layer cut sits this far above the layer height, so a face exactly on the cut keeps all its pixels. */
export const CUT_EPSILON = 0.001;

type Pt = [number, number];

interface Outer {
  poly: Pt[];
  area: number;
  holes: Pt[][];
}

interface CapEntry {
  manifold: Manifold;
  cutZ: number;
  transform: string;
  mesh: THREE.Mesh | null;
  material: THREE.MeshStandardMaterial | null;
}

/** Signed area of a closed 2D outline: positive for an outer outline, negative for a hole. */
function signedArea(poly: Pt[]): number {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area / 2;
}

/** True when the point lies inside the polygon (ray casting; winding is not used). */
function insidePolygon(poly: Pt[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Flat fill of one object's cross-section at cutZ in world coordinates, or null when the cut misses it.
 * Outer outlines and their holes are triangulated into one geometry at the cut height.
 */
export function capGeometry(obj: SceneObject, cutZ: number): THREE.BufferGeometry | null {
  const world = worldManifold(obj);
  try {
    const bb = world.boundingBox();
    // A cut exactly on the top or bottom face has no cross-section to fill.
    if (cutZ <= bb.min[2] + 1e-4 || cutZ >= bb.max[2] - 1e-4) return null;
    const section = world.slice(cutZ);
    if (section.isEmpty()) {
      section.delete();
      return null;
    }
    let polygons: Pt[][];
    try {
      polygons = crossSectionPolygons(section);
    } finally {
      section.delete();
    }
    const measured = polygons
      .map((poly) => ({ poly, area: signedArea(poly) }))
      .filter(({ poly, area }) => poly.length >= 3 && Math.abs(area) > 1e-6);
    if (measured.length === 0) return null;
    // Manifold gives outer outlines as counter-clockwise and holes as clockwise. A mirror flips both.
    const sign = measured.some(({ area }) => area > 0) ? 1 : -1;
    const outers: Outer[] = [];
    const holes: Pt[][] = [];
    for (const { poly, area } of measured) {
      if (area * sign > 0) outers.push({ poly, area: area * sign, holes: [] });
      else holes.push(poly);
    }
    if (outers.length === 0) return null;
    for (const hole of holes) {
      const [hx, hy] = hole[0];
      let owner: Outer | null = null;
      for (const outer of outers) {
        if (!insidePolygon(outer.poly, hx, hy)) continue;
        if (!owner || outer.area < owner.area) owner = outer;
      }
      owner?.holes.push(hole);
    }
    const shapes = outers.map((outer) => {
      const shape = new THREE.Shape(outer.poly.map(([x, y]) => new THREE.Vector2(x, y)));
      for (const hole of outer.holes) shape.holes.push(new THREE.Path(hole.map(([x, y]) => new THREE.Vector2(x, y))));
      return shape;
    });
    const geometry = new THREE.ShapeGeometry(shapes);
    // Just below the cut plane, so the clip plane never removes the cap.
    geometry.translate(0, 0, cutZ - 0.002);
    return geometry;
  } catch {
    // A section that cannot be triangulated shows no cap; the cut model still draws normally.
    return null;
  } finally {
    world.delete();
  }
}

/** The cut caps of all visible models. Rebuilds only when the object, its transform or the cut height changes. */
export class LayerCaps {
  readonly group = new THREE.Group();
  private entries = new Map<string, CapEntry>();

  sync(objects: SceneObject[], cutZ: number | null, selectedIds: string[]): void {
    if (cutZ === null) {
      if (this.entries.size > 0) this.clear();
      this.group.visible = false;
      return;
    }
    this.group.visible = true;
    const seen = new Set<string>();
    for (const o of objects) {
      if (!o.visible || o.blocker) continue;
      seen.add(o.id);
      const transform = `${o.position.join(',')}|${o.rotation.join(',')}|${o.scale.join(',')}`;
      let entry = this.entries.get(o.id);
      if (!entry || entry.manifold !== o.manifold || entry.cutZ !== cutZ || entry.transform !== transform) {
        if (!entry) {
          entry = { manifold: o.manifold, cutZ, transform, mesh: null, material: null };
          this.entries.set(o.id, entry);
        }
        entry.manifold = o.manifold;
        entry.cutZ = cutZ;
        entry.transform = transform;
        const geometry = capGeometry(o, cutZ);
        if (!geometry) {
          if (entry.mesh) {
            this.group.remove(entry.mesh);
            entry.mesh.geometry.dispose();
            entry.mesh = null;
          }
        } else {
          if (!entry.material) entry.material = new THREE.MeshStandardMaterial({ roughness: 0.58, metalness: 0.08 });
          if (entry.mesh) {
            entry.mesh.geometry.dispose();
            entry.mesh.geometry = geometry;
          } else {
            const mesh = new THREE.Mesh(geometry, entry.material);
            mesh.receiveShadow = true;
            mesh.raycast = () => {};
            this.group.add(mesh);
            entry.mesh = mesh;
          }
        }
      }
      if (entry.mesh && entry.material) {
        const selected = selectedIds.includes(o.id);
        entry.material.color.set(o.color);
        entry.material.emissive.set(o.color);
        entry.material.emissiveIntensity = selected ? 0.22 : 0;
      }
    }
    for (const [id, entry] of [...this.entries]) {
      if (seen.has(id)) continue;
      this.removeEntry(entry);
      this.entries.delete(id);
    }
  }

  private removeEntry(entry: CapEntry): void {
    if (entry.mesh) {
      this.group.remove(entry.mesh);
      entry.mesh.geometry.dispose();
    }
    entry.material?.dispose();
  }

  clear(): void {
    for (const entry of this.entries.values()) this.removeEntry(entry);
    this.entries.clear();
  }

  dispose(): void {
    this.clear();
  }
}
