// Camera, orbit controls, lights and the view moves of the 3D view.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { fitCamera } from './focus';

export interface CameraPose {
  position: [number, number, number];
  target: [number, number, number];
  distance: number;
}

export class ViewCamera {
  readonly camera: THREE.PerspectiveCamera;
  readonly orbit: OrbitControls;
  readonly dirLight: THREE.DirectionalLight;
  private bedX = 0;
  private bedY = 0;

  constructor(scene: THREE.Scene, dom: HTMLElement) {
    this.camera = new THREE.PerspectiveCamera(42, 1, 1, 10000);
    this.camera.up.set(0, 0, 1);

    this.orbit = new OrbitControls(this.camera, dom);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.08;
    this.orbit.screenSpacePanning = true;
    this.orbit.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: THREE.MOUSE.PAN,
    };

    const hemi = new THREE.HemisphereLight(0xdbe7ff, 0x1c2130, 1.15);
    scene.add(hemi);
    this.dirLight = new THREE.DirectionalLight(0xffffff, 2.4);
    this.dirLight.castShadow = true;
    this.dirLight.shadow.mapSize.set(2048, 2048);
    this.dirLight.shadow.bias = -0.0004;
    scene.add(this.dirLight);
    scene.add(this.dirLight.target);
    const fill = new THREE.DirectionalLight(0x8fb4ff, 0.55);
    fill.position.set(-200, 300, 150);
    scene.add(fill);
  }

  resize(width: number, height: number): void {
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  /** Look at the whole print bed from the front. */
  frame(bedX: number, bedY: number): void {
    this.bedX = bedX;
    this.bedY = bedY;
    const cx = bedX / 2;
    const cy = bedY / 2;
    const r = Math.hypot(bedX, bedY) / 2;
    const target = new THREE.Vector3(cx, cy, Math.min(24, bedY * 0.1));
    const dir = new THREE.Vector3(0.42, -1.0, 0.8).normalize();
    this.camera.position.copy(target).addScaledVector(dir, r * 2.95);
    this.camera.near = Math.max(0.1, r * 0.02);
    this.camera.far = r * 30;
    this.camera.updateProjectionMatrix();
    this.orbit.target.copy(target);
    this.orbit.maxDistance = r * 8;
    this.orbit.minDistance = 5;
    this.orbit.update();
    this.dirLight.position.set(cx + r * 0.45, cy - r * 0.75, r * 1.5);
    this.dirLight.target.position.set(cx, cy, 0);
    const cam = this.dirLight.shadow.camera;
    cam.left = -r * 1.25;
    cam.right = r * 1.25;
    cam.top = r * 1.25;
    cam.bottom = -r * 1.25;
    cam.near = 1;
    cam.far = r * 6;
    cam.updateProjectionMatrix();
  }

  /** Put a bounding sphere in full view, keeping the current view direction. */
  fitSphere(sphere: THREE.Sphere): void {
    const fit = fitCamera(sphere.radius, this.camera.fov, this.camera.aspect, Math.hypot(this.bedX, this.bedY) / 2);
    // Keep the current view direction, so the camera does not turn around.
    const dir = this.camera.position.clone().sub(this.orbit.target);
    if (dir.lengthSq() < 1e-8) dir.set(0.42, -1.0, 0.8);
    dir.normalize();
    const target = sphere.center.clone();
    this.camera.position.copy(target).addScaledVector(dir, fit.distance);
    this.camera.near = fit.near;
    this.camera.far = fit.far;
    this.camera.updateProjectionMatrix();
    this.orbit.target.copy(target);
    this.orbit.minDistance = fit.minDistance;
    this.orbit.maxDistance = fit.maxDistance;
    this.orbit.update();
  }

  /** Turn around the target: right (+) or left (-), then up (+) or down (-). Same directions as the mouse drag. */
  turnBy(side: number, lift: number): void {
    const step = Math.PI / 12;
    const offset = this.camera.position.clone().sub(this.orbit.target);
    const up = this.camera.up.clone().normalize();
    if (side !== 0) offset.applyAxisAngle(up, side * step);
    if (lift !== 0) {
      this.camera.updateMatrixWorld();
      const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
      offset.applyAxisAngle(right, -lift * step);
    }
    // Keep the camera away from the poles, where up flips.
    if (Math.abs(offset.clone().normalize().dot(up)) > 0.999) return;
    this.camera.position.copy(this.orbit.target).add(offset);
    this.orbit.update();
  }

  /** Move the camera and the point it looks at: right (+) or left (-), up (+) or down (-) on the screen. */
  panBy(x: number, y: number): void {
    this.camera.updateMatrixWorld();
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
    const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1).normalize();
    const step = this.camera.position.distanceTo(this.orbit.target) * 0.06;
    const move = right.multiplyScalar(x * step).addScaledVector(up, y * step);
    this.camera.position.add(move);
    this.orbit.target.add(move);
    this.orbit.update();
  }

  /** Move the camera closer (factor < 1) or farther (factor > 1), within the limits of the view. */
  zoomBy(factor: number): void {
    const offset = this.camera.position.clone().sub(this.orbit.target);
    const distance = offset.length();
    if (distance < 1e-6) return;
    const next = THREE.MathUtils.clamp(distance * factor, this.orbit.minDistance, this.orbit.maxDistance);
    offset.setLength(next);
    this.camera.position.copy(this.orbit.target).add(offset);
    this.orbit.update();
  }

  pose(): CameraPose {
    const p = this.camera.position;
    const t = this.orbit.target;
    return { position: [p.x, p.y, p.z], target: [t.x, t.y, t.z], distance: p.distanceTo(t) };
  }

  dispose(): void {
    this.orbit.dispose();
  }
}
