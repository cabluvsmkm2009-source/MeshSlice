import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { applyDragSpeed } from '../src/renderer/viewport/drag-speed';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { useStore } from '../src/renderer/store';

/** Start transform used by the tests: at 10, 20, 30, no turn, size 1. */
function start(): { position: THREE.Vector3; quaternion: THREE.Quaternion; scale: THREE.Vector3 } {
  return {
    position: new THREE.Vector3(10, 20, 30),
    quaternion: new THREE.Quaternion(),
    scale: new THREE.Vector3(1, 1, 1),
  };
}

const angleOf = (q: THREE.Quaternion) => 2 * Math.acos(Math.max(-1, Math.min(1, Math.abs(q.w))));

describe('gizmo drag speed', () => {
  test('move: the offset from the start point scales with the speed', () => {
    const s = start();
    const o = new THREE.Object3D();
    o.position.set(14, 24, 30); // moved +4, +4 from the start
    applyDragSpeed(o, s, 0.5);
    expect(o.position.x).toBeCloseTo(12, 6);
    expect(o.position.y).toBeCloseTo(22, 6);
    expect(o.position.z).toBeCloseTo(30, 6);
    o.position.set(14, 24, 30);
    applyDragSpeed(o, s, 2);
    expect(o.position.x).toBeCloseTo(18, 6);
    expect(o.position.y).toBeCloseTo(28, 6);
    expect(o.position.z).toBeCloseTo(30, 6);
  });

  test('rotate: the turn angle scales with the speed', () => {
    const s = start();
    const raw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), THREE.MathUtils.degToRad(40));
    const half = new THREE.Object3D();
    half.quaternion.copy(raw);
    applyDragSpeed(half, s, 0.5);
    expect(THREE.MathUtils.radToDeg(angleOf(half.quaternion))).toBeCloseTo(20, 4);
    const twice = new THREE.Object3D();
    twice.quaternion.copy(raw);
    applyDragSpeed(twice, s, 2);
    expect(THREE.MathUtils.radToDeg(angleOf(twice.quaternion))).toBeCloseTo(80, 4);
    // The turn keeps its axis.
    const axis = new THREE.Vector3(0, 0, 1).applyQuaternion(half.quaternion);
    expect(axis.z).toBeCloseTo(1, 6);
  });

  test('rotate: a turn around a mixed axis scales on the same axis', () => {
    const s = start();
    const axis = new THREE.Vector3(1, 2, 3).normalize();
    const raw = new THREE.Quaternion().setFromAxisAngle(axis, THREE.MathUtils.degToRad(60));
    const o = new THREE.Object3D();
    o.quaternion.copy(raw);
    applyDragSpeed(o, s, 0.25);
    expect(THREE.MathUtils.radToDeg(angleOf(o.quaternion))).toBeCloseTo(15, 4);
    const gotAxis = new THREE.Vector3(o.quaternion.x, o.quaternion.y, o.quaternion.z).normalize();
    expect(gotAxis.dot(axis)).toBeCloseTo(1, 5);
  });

  test('scale: the size ratio from the start size scales with the speed', () => {
    const s = start();
    const o = new THREE.Object3D();
    o.scale.set(1.5, 1.5, 1.5); // 50% bigger
    applyDragSpeed(o, s, 0.5);
    // The ratio 1.5 becomes 1.5^0.5.
    expect(o.scale.x).toBeCloseTo(Math.sqrt(1.5), 6);
    expect(o.scale.y).toBeCloseTo(Math.sqrt(1.5), 6);
    expect(o.scale.z).toBeCloseTo(Math.sqrt(1.5), 6);
    o.scale.set(1.5, 1.5, 1.5);
    applyDragSpeed(o, s, 2);
    expect(o.scale.x).toBeCloseTo(2.25, 6);
    // A smaller size: half size at half speed gives about 0.71.
    o.scale.set(0.5, 0.5, 0.5);
    applyDragSpeed(o, s, 0.5);
    expect(o.scale.x).toBeCloseTo(Math.sqrt(0.5), 6);
  });

  test('scale starts from the drag start size, not from 1', () => {
    const s = start();
    s.scale.set(2, 2, 2);
    const o = new THREE.Object3D();
    o.scale.set(4, 4, 4); // doubled from the start size
    applyDragSpeed(o, s, 0.5);
    expect(o.scale.x).toBeCloseTo(2 * Math.sqrt(2), 6);
  });

  test('speed 1 keeps the plain motion; bad values do nothing', () => {
    const s = start();
    const o = new THREE.Object3D();
    o.position.set(14, 24, 30);
    o.scale.set(1.5, 1.5, 1.5);
    o.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.5);
    const before = { p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone() };
    applyDragSpeed(o, s, 1);
    expect(o.position.x).toBeCloseTo(before.p.x, 6);
    expect(o.quaternion.angleTo(before.q)).toBeCloseTo(0, 5);
    expect(o.scale.x).toBeCloseTo(before.s.x, 9);
    applyDragSpeed(o, s, Number.NaN);
    expect(o.position.x).toBeCloseTo(before.p.x, 9);
  });

  test('the store keeps a custom drag speed in the range 0.1 to 10', () => {
    useStore.setState({ gizmoSpeed: 1, settings: { ...DEFAULT_SETTINGS } });
    useStore.getState().setGizmoSpeed(0.25);
    expect(useStore.getState().gizmoSpeed).toBe(0.25);
    useStore.getState().setGizmoSpeed(3.75);
    expect(useStore.getState().gizmoSpeed).toBe(3.75);
    useStore.getState().setGizmoSpeed(10);
    expect(useStore.getState().gizmoSpeed).toBe(10);
    useStore.getState().setGizmoSpeed(25);
    expect(useStore.getState().gizmoSpeed).toBe(10);
    useStore.getState().setGizmoSpeed(0.1);
    expect(useStore.getState().gizmoSpeed).toBe(0.1);
    useStore.getState().setGizmoSpeed(0.01);
    expect(useStore.getState().gizmoSpeed).toBe(0.1);
    useStore.getState().setGizmoSpeed(Number.NaN);
    expect(useStore.getState().gizmoSpeed).toBe(1);
  });
});
