// Toolpath preview lines in the 3D view: extrusion lines and travel lines with a draw range per layer.
// In print simulation it also draws the path that is not printed yet (dim) and the nozzle marker.
import * as THREE from 'three';
import type { ParsedGcode } from '../../core/parseGcode';
import { FEATURE_COLORS } from '../../core/types';
import { getPrintTimeline, sampleTimeline, simPosition } from '../../core/simulate';
import { layerStartPoint } from '../../core/layers';

interface PreviewLines {
  source: ParsedGcode | null;
  extrude: THREE.LineSegments | null;
  travel: THREE.LineSegments | null;
  ghost: THREE.LineSegments | null;
  marker: THREE.Group | null;
  dot: THREE.Mesh | null;
  stem: THREE.Line | null;
  layerStart: THREE.Mesh | null;
}

/** Dim color for toolpath lines that are not printed yet. */
const GHOST_COLOR = 0x33415c;
/** Bright orange nozzle dot and stem. */
const NOZZLE_COLOR = 0xffb347;
/** Bright green dot where the nozzle starts printing a layer. */
const LAYER_START_COLOR = 0x4ade80;

export interface PreviewSim {
  /** Simulated print time in seconds. */
  time: number;
  /** Total time of the simulation time line in seconds (scales the time line). */
  totalSec: number;
}

function disposeObject(obj: THREE.Object3D): void {
  obj.traverse((o) => {
    const geo = (o as { geometry?: THREE.BufferGeometry }).geometry;
    if (geo) geo.dispose();
    const mat = (o as { material?: THREE.Material | THREE.Material[] }).material;
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
    else if (mat) mat.dispose();
  });
}

function clearPreviewLines(group: THREE.Group, lines: PreviewLines): void {
  for (const obj of [lines.extrude, lines.travel, lines.ghost, lines.marker, lines.layerStart]) {
    if (!obj) continue;
    group.remove(obj);
    disposeObject(obj);
  }
  lines.extrude = null;
  lines.travel = null;
  lines.ghost = null;
  lines.marker = null;
  lines.dot = null;
  lines.stem = null;
  lines.layerStart = null;
  lines.source = null;
}

/** Build the preview lines when the parsed G-code changed. */
export function buildPreview(group: THREE.Group, preview: ParsedGcode | null): void {
  if (!group.userData.lines) {
    group.userData.lines = {
      source: null,
      extrude: null,
      travel: null,
      ghost: null,
      marker: null,
      dot: null,
      stem: null,
      layerStart: null,
    } satisfies PreviewLines;
  }
  const lines = group.userData.lines as PreviewLines;
  if (lines.source === preview) return;
  clearPreviewLines(group, lines);
  lines.source = preview;
  if (!preview) return;

  // One position buffer attribute for the printed path and the dim not-yet-printed path.
  const posAttr = new THREE.BufferAttribute(preview.segments, 3);
  const eg = new THREE.BufferGeometry();
  eg.setAttribute('position', posAttr);
  eg.setAttribute('color', new THREE.BufferAttribute(preview.colors, 3));
  lines.extrude = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ vertexColors: true }));
  lines.extrude.frustumCulled = false;
  lines.extrude.renderOrder = 1;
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

  // Path that is not printed yet (shown dim while the print simulation runs).
  const gg = new THREE.BufferGeometry();
  gg.setAttribute('position', posAttr);
  lines.ghost = new THREE.LineSegments(
    gg,
    new THREE.LineBasicMaterial({
      color: GHOST_COLOR,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    }),
  );
  lines.ghost.frustumCulled = false;
  lines.ghost.renderOrder = 0;
  lines.ghost.visible = false;
  group.add(lines.ghost);

  // Nozzle marker: a bright dot at the current point and a thin line down to the bed.
  const marker = new THREE.Group();
  const dot = new THREE.Mesh(
    new THREE.SphereGeometry(1.1, 12, 8),
    new THREE.MeshBasicMaterial({ color: NOZZLE_COLOR, depthTest: false }),
  );
  dot.renderOrder = 4;
  marker.add(dot);
  const stemGeo = new THREE.BufferGeometry();
  stemGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
  const stem = new THREE.Line(
    stemGeo,
    new THREE.LineBasicMaterial({ color: NOZZLE_COLOR, transparent: true, opacity: 0.55, depthTest: false }),
  );
  stem.frustumCulled = false;
  stem.renderOrder = 3;
  marker.add(stem);
  marker.visible = false;
  group.add(marker);
  lines.marker = marker;
  lines.dot = dot;
  lines.stem = stem;

  // Layer start marker: a bright green dot on the first extrusion point of the shown layer.
  const layerStart = new THREE.Mesh(
    new THREE.SphereGeometry(1.35, 12, 8),
    new THREE.MeshBasicMaterial({ color: LAYER_START_COLOR, depthTest: false }),
  );
  layerStart.renderOrder = 5;
  layerStart.visible = false;
  group.add(layerStart);
  lines.layerStart = layerStart;
}

/** Put the green layer start marker on the first extrusion point of layer li. */
function placeLayerStart(lines: PreviewLines, p: ParsedGcode, li: number): void {
  const marker = lines.layerStart;
  if (!marker) return;
  const point = layerStartPoint(p, li);
  if (!point) {
    marker.visible = false;
    return;
  }
  marker.position.set(point[0], point[1], point[2]);
  marker.visible = true;
}

/**
 * Show the layers up to the selected layer, and the travel lines when asked.
 * With sim set, show the path printed up to that time in full color, the rest dim, and the nozzle marker.
 */
export function applyPreviewRange(
  group: THREE.Group,
  layer: number,
  showTravel: boolean,
  sim: PreviewSim | null = null,
): void {
  const lines = group.userData.lines as PreviewLines | undefined;
  const p = lines?.source;
  if (!lines || !p || !lines.extrude || !lines.travel) return;
  const layers = p.layers;
  if (layers.length === 0) return;

  if (sim && lines.ghost && lines.marker && lines.dot && lines.stem && p.segCount > 0) {
    const tl = getPrintTimeline(p, sim.totalSec);
    const s = sampleTimeline(tl, p, sim.time);
    const done = Math.min(p.segCount, s.seg + 1);
    lines.extrude.geometry.setDrawRange(0, done * 2);
    lines.ghost.visible = true;
    lines.ghost.geometry.setDrawRange(done * 2, Math.max(0, (p.segCount - done) * 2));

    // Printed travel moves: the same share of the current layer as its extrusion segments.
    const li = Math.min(layers.length - 1, Math.max(0, s.layer));
    const lay = layers[li];
    const next = layers[li + 1];
    const layerSegStart = Math.min(p.segCount, Math.max(0, lay.segStart));
    const layerSegEnd = Math.min(p.segCount, Math.max(layerSegStart, next ? next.segStart : p.segCount));
    const frac = Math.max(
      0,
      Math.min(1, (s.seg - layerSegStart + s.frac) / Math.max(1, layerSegEnd - layerSegStart)),
    );
    const tStart = Math.min(p.travelCount, Math.max(0, lay.travelStart));
    const tEnd = Math.min(p.travelCount, Math.max(tStart, next ? next.travelStart : p.travelCount));
    const tDone = tStart + Math.round(frac * Math.max(0, tEnd - tStart));
    lines.travel.geometry.setDrawRange(0, tDone * 2);
    lines.travel.visible = showTravel;

    const [x, y, z] = simPosition(tl, p, sim.time);
    lines.marker.position.set(x, y, 0);
    lines.dot.position.z = z;
    const pos = lines.stem.geometry.getAttribute('position') as THREE.BufferAttribute;
    pos.setXYZ(0, 0, 0, 0);
    pos.setXYZ(1, 0, 0, z);
    pos.needsUpdate = true;
    lines.marker.visible = true;
    placeLayerStart(lines, p, li);
    return;
  }

  if (lines.ghost) lines.ghost.visible = false;
  if (lines.marker) lines.marker.visible = false;
  const li = Math.min(layers.length - 1, Math.max(0, Math.round(layer)));
  placeLayerStart(lines, p, li);
  const next = layers[li + 1];
  const end = next ? next.segStart : p.segCount;
  lines.extrude.geometry.setDrawRange(0, end * 2);
  const tEnd = next ? next.travelStart : p.travelCount;
  lines.travel.geometry.setDrawRange(0, tEnd * 2);
  lines.travel.visible = showTravel;
}
