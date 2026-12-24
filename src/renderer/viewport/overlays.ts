// Tool overlays in the 3D view: measure and sketch points, the picked face sheet and edge chain bars.
import * as THREE from 'three';
import type { ViewportState } from './types';
import { disposeChildren } from './dispose';

/** Redraw the overlays when the tool, its points or the pick changed. */
export function syncOverlays(group: THREE.Group, state: ViewportState): void {
  // Overlays belong to the active tool: closing a tool or undoing leaves no stray lines.
  const measurePts = state.tool?.kind === 'measure' ? state.measurePoints : [];
  const sketchPts = state.tool?.kind === 'sketch' ? state.sketchPoints : [];
  const direct = state.tool?.kind === 'direct' ? state.directSelection : null;
  const key = JSON.stringify([measurePts, sketchPts, direct ? direct.token : 0]);
  if (key === group.userData.overlayKey) return;
  group.userData.overlayKey = key;
  disposeChildren(group);
  if (measurePts.length === 0 && sketchPts.length === 0 && !direct) return;

  const marker = (p: THREE.Vector3, color: string, radius: number) => {
    const dot = new THREE.Mesh(
      new THREE.SphereGeometry(radius, 12, 8),
      new THREE.MeshBasicMaterial({ color, depthTest: false }),
    );
    dot.position.copy(p);
    dot.renderOrder = 20;
    group.add(dot);
  };
  const polyline = (pts: THREE.Vector3[], color: string, loop: boolean) => {
    if (pts.length < 2) return;
    const arr: number[] = [];
    const n = loop ? pts.length : pts.length - 1;
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      arr.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    const line = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, depthTest: false }));
    line.renderOrder = 19;
    group.add(line);
  };

  if (sketchPts.length > 0) {
    const pts = sketchPts.map(([x, y]) => new THREE.Vector3(x, y, 0.12));
    polyline(pts, '#38bdf8', pts.length >= 3);
    for (const p of pts) marker(p, '#7dd3fc', 0.8);
  }
  if (measurePts.length > 0) {
    const pts = measurePts.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
    polyline(pts, '#ffd166', false);
    for (const p of pts) marker(p, '#ffd166', 1.0);
  }
  if (direct?.kind === 'face' && direct.faceTriangles.length >= 9) {
    // Yellow sheet just in front of the selected flat face.
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(direct.faceTriangles, 3));
    g.computeVertexNormals();
    const mat = new THREE.MeshBasicMaterial({
      color: '#ffd166',
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    const sheet = new THREE.Mesh(g, mat);
    sheet.renderOrder = 3;
    sheet.raycast = () => {};
    group.add(sheet);
  } else if (direct?.kind === 'edge') {
    // Orange bars along the selected edge and its whole chain (a curved rim or bent edge).
    const mat = new THREE.MeshBasicMaterial({ color: '#ffb020', depthTest: false });
    for (const edge of direct.edges ?? [direct.edge]) {
      const a = new THREE.Vector3(...edge.a);
      const b = new THREE.Vector3(...edge.b);
      const dir = b.clone().sub(a);
      const len = dir.length();
      if (len <= 1e-6) continue;
      const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, len + 0.8, 10), mat);
      tube.position.copy(a.clone().add(b).multiplyScalar(0.5));
      tube.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
      tube.renderOrder = 21;
      tube.raycast = () => {};
      group.add(tube);
    }
  }
}
