// Pre-slice checks: thin walls, overhangs, sharp (knife-like) edges, self-intersections
// and mesh defects. Each issue carries points in world space for the 3D view and one
// suggested one-click fix.
import { analyzeMesh, meshProblemParts } from './repair';
import type { Vec3 } from './types';

export type PreflightKind = 'thin-wall' | 'overhang' | 'sharp-edge' | 'self-intersection' | 'mesh' | 'shells';
export type PreflightFix = 'repair' | 'supports' | 'orient' | 'gap-fill' | 'brim';

export interface PreflightIssue {
  kind: PreflightKind;
  label: string;
  count: number;
  message: string;
  /** World-space points shown on the model. */
  points: Vec3[];
  fix?: PreflightFix;
  fixLabel?: string;
  /** Object that has this issue. */
  objectId?: string;
  objectName?: string;
}

export interface PreflightReport {
  ok: boolean;
  issueCount: number;
  issues: PreflightIssue[];
  triangles: number;
}

export interface PreflightSettings {
  lineWidth: number;
  layerHeight: number;
  supportOverhangAngle: number;
  support: boolean;
  gapFill: boolean;
  adhesion: string;
  brimWidth: number;
}

export const PREFLIGHT_COLORS: Record<PreflightKind, string> = {
  'thin-wall': '#f59e0b',
  overhang: '#a855f7',
  'sharp-edge': '#22d3ee',
  'self-intersection': '#ef4444',
  mesh: '#ef4444',
  shells: '#fb923c',
};

/** Analysis map color modes shown over the model before slicing. */
export type AnalysisMapKind = 'overhang' | 'thickness';

export interface PreflightMap {
  kind: AnalysisMapKind;
  /** World-space triangles (9 floats per triangle). */
  positions: Float32Array;
  /** RGB color per vertex (0 to 1, 3 floats per vertex, same order as positions). */
  colors: Float32Array;
  /** Lower and upper end of the color scale in mm (thickness) or degrees (overhang). */
  min: number;
  max: number;
  /** Short scale labels for the legend, with one color each. */
  legend: { color: string; label: string }[];
}

const MAX_MARKERS = 24;
const MAX_ANALYZE_TRIANGLES = 30000;

type Tri = [Vec3, Vec3, Vec3];

function triAt(p: Float32Array, i: number): Tri {
  const o = i * 9;
  return [
    [p[o], p[o + 1], p[o + 2]],
    [p[o + 3], p[o + 4], p[o + 5]],
    [p[o + 6], p[o + 7], p[o + 8]],
  ];
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function len(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}
function centroid(t: Tri): Vec3 {
  return [(t[0][0] + t[1][0] + t[2][0]) / 3, (t[0][1] + t[1][1] + t[2][1]) / 3, (t[0][2] + t[1][2] + t[2][2]) / 3];
}
function normalOf(t: Tri): { n: Vec3; area: number } {
  const c = cross(sub(t[1], t[0]), sub(t[2], t[0]));
  const l = len(c);
  if (l < 1e-12) return { n: [0, 0, 0], area: 0 };
  return { n: [c[0] / l, c[1] / l, c[2] / l], area: l / 2 };
}

/** True when the ray p + t*dir (t > 0) hits triangle abc. Returns the nearest t or null. */
function rayHit(p: Vec3, dir: Vec3, a: Vec3, b: Vec3, c: Vec3): number | null {
  const e1 = sub(b, a);
  const e2 = sub(c, a);
  const h = cross(dir, e2);
  const det = dot(e1, h);
  if (Math.abs(det) < 1e-12) return null;
  const inv = 1 / det;
  const s = sub(p, a);
  const u = inv * dot(s, h);
  if (u < -1e-9 || u > 1 + 1e-9) return null;
  const q = cross(s, e1);
  const v = inv * dot(dir, q);
  if (v < -1e-9 || u + v > 1 + 1e-9) return null;
  const t = inv * dot(e2, q);
  return t > 1e-6 ? t : null;
}

function addPoints(out: Vec3[], p: Vec3, stride: number): void {
  if (out.length >= MAX_MARKERS) return;
  // Spread markers over the whole model instead of only the first triangles.
  if (out.length === 0 || out.length % stride === 0) out.push(p);
}

/** Thickest solid along the inward normal of each sampled triangle. Very small values are thin walls. */
function thinWallCheck(pos: Float32Array, minWall: number, objectId?: string, objectName?: string): PreflightIssue | null {
  const count = Math.floor(pos.length / 9);
  if (count === 0) return null;
  const stride = Math.max(1, Math.floor(count / 2500));
  let flagged = 0;
  const points: Vec3[] = [];
  for (let i = 0; i < count; i += stride) {
    const t = triAt(pos, i);
    const { n } = normalOf(t);
    if (len(n) < 0.5) continue;
    const c = centroid(t);
    // Start just inside the face so the triangle itself is not hit.
    const origin: Vec3 = [c[0] - n[0] * 1e-4, c[1] - n[1] * 1e-4, c[2] - n[2] * 1e-4];
    const dir: Vec3 = [-n[0], -n[1], -n[2]];
    let nearest = Infinity;
    for (let j = 0; j < count; j++) {
      if (j === i) continue;
      const u = triAt(pos, j);
      const hit = rayHit(origin, dir, u[0], u[1], u[2]);
      if (hit !== null && hit < nearest) {
        nearest = hit;
        if (nearest < minWall) break;
      }
    }
    if (nearest < minWall) {
      flagged++;
      addPoints(points, c, stride);
    }
  }
  if (flagged === 0) return null;
  const wall = Math.round(minWall * 100) / 100;
  return {
    kind: 'thin-wall',
    label: 'Thin walls',
    count: flagged,
    message: `${flagged} face${flagged === 1 ? '' : 's'} look thinner than about ${wall} mm (two line widths). They can print with gaps or weak walls.`,
    points,
    ...(objectId ? { objectId } : {}),
    ...(objectName ? { objectName } : {}),
  };
}

/** Downward faces that tilt past the support angle and sit above the bed. */
function overhangCheck(
  pos: Float32Array,
  angleDeg: number,
  settings: PreflightSettings,
  objectId?: string,
  objectName?: string,
): PreflightIssue | null {
  const angle = Math.max(5, Math.min(85, angleDeg));
  const limit = Math.sin((angle * Math.PI) / 180);
  const count = Math.floor(pos.length / 9);
  const stride = Math.max(1, Math.floor(count / 2500));
  let faces = 0;
  let areaSum = 0;
  const points: Vec3[] = [];
  for (let i = 0; i < count; i += stride) {
    const t = triAt(pos, i);
    const { n, area } = normalOf(t);
    if (area <= 1e-9) continue;
    if (n[2] >= -limit) continue;
    // A downward face that touches the bed does not need support.
    const minZ = Math.min(t[0][2], t[1][2], t[2][2]);
    if (minZ <= 0.06) continue;
    faces++;
    areaSum += area;
    addPoints(points, centroid(t), stride);
  }
  if (faces === 0) return null;
  const area = Math.round(areaSum * 10) / 10;
  let fix: PreflightFix | undefined;
  let fixLabel: string | undefined;
  if (!settings.support) {
    fix = 'supports';
    fixLabel = 'Turn on supports';
  } else {
    fix = 'orient';
    fixLabel = 'Auto-orient';
  }
  return {
    kind: 'overhang',
    label: 'Overhangs',
    count: faces,
    message: `${faces} downward face${faces === 1 ? '' : 's'} (${area} mm²) tilt past ${angle}° from vertical above the bed.`,
    points,
    fix,
    fixLabel,
    ...(objectId ? { objectId } : {}),
    ...(objectName ? { objectName } : {}),
  };
}

function edgeKey(p: Vec3): string {
  const q = (v: number) => Math.round(v * 1000);
  return `${q(p[0])},${q(p[1])},${q(p[2])}`;
}

/** Edges where two faces meet at a very small inside angle (a knife edge or spike). */
function sharpEdgeCheck(pos: Float32Array, objectId?: string, objectName?: string): PreflightIssue | null {
  const count = Math.floor(pos.length / 9);
  const stride = Math.max(1, Math.floor(count / 4000));
  type Edge = { a: Vec3; b: Vec3; faces: { n: Vec3; tri: number }[] };
  const edges = new Map<string, Edge>();
  for (let i = 0; i < count; i += stride) {
    const t = triAt(pos, i);
    const { n, area } = normalOf(t);
    if (area <= 1e-10) continue;
    for (let k = 0; k < 3; k++) {
      const a = t[k];
      const b = t[(k + 1) % 3];
      const ka = edgeKey(a);
      const kb = edgeKey(b);
      const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      let e = edges.get(key);
      if (!e) {
        e = { a, b, faces: [] };
        edges.set(key, e);
      }
      if (e.faces.length < 2) e.faces.push({ n, tri: i });
    }
  }
  let sharp = 0;
  const points: Vec3[] = [];
  for (const e of edges.values()) {
    if (e.faces.length !== 2) continue;
    if (e.faces[0].tri === e.faces[1].tri) continue;
    const d = Math.max(-1, Math.min(1, dot(e.faces[0].n, e.faces[1].n)));
    const normalAngle = (Math.acos(d) * 180) / Math.PI;
    const insideAngle = 180 - normalAngle;
    // Faces that are flat (inside angle ~180) are normal. An inside angle under 20 degrees is a sharp blade or spike.
    if (insideAngle >= 20) continue;
    const edgeLen = len(sub(e.b, e.a));
    if (edgeLen < 1e-6) continue;
    sharp++;
    addPoints(points, [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, (e.a[2] + e.b[2]) / 2], 1);
  }
  if (sharp === 0) return null;
  return {
    kind: 'sharp-edge',
    label: 'Sharp edges',
    count: sharp,
    message: `${sharp} edge${sharp === 1 ? '' : 's'} meet at a very sharp angle (under 20°). Thin blades and spikes can fail to slice or break off.`,
    points,
    fix: 'repair',
    fixLabel: 'Repair mesh',
    ...(objectId ? { objectId } : {}),
    ...(objectName ? { objectName } : {}),
  };
}

function meshChecks(pos: Float32Array, objectId?: string, objectName?: string): PreflightIssue[] {
  const count = Math.floor(pos.length / 9);
  const points: Vec3[] = [];
  for (let i = 0; i < count && points.length < 8; i += Math.max(1, Math.floor(count / 8))) {
    points.push(centroid(triAt(pos, i)));
  }
  const base = {
    points,
    fix: 'repair' as const,
    fixLabel: 'Repair mesh',
    ...(objectId ? { objectId } : {}),
    ...(objectName ? { objectName } : {}),
  };
  if (count > MAX_ANALYZE_TRIANGLES) {
    return [];
  }
  const r = analyzeMesh(pos);
  const issues: PreflightIssue[] = [];
  if (r.selfIntersections > 0) {
    issues.push({
      kind: 'self-intersection',
      label: 'Self-intersections',
      count: r.selfIntersections,
      message: `${r.selfIntersections} pair${r.selfIntersections === 1 ? '' : 's'} of faces pass through each other. Slicers can drop or misread this area.`,
      ...base,
    });
  }
  const parts = meshProblemParts(r);
  if (!r.ok || parts.length > 0) {
    const countIssues =
      r.holes + r.boundaryEdges + r.nonManifoldEdges + r.duplicateTriangles + r.degenerateTriangles + (r.insideOut ? 1 : 0) + (r.inconsistentEdges > 0 ? 1 : 0);
    issues.push({
      kind: 'mesh',
      label: 'Mesh problems',
      count: countIssues,
      message: `${parts.join(', ') || 'The mesh is not closed and clean'}. Run Repair before you slice.`,
      ...base,
    });
  }
  if (r.shells > 1) {
    issues.push({
      kind: 'shells',
      label: 'Separate shells',
      count: r.shells - 1,
      message: `${r.shells} separate closed shells were found. If this should be one solid, split it or check for loose parts inside it.`,
      ...base,
      fix: undefined,
      fixLabel: undefined,
    });
  }
  return issues;
}

/** Run all geometry checks on one mesh (world-space triangles). */
export function preflightMesh(
  pos: Float32Array,
  settings: PreflightSettings,
  objectId?: string,
  objectName?: string,
): PreflightReport {
  const triangles = Math.floor(pos.length / 9);
  const issues: PreflightIssue[] = [];
  if (triangles === 0) return { ok: true, issueCount: 0, issues, triangles: 0 };
  issues.push(...meshChecks(pos, objectId, objectName));
  const minWall = Math.max(0.2, settings.lineWidth * 2);
  const thin = thinWallCheck(pos, minWall, objectId, objectName);
  if (thin) {
    if (!settings.gapFill) {
      thin.fix = 'gap-fill';
      thin.fixLabel = 'Turn on gap fill';
    } else if (settings.adhesion !== 'brim' || settings.brimWidth < 5) {
      thin.fix = 'brim';
      thin.fixLabel = 'Add brim';
    }
    issues.push(thin);
  }
  const overhang = overhangCheck(pos, settings.supportOverhangAngle, settings, objectId, objectName);
  if (overhang) issues.push(overhang);
  const sharp = sharpEdgeCheck(pos, objectId, objectName);
  if (sharp) issues.push(sharp);
  return {
    ok: issues.length === 0,
    issueCount: issues.reduce((sum, i) => sum + i.count, 0),
    issues,
    triangles,
  };
}

// ---- Auto-orient: pick the face to put on the bed with the least overhang area. ----

function quatAlign(from: Vec3, to: Vec3): [number, number, number, number] {
  const d = Math.max(-1, Math.min(1, dot(from, to)));
  if (d > 0.999999) return [1, 0, 0, 0];
  if (d < -0.999999) {
    // 180 degrees: use any axis at right angles to from.
    const axis: Vec3 = Math.abs(from[0]) < 0.9 ? cross(from, [1, 0, 0]) : cross(from, [0, 1, 0]);
    const l = len(axis) || 1;
    return [0, axis[0] / l, axis[1] / l, axis[2] / l];
  }
  const c = cross(from, to);
  const q: [number, number, number, number] = [1 + d, c[0], c[1], c[2]];
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

function rotateVec(v: Vec3, q: [number, number, number, number]): Vec3 {
  const [w, x, y, z] = q;
  // v' = v + w * t + cross(q.xyz, t), where t = 2 * cross(q.xyz, v).
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  return [
    v[0] + w * tx + (y * tz - z * ty),
    v[1] + w * ty + (z * tx - x * tz),
    v[2] + w * tz + (x * ty - y * tx),
  ];
}

export interface OrientChoice {
  /** World-space face normal to set on the bed. */
  normal: Vec3;
  /** Downward area (mm²) above the bed after this choice. */
  overhangArea: number;
  height: number;
}

/**
 * Choose which face direction to put on the bed. It puts the largest flat faces down
 * first, then picks the one with the least overhang area above the bed, then the lowest height.
 */
export function chooseOrientation(pos: Float32Array, overhangAngleDeg = 50): OrientChoice | null {
  const count = Math.floor(pos.length / 9);
  if (count === 0) return null;
  const stride = Math.max(1, Math.floor(count / 1500));
  const limit = Math.sin((Math.max(5, Math.min(85, overhangAngleDeg)) * Math.PI) / 180);
  const down: Vec3 = [0, 0, -1];
  // Candidate face normals, grouped by direction.
  type Cand = { n: Vec3; area: number };
  const candidates = new Map<string, Cand>();
  let totalArea = 0;
  for (let i = 0; i < count; i += stride) {
    const { n, area } = normalOf(triAt(pos, i));
    if (area <= 1e-9) continue;
    totalArea += area;
    const key = `${Math.round(n[0] * 500)},${Math.round(n[1] * 500)},${Math.round(n[2] * 500)}`;
    const hit = candidates.get(key);
    if (hit) hit.area += area;
    else candidates.set(key, { n, area });
  }
  if (candidates.size === 0) return null;
  const list = [...candidates.values()].sort((a, b) => b.area - a.area).slice(0, 18);
  // Always try the six axis directions too: a flat face on any axis is a good base.
  for (const n of [
    [0, 0, -1],
    [0, 0, 1],
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
  ] as Vec3[]) {
    const key = `${Math.round(n[0] * 500)},${Math.round(n[1] * 500)},${Math.round(n[2] * 500)}`;
    if (!candidates.has(key)) list.push({ n, area: totalArea * 0.001 });
  }
  let best: (OrientChoice & { contact: number }) | null = null;
  for (const cand of list) {
    const q = quatAlign(cand.n, down);
    let minZ = Infinity;
    let maxZ = -Infinity;
    const rotated: { n: Vec3; c: Vec3; area: number; z: number }[] = [];
    for (let i = 0; i < count; i += stride) {
      const t = triAt(pos, i);
      const { n, area } = normalOf(t);
      if (area <= 1e-9) continue;
      const rn = rotateVec(n, q);
      const rc = rotateVec(centroid(t), q);
      for (const v of t) {
        const z = rotateVec(v, q)[2];
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      rotated.push({ n: rn, c: rc, area, z: rc[2] });
    }
    if (!Number.isFinite(minZ)) continue;
    let overhangArea = 0;
    let contact = 0;
    for (const r of rotated) {
      const z = r.z - minZ;
      if (r.n[2] < -limit && z > 0.06) overhangArea += r.area;
      if (r.n[2] < -0.995 && z <= 0.06) contact += r.area;
    }
    const choice = { normal: cand.n, overhangArea, height: maxZ - minZ, contact };
    if (
      !best ||
      choice.overhangArea < best.overhangArea - 0.01 ||
      (Math.abs(choice.overhangArea - best.overhangArea) <= 0.01 &&
        (choice.height < best.height - 0.01 ||
          (Math.abs(choice.height - best.height) <= 0.01 && choice.contact > best.contact)))
    ) {
      best = choice;
    }
  }
  if (!best) return null;
  return { normal: best.normal, overhangArea: best.overhangArea, height: best.height };
}


// ---- Analysis maps: overhang and wall thickness colors for the pre-slice view. ----

function rgbColor(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function mixColor(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  const k = Math.max(0, Math.min(1, t));
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

/** Build the colored triangle map for one world-space mesh. Null when the mesh is empty. */
export function analysisMap(
  pos: Float32Array,
  kind: AnalysisMapKind,
  settings: Pick<PreflightSettings, 'lineWidth' | 'supportOverhangAngle'>,
): PreflightMap | null {
  const count = Math.floor(pos.length / 9);
  if (count === 0) return null;
  if (kind === 'overhang') {
    const angle = Math.max(5, Math.min(85, settings.supportOverhangAngle));
    const limit = Math.sin((angle * Math.PI) / 180);
    const positions = new Float32Array(count * 9);
    const colors = new Float32Array(count * 9);
    const up = rgbColor('#64748b');
    const safe = rgbColor('#38bdf8');
    const warn = rgbColor('#f59e0b');
    const bad = rgbColor('#ef4444');
    for (let i = 0; i < count; i++) {
      const t = triAt(pos, i);
      const { n, area } = normalOf(t);
      let c: [number, number, number] = up;
      if (area > 1e-9 && n[2] < 0) {
        const minZ = Math.min(t[0][2], t[1][2], t[2][2]);
        const down = -n[2];
        if (minZ <= 0.06) c = safe;
        else if (down > limit) {
          const k = Math.max(0, Math.min(1, (down - limit) / Math.max(1e-6, 1 - limit)));
          c = mixColor(warn, bad, k);
        } else {
          // Below the overhang angle: show the margin before it needs support.
          c = mixColor(safe, warn, down / Math.max(1e-6, limit));
        }
      }
      positions.set(pos.subarray(i * 9, i * 9 + 9), i * 9);
      for (let v = 0; v < 3; v++) {
        colors[i * 9 + v * 3] = c[0];
        colors[i * 9 + v * 3 + 1] = c[1];
        colors[i * 9 + v * 3 + 2] = c[2];
      }
    }
    return {
      kind,
      positions,
      colors,
      min: 0,
      max: angle,
      legend: [
        { color: '#64748b', label: 'Up-facing' },
        { color: '#38bdf8', label: 'Down, safe angle' },
        { color: '#ef4444', label: `Overhang past ${angle}°` },
      ],
    };
  }

  // Thickness map: measure the solid along the inward normal of sampled triangles.
  const minWall = Math.max(0.2, settings.lineWidth * 2);
  const cap = Math.max(8, minWall * 3);
  const stride = Math.max(1, Math.floor(count / 900));
  const sampled: number[] = [];
  for (let i = 0; i < count; i += stride) sampled.push(i);
  const positions = new Float32Array(sampled.length * 9);
  const colors = new Float32Array(sampled.length * 9);
  const red = rgbColor('#ef4444');
  const amber = rgbColor('#f59e0b');
  const green = rgbColor('#22c55e');
  for (let k = 0; k < sampled.length; k++) {
    const i = sampled[k];
    const t = triAt(pos, i);
    const { n } = normalOf(t);
    const c = centroid(t);
    let thickness = cap;
    if (len(n) >= 0.5) {
      const origin: Vec3 = [c[0] - n[0] * 1e-4, c[1] - n[1] * 1e-4, c[2] - n[2] * 1e-4];
      const dir: Vec3 = [-n[0], -n[1], -n[2]];
      for (let j = 0; j < count; j++) {
        if (j === i) continue;
        const u = triAt(pos, j);
        const hit = rayHit(origin, dir, u[0], u[1], u[2]);
        if (hit !== null && hit < thickness) {
          thickness = Math.min(cap, hit);
          if (thickness <= minWall * 0.25) break;
        }
      }
    }
    positions.set(pos.subarray(i * 9, i * 9 + 9), k * 9);
    let col: [number, number, number];
    if (thickness <= minWall) col = mixColor(red, amber, Math.max(0, thickness / minWall) * 0.35);
    else col = mixColor(amber, green, Math.min(1, (thickness - minWall) / Math.max(0.1, cap - minWall)));
    for (let v = 0; v < 3; v++) {
      colors[k * 9 + v * 3] = col[0];
      colors[k * 9 + v * 3 + 1] = col[1];
      colors[k * 9 + v * 3 + 2] = col[2];
    }
  }
  return {
    kind,
    positions,
    colors,
    min: minWall,
    max: cap,
    legend: [
      { color: '#ef4444', label: `< ${minWall.toFixed(2)} mm (thin)` },
      { color: '#f59e0b', label: 'Medium' },
      { color: '#22c55e', label: `≥ ${cap} mm` },
    ],
  };
}
