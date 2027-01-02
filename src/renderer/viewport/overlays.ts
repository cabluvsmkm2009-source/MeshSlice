// Tool overlays in the 3D view: measure and sketch points, the picked face sheet and edge chain bars.
import * as THREE from 'three';
import type { PreflightMap } from '../../core/preflight';
import type { ViewportState } from './types';
import { disposeChildren } from './dispose';
import { CUT_EPSILON } from './layerCaps';

const mapIds = new WeakMap<PreflightMap, number>();
let nextMapId = 1;

/** Redraw the overlays when the tool, its points or the pick changed. */
export function syncOverlays(group: THREE.Group, state: ViewportState): void {
  // Overlays belong to the active tool: closing a tool or undoing leaves no stray lines.
  const measurePts = state.tool?.kind === 'measure' ? state.measurePoints : [];
  const sketchPts = state.tool?.kind === 'sketch' ? state.sketchPoints : [];
  const direct = state.tool?.kind === 'direct' ? state.directSelection : null;
  // Layer view: hide the warning dots that sit above the cut height and clip the analysis map to it.
  const layerZ = state.checkLayerZ;
  const layerClip = layerZ === null ? null : [new THREE.Plane(new THREE.Vector3(0, 0, -1), layerZ + CUT_EPSILON)];
  const preflight = layerZ === null ? state.preflightMarkers : state.preflightMarkers.filter((m) => m.point[2] <= layerZ + 1e-6);
  const map = state.preflightMap;
  if (map && !mapIds.has(map)) mapIds.set(map, nextMapId++);
  const mapId = map ? mapIds.get(map) : 0;
  const key = JSON.stringify([
    measurePts,
    sketchPts,
    direct ? direct.token : 0,
    preflight,
    map ? [mapId, map.positions.length] : 0,
    layerZ,
  ]);
  if (key === group.userData.overlayKey) return;
  group.userData.overlayKey = key;
  disposeChildren(group);
  if (measurePts.length === 0 && sketchPts.length === 0 && preflight.length === 0 && !direct && !map) return;

  if (map && map.positions.length >= 9) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(map.positions, 3));
    g.setAttribute('color', new THREE.BufferAttribute(map.colors, 3));
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
      clippingPlanes: layerClip,
    });
    const mesh = new THREE.Mesh(g, mat);
    mesh.renderOrder = 15;
    mesh.raycast = () => {};
    group.add(mesh);
  }

  const marker = (p: THREE.Vector3, color: string, radius: number) => {
    const dot = new THREE.Mesh(new THREE.SphereGeometry(radius, 12, 8), new THREE.MeshBasicMaterial({ color, depthTest: false }));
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

  if (preflight.length > 0) {
    // Pre-slice warning dots: orange thin walls, purple overhangs, cyan sharp edges, red mesh problems.
    const colors: Record<string, string> = {
      'thin-wall': '#f59e0b',
      overhang: '#a855f7',
      'sharp-edge': '#22d3ee',
      'self-intersection': '#ef4444',
      mesh: '#ef4444',
      shells: '#fb923c',
    };
    for (const m of preflight) {
      marker(new THREE.Vector3(m.point[0], m.point[1], m.point[2]), colors[m.kind] ?? '#ef4444', 0.85);
    }
  }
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
  if (direct?.kind === 'face' || direct?.kind === 'round') {
    // Yellow sheets just in front of each selected face.
    const faces = (direct.kind === 'face' ? direct.faces : undefined) ?? [direct];
    for (const face of faces) {
      if (face.faceTriangles.length < 9) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(face.faceTriangles, 3));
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
        clippingPlanes: layerClip,
      });
      const sheet = new THREE.Mesh(g, mat);
      sheet.renderOrder = 3;
      sheet.raycast = () => {};
      group.add(sheet);
    }
  } else if (direct?.kind === 'edge') {
    // Orange bars along the selected edge and its whole chain (a curved rim or bent edge).
    const mat = new THREE.MeshBasicMaterial({ color: '#ffb020', depthTest: false, clippingPlanes: layerClip });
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
