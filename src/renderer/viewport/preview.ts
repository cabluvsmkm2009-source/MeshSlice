// Toolpath preview lines in the 3D view: one line set per layer type (skirt, wall, infill, ...) plus travel lines,
// with a draw range per layer. In print simulation it also draws the path that is not printed yet (dim) and the nozzle marker.
import * as THREE from 'three';
import type { ParsedGcode } from '../../core/parseGcode';
import { FEATURES, FEATURE_COLORS, type Feature } from '../../core/types';
import { getPrintTimeline, sampleTimeline, simPosition } from '../../core/simulate';
import { layerStartPoint } from '../../core/layers';

interface PreviewLines {
  source: ParsedGcode | null;
  /** Extrusion lines for each layer type, in FEATURES order. */
  extrude: (THREE.LineSegments | null)[];
  /** Dim not-yet-printed lines for each layer type, in FEATURES order. */
  ghost: (THREE.LineSegments | null)[];
  /** Global segment index of each line of a layer type (sorted), to cut it at a layer or time. */
  featureGlobal: Uint32Array[];
  travel: THREE.LineSegments | null;
  marker: THREE.Group | null;
  dot: THREE.Mesh | null;
  stem: THREE.Line | null;
  layerStart: THREE.Mesh | null;
  seams: THREE.Points | null;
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
  const objs: (THREE.Object3D | null)[] = [
    ...lines.extrude,
    ...lines.ghost,
    lines.travel,
    lines.marker,
    lines.layerStart,
    lines.seams,
  ];
  for (const obj of objs) {
    if (!obj) continue;
    group.remove(obj);
    disposeObject(obj);
  }
  lines.extrude = [];
  lines.ghost = [];
  lines.featureGlobal = [];
  lines.travel = null;
  lines.marker = null;
  lines.dot = null;
  lines.stem = null;
  lines.layerStart = null;
  lines.seams = null;
  lines.source = null;
}

/** Number of entries in a sorted index array that are less than v. */
function countLess(a: Uint32Array, v: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Build the preview lines when the parsed G-code changed. */
export function buildPreview(group: THREE.Group, preview: ParsedGcode | null): void {
  if (!group.userData.lines) {
    group.userData.lines = {
      source: null,
      extrude: [],
      ghost: [],
      featureGlobal: [],
      travel: null,
      marker: null,
      dot: null,
      stem: null,
      layerStart: null,
    seams: null,
    } satisfies PreviewLines;
  }
  const lines = group.userData.lines as PreviewLines;
  if (lines.source === preview) return;
  clearPreviewLines(group, lines);
  lines.source = preview;
  if (!preview) return;

  // Split the extrusion segments by layer type, so each type can be shown or hidden on its own.
  const n = FEATURES.length;
  const nSeg = Math.min(preview.segCount, Math.floor(preview.segments.length / 6));
  const typeOf = (i: number) => (preview.segFeatures && i < preview.segFeatures.length ? Math.min(n - 1, preview.segFeatures[i]) : 0);
  const counts = new Uint32Array(n);
  for (let i = 0; i < nSeg; i++) counts[typeOf(i)]++;
  const pos = Array.from(counts, (count) => new Float32Array(count * 6));
  const col = Array.from(counts, (count) => new Float32Array(count * 6));
  const gidx = Array.from(counts, (count) => new Uint32Array(count));
  const filled = new Uint32Array(n);
  for (let i = 0; i < nSeg; i++) {
    const f = typeOf(i);
    const at = filled[f]++;
    for (let k = 0; k < 6; k++) {
      pos[f][at * 6 + k] = preview.segments[i * 6 + k];
      col[f][at * 6 + k] = preview.colors[i * 6 + k];
    }
    gidx[f][at] = i;
  }
  lines.extrude = new Array(n).fill(null);
  lines.ghost = new Array(n).fill(null);
  lines.featureGlobal = new Array(n).fill(null).map(() => new Uint32Array(0));
  for (let f = 0; f < n; f++) {
    lines.featureGlobal[f] = gidx[f];
    if (gidx[f].length === 0) continue;
    const eg = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(pos[f], 3);
    eg.setAttribute('position', posAttr);
    eg.setAttribute('color', new THREE.BufferAttribute(col[f], 3));
    const ex = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ vertexColors: true }));
    ex.frustumCulled = false;
    ex.renderOrder = 1;
    group.add(ex);
    lines.extrude[f] = ex;

    // Path that is not printed yet (shown dim while the print simulation runs).
    const gg = new THREE.BufferGeometry();
    gg.setAttribute('position', posAttr);
    const gh = new THREE.LineSegments(
      gg,
      new THREE.LineBasicMaterial({
        color: GHOST_COLOR,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      }),
    );
    gh.frustumCulled = false;
    gh.renderOrder = 0;
    gh.visible = false;
    group.add(gh);
    lines.ghost[f] = gh;
  }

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

  // Seams: a white dot on every point where an outer wall starts.
  if (preview.seams?.length) {
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(preview.seams, 3));
    lines.seams = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffffff, size: 3, sizeAttenuation: false }));
    lines.seams.frustumCulled = false;
    lines.seams.renderOrder = 2;
    group.add(lines.seams);
  }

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

/** Show or hide one layer type line set up to a global segment boundary end (exclusive). */
function setRangeTo(lines: PreviewLines, f: number, end: number, shown: boolean): void {
  const ex = lines.extrude[f];
  if (!ex) return;
  const local = countLess(lines.featureGlobal[f], end);
  ex.geometry.setDrawRange(0, local * 2);
  ex.visible = shown && local > 0;
}

/**
 * Show the layers up to the selected layer, and the layer types that are not hidden.
 * With sim set, show the path printed up to that time in full color, the rest dim (unless showGhost is off), and the nozzle marker.
 */
export function applyPreviewRange(
  group: THREE.Group,
  layer: number,
  hiddenFeatures: Feature[],
  showGhost = true,
  sim: PreviewSim | null = null,
  showSeams = false,
): void {
  const lines = group.userData.lines as PreviewLines | undefined;
  const p = lines?.source;
  if (!lines || !p || !lines.travel) return;
  const layers = p.layers;
  if (layers.length === 0) return;
  const hidden = new Set<Feature>(hiddenFeatures);
  const n = FEATURES.length;
  const shown = FEATURES.map((f) => !hidden.has(f));
  const travelShown = !hidden.has('Travel');
  /** Seams of the layers up to li. They follow the outer walls when those are hidden. */
  const seamsTo = (li: number) => {
    if (!lines.seams || !p.seams) return;
    const end = layers[li + 1]?.seamStart ?? p.seams.length / 3;
    lines.seams.geometry.setDrawRange(0, end);
    lines.seams.visible = showSeams && !hidden.has('Wall-Outer') && end > 0;
  };

  if (sim && lines.marker && lines.dot && lines.stem && p.segCount > 0) {
    const tl = getPrintTimeline(p, sim.totalSec);
    const s = sampleTimeline(tl, p, sim.time);
    const done = Math.min(p.segCount, s.seg + 1);
    for (let f = 0; f < n; f++) {
      const ex = lines.extrude[f];
      if (!ex) continue;
      const total = lines.featureGlobal[f].length;
      const local = countLess(lines.featureGlobal[f], done);
      ex.geometry.setDrawRange(0, local * 2);
      ex.visible = shown[f] && local > 0;
      const gh = lines.ghost[f];
      if (gh) {
        gh.geometry.setDrawRange(local * 2, Math.max(0, (total - local) * 2));
        gh.visible = showGhost && shown[f] && local < total;
      }
    }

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
    lines.travel.visible = travelShown;

    const [x, y, z] = simPosition(tl, p, sim.time);
    lines.marker.position.set(x, y, 0);
    lines.dot.position.z = z;
    const pos = lines.stem.geometry.getAttribute('position') as THREE.BufferAttribute;
    pos.setXYZ(0, 0, 0, 0);
    pos.setXYZ(1, 0, 0, z);
    pos.needsUpdate = true;
    lines.marker.visible = true;
    placeLayerStart(lines, p, li);
    seamsTo(li);
    return;
  }

  for (let f = 0; f < n; f++) {
    const gh = lines.ghost[f];
    if (gh) gh.visible = false;
  }
  if (lines.marker) lines.marker.visible = false;
  const li = Math.min(layers.length - 1, Math.max(0, Math.round(layer)));
  placeLayerStart(lines, p, li);
  seamsTo(li);
  const next = layers[li + 1];
  const end = next ? next.segStart : p.segCount;
  for (let f = 0; f < n; f++) setRangeTo(lines, f, end, shown[f]);
  const tEnd = next ? next.travelStart : p.travelCount;
  lines.travel.geometry.setDrawRange(0, tEnd * 2);
  lines.travel.visible = travelShown;
}
