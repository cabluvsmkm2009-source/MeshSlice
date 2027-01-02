// Pre-slice checks: thin walls, overhangs, sharp (knife-like) edges, self-intersections
// and mesh defects. Each issue carries points in world space for the 3D view and one
// suggested one-click fix.
import { getKernel } from './kernel';
import { trianglesOfManifold } from './direct';
import { analyzeMesh, meshProblemParts } from './repair-analysis';
import type { Vec3 } from './types';

export type PreflightKind = 'thin-wall' | 'overhang' | 'sharp-edge' | 'self-intersection' | 'mesh' | 'shells';
export type PreflightFix = 'repair' | 'supports' | 'orient' | 'gap-fill' | 'brim' | 'thicken';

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
      r.holes +
      r.boundaryEdges +
      r.nonManifoldEdges +
      r.duplicateTriangles +
      r.degenerateTriangles +
      (r.insideOut ? 1 : 0) +
      (r.inconsistentEdges > 0 ? 1 : 0);
    issues.push({
      kind: 'mesh',
      label: 'Mesh problems',
      count: countIssues,
      message: `${parts.join(', ') || 'The mesh is not closed and clean'}. Run Repair mesh to fix it.`,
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
export function preflightMesh(pos: Float32Array, settings: PreflightSettings, objectId?: string, objectName?: string): PreflightReport {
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
    } else {
      // Gap fill and a brim are already on. The remaining fix is thicker walls.
      thin.fix = 'thicken';
      thin.fixLabel = 'Thicken walls';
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
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}

export interface OrientChoice {
  /** World-space face normal to set on the bed. */
  normal: Vec3;
  /** Downward area (mm²) above the bed after this choice. */
  overhangArea: number;
  height: number;
}

/** Flat places a model can stand on: the faces of its convex hull, largest first. */
function restingFaces(pos: Float32Array, stride: number): { n: Vec3; area: number; tris: [Vec3, Vec3, Vec3][] }[] {
  const points: Vec3[] = [];
  const seen = new Set<string>();
  for (let i = 0; i + 2 < pos.length; i += 3 * stride) {
    const p: Vec3 = [pos[i], pos[i + 1], pos[i + 2]];
    const key = p.map((v) => Math.round(v * 200)).join();
    if (!seen.has(key)) points.push(p);
    seen.add(key);
  }
  const hull = getKernel().Manifold.hull(points);
  const faces: { n: Vec3; area: number; tris: [Vec3, Vec3, Vec3][] }[] = [];
  if (!hull.isEmpty()) {
    const hp = trianglesOfManifold(hull);
    const tris = Array.from({ length: hp.length / 9 }, (_, i) => ({ t: triAt(hp, i), ...normalOf(triAt(hp, i)) }));
    tris.sort((p, q) => q.area - p.area);
    for (const { t, n, area } of tris) {
      if (area <= 1e-9) continue;
      const same = faces.find((f) => dot(f.n, n) > 0.99995);
      if (same) {
        same.area += area;
        same.tris.push(t);
      } else faces.push({ n, area, tris: [t] });
    }
  }
  hull.delete();
  return faces.sort((p, q) => q.area - p.area);
}

/**
 * Choose which face to put on the bed. A model can only stand on the outside faces of its hull, so those are
 * compared by the support they need (overhang area and how high it is), a steady stand, how much
 * touches the bed, and the print height. Places taller than `maxHeight` are used only when nothing else fits.
 */
export function chooseOrientation(pos: Float32Array, overhangAngleDeg = 50, maxHeight = Infinity): OrientChoice | null {
  const count = Math.floor(pos.length / 9);
  if (count === 0) return null;
  const stride = Math.max(1, Math.floor(count / 6000));
  const limit = Math.sin((Math.max(5, Math.min(85, overhangAngleDeg)) * Math.PI) / 180);
  const down: Vec3 = [0, 0, -1];
  const faces: { n: Vec3; c: Vec3; area: number }[] = [];
  let total = 0;
  let volume = 0;
  const heavy: Vec3 = [0, 0, 0];
  for (let i = 0; i < count; i++) {
    const t = triAt(pos, i);
    const v = dot(t[0], cross(t[1], t[2])) / 6;
    volume += v;
    for (let k = 0; k < 3; k++) heavy[k] += (v * (t[0][k] + t[1][k] + t[2][k])) / 4;
    const { n, area } = normalOf(t);
    total += area;
    // A sample is enough for small triangles; a large one always counts.
    if (area <= 1e-9 || (i % stride && area * 2000 < total)) continue;
    faces.push({ n, c: centroid(t), area });
  }
  if (faces.length === 0) return null;
  const share = total / faces.reduce((sum, f) => sum + f.area, 0);
  const centre = heavy.map((v) => v / (volume || 1)) as Vec3;
  // Bases: resting faces, and the six axis directions for models with a round hull.
  const bases = restingFaces(pos, Math.max(1, Math.floor(count / 50_000))).slice(0, 60);
  for (const n of [
    [0, 0, -1],
    [0, 0, 1],
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
  ] as Vec3[]) {
    if (!bases.some((b) => dot(b.n, n) > 0.99995)) bases.push({ n, area: 0, tris: [] });
  }

  let best: (OrientChoice & { cost: number }) | null = null;
  for (const base of bases) {
    const q = quatAlign(base.n, down);
    let minZ = Infinity;
    let maxZ = -Infinity;
    // Third row of the rotation: the height of any point after the turn.
    const up: Vec3 = [rotateVec([1, 0, 0], q)[2], rotateVec([0, 1, 0], q)[2], rotateVec([0, 0, 1], q)[2]];
    for (let i = 0; i + 2 < pos.length; i += 3) {
      const z = up[0] * pos[i] + up[1] * pos[i + 1] + up[2] * pos[i + 2];
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const height = maxZ - minZ;
    let overhangArea = 0;
    let support = 0;
    let contact = 0;
    for (const f of faces) {
      const nz = dot(up, f.n);
      if (nz > -limit) continue;
      const z = dot(up, f.c) - minZ;
      if (z > 0.06) {
        overhangArea += f.area * share;
        support += f.area * share * -nz * z;
      } else if (nz < -0.995) contact += f.area * share;
    }
    const at = rotateVec(centre, q);
    const steady = base.tris.some((t) => {
      const [a, b, c] = t.map((p) => rotateVec(p, q));
      const side = (p: Vec3, r: Vec3) => (r[0] - p[0]) * (at[1] - p[1]) - (r[1] - p[1]) * (at[0] - p[0]);
      const s = [side(a, b), side(b, c), side(c, a)];
      return s.every((v) => v >= -1e-6) || s.every((v) => v <= 1e-6);
    });
    // Everything is measured against the size of the model, so one set of weights works for all sizes.
    const cost =
      (2 * overhangArea) / total +
      support / (total * Math.cbrt(Math.abs(volume) || 1)) +
      (0.15 * height) / Math.sqrt(total) +
      0.3 * Math.max(0, 1 - contact / (0.05 * total)) +
      (steady ? 0 : 1) +
      (height > maxHeight + 0.01 ? 10 : 0);
    if (!best || cost < best.cost - 1e-9) best = { normal: base.n, overhangArea, height, cost };
  }
  return best && { normal: best.normal, overhangArea: best.overhangArea, height: best.height };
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

export interface PlateModel {
  id: string;
  name: string;
  /** Triangles at their place on the plate, 9 numbers each. */
  positions: Float32Array;
}

export interface PlateCheck {
  preflight: PreflightReport;
  /** Analysis map over all models, when one is turned on. */
  map: PreflightMap | null;
}

/** Check every model of a plate. */
export function checkPlateModels(models: PlateModel[], settings: PreflightSettings, map: AnalysisMapKind | 'none'): PlateCheck {
  const reports = models.map((m) => preflightMesh(m.positions, settings, m.id, m.name));
  const issues = reports.flatMap((r) => r.issues);
  const maps = map === 'none' ? [] : models.map((m) => analysisMap(m.positions, map, settings)).filter((m) => m !== null);
  return {
    preflight: {
      ok: issues.length === 0,
      issueCount: issues.reduce((sum, issue) => sum + issue.count, 0),
      issues,
      triangles: reports.reduce((sum, r) => sum + r.triangles, 0),
    },
    map: maps.length ? { ...maps[0], positions: joined(maps.map((m) => m.positions)), colors: joined(maps.map((m) => m.colors)) } : null,
  };
}

function joined(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, a) => n + a.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
