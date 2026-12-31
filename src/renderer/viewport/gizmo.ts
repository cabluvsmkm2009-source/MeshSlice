// Move, Rotate and Scale gizmo of the 3D view: one drag, and a drag of all selected objects together.
import * as THREE from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import type { GizmoMode, PendingXform, TransformUpdate } from '../store-types';
import { applyDragSpeed, type DragStart } from './drag-speed';
import { RAD2DEG } from './math';
import type { ViewportCallbacks, ViewportState } from './types';

export type AttachedKind = 'object' | 'operand' | 'cut';

interface GroupDrag {
  primaryId: string;
  primaryPos: THREE.Vector3;
  primaryQuat: THREE.Quaternion;
  mode: GizmoMode;
  items: Map<string, { pos: THREE.Vector3; quat: THREE.Quaternion }>;
}

export interface GizmoHooks {
  camera: THREE.PerspectiveCamera;
  dom: HTMLElement;
  getState: () => ViewportState | null;
  mesh: (id: string) => THREE.Mesh | undefined;
  callbacks: Pick<ViewportCallbacks, 'onObjectChange' | 'onPendingChange' | 'onTransformsChange'>;
  onDragging: (dragging: boolean) => void;
  onChange: () => void;
}

export class Gizmo {
  private controls: TransformControls;
  private hooks: GizmoHooks;
  private attached: THREE.Object3D | null = null;
  private attachedKind: AttachedKind | null = null;
  private draggingState = false;
  /** Transform of the attached object when the drag started, and the drag speed for that drag. */
  private dragStart: (DragStart & { speed: number }) | null = null;
  private groupDrag: GroupDrag | null = null;
  private groupDragIds = new Set<string>();

  constructor(scene: THREE.Scene, hooks: GizmoHooks) {
    this.hooks = hooks;
    this.controls = new TransformControls(hooks.camera, hooks.dom);
    this.controls.setSize(0.85);
    scene.add(this.controls.getHelper());

    this.controls.addEventListener('dragging-changed', (e) => {
      const value = Boolean((e as unknown as { value: boolean }).value);
      this.draggingState = value;
      hooks.onDragging(value);
      if (value) {
        const a = this.attached;
        const speed = hooks.getState()?.gizmoSpeed ?? 1;
        this.dragStart = a
          ? {
              position: a.position.clone(),
              quaternion: a.quaternion.clone(),
              scale: a.scale.clone(),
              speed: Number.isFinite(speed) && speed > 0 ? speed : 1,
            }
          : null;
        this.startGroupDrag();
      } else {
        if (!this.groupDrag) this.emitFromAttached();
        this.finishGroupDrag();
        this.dragStart = null;
      }
    });
    this.controls.addEventListener('objectChange', () => {
      // Slow or fast drag: scale the motion since the drag started before it goes to the store.
      if (this.draggingState && this.attached && this.dragStart) {
        applyDragSpeed(this.attached, this.dragStart, this.dragStart.speed);
      }
      this.emitFromAttached();
    });
    this.controls.addEventListener('change', hooks.onChange);
  }

  get dragging(): boolean {
    return this.draggingState;
  }

  get target(): THREE.Object3D | null {
    return this.attached;
  }

  get heldIds(): ReadonlySet<string> {
    return this.groupDragIds;
  }

  /** Attach the gizmo to a target, or detach it when there is none. */
  attach(target: THREE.Object3D | null, kind: AttachedKind | null): void {
    if (this.attached === target && this.attachedKind === (target ? kind : null)) return;
    if (target) this.controls.attach(target);
    else this.controls.detach();
    this.attached = target;
    this.attachedKind = target ? kind : null;
  }

  /** Detach the gizmo when its target is removed from the scene. */
  removeTarget(target: THREE.Object3D): void {
    if (this.attached !== target) return;
    this.controls.detach();
    this.attached = null;
    this.attachedKind = null;
  }

  setMode(mode: GizmoMode): void {
    const current = (this.controls as unknown as { mode: string }).mode;
    if (current !== mode) this.controls.setMode(mode);
  }

  showHelper(visible: boolean): void {
    this.controls.getHelper().visible = visible;
  }

  dispose(): void {
    this.controls.detach();
    this.controls.dispose();
  }

  /** Capture the transforms of all selected objects when a group drag starts. */
  private startGroupDrag(): void {
    const state = this.hooks.getState();
    this.groupDrag = null;
    this.groupDragIds.clear();
    if (this.attachedKind !== 'object' || !state || !this.attached) return;
    if (state.selectedIds.length < 2) return;
    const items = new Map<string, { pos: THREE.Vector3; quat: THREE.Quaternion }>();
    for (const id of state.selectedIds) {
      const mesh = this.hooks.mesh(id);
      if (!mesh) continue;
      items.set(id, { pos: mesh.position.clone(), quat: mesh.quaternion.clone() });
    }
    const primaryId = this.attached.userData.objectId as string;
    const primaryMesh = this.hooks.mesh(primaryId);
    if (!primaryMesh || items.size < 2) return;
    this.groupDrag = {
      primaryId,
      primaryPos: primaryMesh.position.clone(),
      primaryQuat: primaryMesh.quaternion.clone(),
      mode: state.gizmoMode,
      items,
    };
    this.groupDragIds = new Set(items.keys());
  }

  /** Move or turn the other selected objects together with the primary object (live preview). */
  private applyGroupDrag(): void {
    const g = this.groupDrag;
    const a = this.attached;
    if (!g || !a) return;
    if (g.mode === 'scale') return; // size changes apply to the primary object only
    const dPos = a.position.clone().sub(g.primaryPos);
    const dQuat = a.quaternion.clone().multiply(g.primaryQuat.clone().invert());
    for (const [id, item] of g.items) {
      if (id === g.primaryId) continue;
      const mesh = this.hooks.mesh(id);
      if (!mesh) continue;
      if (g.mode === 'translate') {
        mesh.position.copy(item.pos).add(dPos);
      } else {
        mesh.position.copy(item.pos).sub(g.primaryPos).applyQuaternion(dQuat).add(g.primaryPos);
        mesh.quaternion.copy(dQuat.clone().multiply(item.quat));
      }
    }
  }

  /** Send the final transforms of all selected objects to the store as one undo step. */
  private finishGroupDrag(): void {
    const g = this.groupDrag;
    if (!g) return;
    const updates: TransformUpdate[] = [];
    for (const id of g.items.keys()) {
      const mesh = this.hooks.mesh(id);
      if (!mesh) continue;
      const e = new THREE.Euler().setFromQuaternion(mesh.quaternion, 'XYZ');
      updates.push({
        id,
        position: [mesh.position.x, mesh.position.y, mesh.position.z],
        rotation: [e.x * RAD2DEG, e.y * RAD2DEG, e.z * RAD2DEG],
        scale: [mesh.scale.x, mesh.scale.y, mesh.scale.z],
      });
    }
    this.groupDrag = null;
    this.groupDragIds.clear();
    if (updates.length) this.hooks.callbacks.onTransformsChange(updates);
  }

  private emitFromAttached(): void {
    const a = this.attached;
    if (!a || !this.attachedKind) return;
    if (this.groupDrag && this.attachedKind === 'object') {
      this.applyGroupDrag();
      return;
    }
    const xf: PendingXform = {
      position: [a.position.x, a.position.y, a.position.z],
      rotation: [a.rotation.x * RAD2DEG, a.rotation.y * RAD2DEG, a.rotation.z * RAD2DEG],
      scale: [a.scale.x, a.scale.y, a.scale.z],
    };
    if (this.attachedKind === 'object') {
      const id = a.userData.objectId as string;
      if (id) this.hooks.callbacks.onObjectChange(id, xf);
    } else {
      this.hooks.callbacks.onPendingChange(xf);
    }
  }
}
