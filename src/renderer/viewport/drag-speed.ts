import * as THREE from 'three';

export interface DragStart {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  scale: THREE.Vector3;
}

/**
 * Set the object's transform to its drag start plus the pointer motion times the speed factor.
 * Move: the offset from the start point scales with the speed.
 * Rotate: the turn angle from the start direction scales with the speed.
 * Scale: the size ratio from the start size scales with the speed.
 * A speed of 1 keeps the plain gizmo motion.
 */
export function applyDragSpeed(target: THREE.Object3D, start: DragStart, speed: number): void {
  if (!Number.isFinite(speed) || Math.abs(speed - 1) < 1e-9) return;
  const k = Math.max(0.05, speed);
  const rawPos = target.position.clone();
  const rawQuat = target.quaternion.clone();
  const rawScale = target.scale.clone();

  // Move: the offset from the start point scales.
  target.position.copy(start.position).add(rawPos.sub(start.position).multiplyScalar(k));

  // Rotate: the angle of the turn from the start direction scales.
  const delta = rawQuat.clone().multiply(start.quaternion.clone().invert());
  const w = Math.max(-1, Math.min(1, delta.w));
  const angle = 2 * Math.acos(w);
  const sinHalf = Math.sqrt(Math.max(0, 1 - w * w));
  if (sinHalf > 1e-6 && angle > 1e-9) {
    const axis = new THREE.Vector3(delta.x / sinHalf, delta.y / sinHalf, delta.z / sinHalf);
    target.quaternion.copy(new THREE.Quaternion().setFromAxisAngle(axis, angle * k).multiply(start.quaternion));
  } else {
    target.quaternion.copy(start.quaternion);
  }

  // Size: the scale ratio from the start size scales.
  const sx = start.scale.x > 1e-9 ? rawScale.x / start.scale.x : 1;
  const sy = start.scale.y > 1e-9 ? rawScale.y / start.scale.y : 1;
  const sz = start.scale.z > 1e-9 ? rawScale.z / start.scale.z : 1;
  target.scale.set(
    Math.max(0.01, start.scale.x * Math.pow(Math.max(1e-6, sx), k)),
    Math.max(0.01, start.scale.y * Math.pow(Math.max(1e-6, sy), k)),
    Math.max(0.01, start.scale.z * Math.pow(Math.max(1e-6, sz), k)),
  );
}
