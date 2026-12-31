// Colors and the print bed of the 3D view, in the dark and light themes.
import * as THREE from 'three';
import { disposeChildren } from './dispose';

export interface PlateColors {
  background: string;
  bed: string;
  minor: string;
  major: string;
  border: string;
}

export const VIEW_COLORS: Record<'dark' | 'light', PlateColors> = {
  dark: { background: '#101319', bed: '#1a2030', minor: '#2a3345', major: '#3c4c69', border: '#6b83ad' },
  light: { background: '#dfe5ee', bed: '#f4f6fa', minor: '#d3dae5', major: '#aab7ca', border: '#5f7596' },
};

/** Build the print bed and its grid in the given group. */
export function buildPlate(group: THREE.Group, bedX: number, bedY: number, colors: PlateColors): void {
  disposeChildren(group);

  const bedMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(bedX, bedY),
    new THREE.MeshStandardMaterial({ color: colors.bed, roughness: 0.95, metalness: 0.05 }),
  );
  bedMesh.position.set(bedX / 2, bedY / 2, -0.25);
  bedMesh.receiveShadow = true;
  group.add(bedMesh);

  const minor: number[] = [];
  const major: number[] = [];
  const pushLine = (arr: number[], x1: number, y1: number, x2: number, y2: number) => arr.push(x1, y1, 0.02, x2, y2, 0.02);
  for (let x = 0; x <= bedX + 1e-6; x += 10) {
    pushLine(Math.round(x) % 50 === 0 ? major : minor, x, 0, x, bedY);
  }
  for (let y = 0; y <= bedY + 1e-6; y += 10) {
    pushLine(Math.round(y) % 50 === 0 ? major : minor, 0, y, bedX, y);
  }
  const mk = (arr: number[], color: string, opacity: number) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity }));
  };
  group.add(mk(minor, colors.minor, 1));
  group.add(mk(major, colors.major, 1));

  const border = [0, 0, 0.03, bedX, 0, 0.03, bedX, 0, 0.03, bedX, bedY, 0.03, bedX, bedY, 0.03, 0, bedY, 0.03, 0, bedY, 0.03, 0, 0, 0.03];
  const bg = new THREE.BufferGeometry();
  bg.setAttribute('position', new THREE.Float32BufferAttribute(border, 3));
  group.add(new THREE.LineSegments(bg, new THREE.LineBasicMaterial({ color: colors.border })));
}
