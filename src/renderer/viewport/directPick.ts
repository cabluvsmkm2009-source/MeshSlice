// Screen-space edge hit test for the Face & edge tool.
import * as THREE from 'three';
import type { SharpEdge } from '../../core/direct';
import type { Vec3 } from '../../core/types';

/** True when the pointer is within 8 px of an edge that is not behind the clicked surface. */
export function nearSharpEdgeOnScreen(
  edges: SharpEdge[],
  camera: THREE.Camera,
  box: DOMRect,
  clientX: number,
  clientY: number,
  hitPoint: { x: number; y: number; z: number },
): boolean {
  const project = (p: Vec3): [number, number] => {
    const v = new THREE.Vector3(p[0], p[1], p[2]).project(camera);
    return [box.left + (v.x * 0.5 + 0.5) * box.width, box.top + (-v.y * 0.5 + 0.5) * box.height];
  };
  // An edge counts as clicked when the pointer is within 8 pixels of it on screen.
  // An edge behind the clicked surface does not count (for example a back rim seen through a thin plate).
  const camDir = new THREE.Vector3();
  camera.getWorldDirection(camDir);
  const hitDepth = new THREE.Vector3(hitPoint.x, hitPoint.y, hitPoint.z).sub(camera.position).dot(camDir);
  const probe = new THREE.Vector3();
  for (const edge of edges) {
    const [ax, ay] = project(edge.a);
    const [bx, by] = project(edge.b);
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((clientX - ax) * dx + (clientY - ay) * dy) / l2)) : 0;
    if (Math.hypot(clientX - (ax + dx * t), clientY - (ay + dy * t)) > 8) continue;
    probe.set(
      edge.a[0] + (edge.b[0] - edge.a[0]) * t,
      edge.a[1] + (edge.b[1] - edge.a[1]) * t,
      edge.a[2] + (edge.b[2] - edge.a[2]) * t,
    );
    const edgeDepth = probe.sub(camera.position).dot(camDir);
    if (edgeDepth > hitDepth + 0.2) continue;
    return true;
  }
  return false;
}
