// Toolpath preview lines in the 3D view: extrusion lines and travel lines with a draw range per layer.
import * as THREE from 'three';
import type { ParsedGcode } from '../../core/parseGcode';
import { FEATURE_COLORS } from '../../core/types';

interface PreviewLines {
  source: ParsedGcode | null;
  extrude: THREE.LineSegments | null;
  travel: THREE.LineSegments | null;
}

/** Build the preview lines when the parsed G-code changed. */
export function buildPreview(group: THREE.Group, preview: ParsedGcode | null): void {
  if (!group.userData.lines) group.userData.lines = { source: null, extrude: null, travel: null } satisfies PreviewLines;
  const lines = group.userData.lines as PreviewLines;
  if (lines.source === preview) return;
  if (lines.extrude) {
    group.remove(lines.extrude);
    lines.extrude.geometry.dispose();
    (lines.extrude.material as THREE.Material).dispose();
    lines.extrude = null;
  }
  if (lines.travel) {
    group.remove(lines.travel);
    lines.travel.geometry.dispose();
    (lines.travel.material as THREE.Material).dispose();
    lines.travel = null;
  }
  lines.source = preview;
  if (!preview) return;

  const eg = new THREE.BufferGeometry();
  eg.setAttribute('position', new THREE.BufferAttribute(preview.segments, 3));
  eg.setAttribute('color', new THREE.BufferAttribute(preview.colors, 3));
  lines.extrude = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ vertexColors: true }));
  lines.extrude.frustumCulled = false;
  group.add(lines.extrude);

  const tg = new THREE.BufferGeometry();
  tg.setAttribute('position', new THREE.BufferAttribute(preview.travels, 3));
  lines.travel = new THREE.LineSegments(
    tg,
    new THREE.LineBasicMaterial({
      color: FEATURE_COLORS.Travel,
      transparent: true,
      opacity: 0.4,
      depthWrite: false,
    }),
  );
  lines.travel.frustumCulled = false;
  group.add(lines.travel);
}

/** Show the layers up to the selected layer, and the travel lines when asked. */
export function applyPreviewRange(group: THREE.Group, layer: number, showTravel: boolean): void {
  const lines = group.userData.lines as PreviewLines | undefined;
  const p = lines?.source;
  if (!lines || !p || !lines.extrude || !lines.travel) return;
  const layers = p.layers;
  if (layers.length === 0) return;
  const li = Math.min(layers.length - 1, Math.max(0, Math.round(layer)));
  const next = layers[li + 1];
  const end = next ? next.segStart : p.segCount;
  lines.extrude.geometry.setDrawRange(0, end * 2);
  const tEnd = next ? next.travelStart : p.travelCount;
  lines.travel.geometry.setDrawRange(0, tEnd * 2);
  lines.travel.visible = showTravel;
}
