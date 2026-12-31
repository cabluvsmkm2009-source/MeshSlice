// The shapes of the Boolean, Blocker and Cut tools in the 3D view.
import * as THREE from 'three';
import type { ShapeKind } from '../scene';
import { disposeChildren } from './dispose';
import { shapeGeometry } from './objects';

const OP_COLORS: Record<string, string> = {
  add: '#4ade80',
  subtract: '#f87171',
  intersect: '#60a5fa',
  blocker: '#94a3b8',
};

export class ToolMeshes {
  private operandMesh: THREE.Mesh | null = null;
  private operandShape: ShapeKind | null = null;
  private operandMat: THREE.MeshStandardMaterial | null = null;
  private cutGroup: THREE.Group | null = null;

  constructor(
    private scene: THREE.Scene,
    private onRemoved: (object: THREE.Object3D) => void,
  ) {}

  /** Show the operand shape, or remove it when there is none. */
  ensureOperand(shape: ShapeKind | null, op: string | null): THREE.Mesh | null {
    if (!shape || !op) {
      if (this.operandMesh) {
        const removed = this.operandMesh;
        this.scene.remove(removed);
        removed.geometry.dispose();
        this.operandMat?.dispose();
        this.onRemoved(removed);
        this.operandMesh = null;
        this.operandMat = null;
        this.operandShape = null;
      }
      return null;
    }
    if (!this.operandMesh) {
      const mat = new THREE.MeshStandardMaterial({
        color: OP_COLORS[op] ?? '#4ade80',
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
        roughness: 0.4,
        emissive: new THREE.Color(OP_COLORS[op] ?? '#4ade80'),
        emissiveIntensity: 0.35,
      });
      const mesh = new THREE.Mesh(shapeGeometry(shape), mat);
      mesh.renderOrder = 5;
      this.scene.add(mesh);
      this.operandMesh = mesh;
      this.operandMat = mat;
      this.operandShape = shape;
    } else if (this.operandShape !== shape) {
      this.operandMesh.geometry.dispose();
      this.operandMesh.geometry = shapeGeometry(shape);
      this.operandShape = shape;
    }
    if (this.operandMat) {
      const c = OP_COLORS[op] ?? '#4ade80';
      this.operandMat.color.set(c);
      this.operandMat.emissive.set(c);
    }
    return this.operandMesh;
  }

  /** Show the cut plane, or remove it when the Cut tool is off. */
  ensureCut(show: boolean): THREE.Group | null {
    if (!show) {
      if (this.cutGroup) {
        const removed = this.cutGroup;
        this.scene.remove(removed);
        disposeChildren(removed);
        this.onRemoved(removed);
        this.cutGroup = null;
      }
      return null;
    }
    if (!this.cutGroup) {
      const group = new THREE.Group();
      const plane = new THREE.Mesh(
        new THREE.PlaneGeometry(60, 60),
        new THREE.MeshStandardMaterial({
          color: '#38bdf8',
          transparent: true,
          opacity: 0.22,
          side: THREE.DoubleSide,
          depthWrite: false,
          emissive: new THREE.Color('#38bdf8'),
          emissiveIntensity: 0.3,
        }),
      );
      plane.renderOrder = 4;
      group.add(plane);
      const edgeGeo = new THREE.EdgesGeometry(new THREE.PlaneGeometry(60, 60));
      group.add(new THREE.LineSegments(edgeGeo, new THREE.LineBasicMaterial({ color: '#7dd3fc' })));
      // Normal indicator (local +Z is the cut normal).
      const arrow = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, 0), 22, 0x7dd3fc, 5, 3);
      group.add(arrow);
      this.scene.add(group);
      this.cutGroup = group;
    }
    return this.cutGroup;
  }

  dispose(): void {
    this.ensureOperand(null, null);
    this.ensureCut(false);
  }
}
