// Engineering helpers: assembly joints, configurations, drawings, beam checks, generative lightening and CAM.
import type { Manifold } from 'manifold-3d';
import { getKernel } from './kernel';
import { shellManifold } from './cad';
import type { Vec3 } from './types';

// ---------- Assembly joints ----------
export type JointKind = 'fixed' | 'distance' | 'angle';

export interface AssemblyJoint {
  id: string;
  kind: JointKind;
  a: string;
  b: string;
  /** Distance in mm for a distance joint, angle in degrees for an angle joint. */
  value: number;
  /** Offset from A to B for a fixed joint. */
  offset?: Vec3;
}

export interface JointPose {
  id: string;
  position: Vec3;
  rotation: Vec3;
}

/** Solve fixed, distance and angle joints in order. A is the anchor and B follows it. */
export function solveAssemblyJoints<T extends JointPose>(objects: T[], joints: AssemblyJoint[]): T[] {
  const out = objects.map((o) => ({
    ...o,
    position: [...o.position] as Vec3,
    rotation: [...o.rotation] as Vec3,
  }));
  const byId = new Map(out.map((o) => [o.id, o]));
  // Two passes let a chain (A-B, B-C) settle.
  for (let pass = 0; pass < 2; pass++) {
    for (const j of joints) {
      const a = byId.get(j.a);
      const b = byId.get(j.b);
      if (!a || !b || a === b) continue;
      if (j.kind === 'fixed') {
        const off = j.offset ?? [0, 0, 0];
        b.position = [a.position[0] + off[0], a.position[1] + off[1], a.position[2] + off[2]];
        b.rotation = [...a.rotation] as Vec3;
      } else if (j.kind === 'distance') {
        const dx = b.position[0] - a.position[0];
        const dy = b.position[1] - a.position[1];
        const dz = b.position[2] - a.position[2];
        const len = Math.hypot(dx, dy, dz);
        const u: Vec3 = len > 1e-6 ? [dx / len, dy / len, dz / len] : [1, 0, 0];
        const d = Math.max(0.01, Number.isFinite(j.value) ? j.value : 10);
        b.position = [a.position[0] + u[0] * d, a.position[1] + u[1] * d, a.position[2] + u[2] * d];
      } else {
        const deg = Number.isFinite(j.value) ? j.value : 0;
        b.rotation = [b.rotation[0], b.rotation[1], a.rotation[2] + deg];
      }
    }
  }
  return out;
}

// ---------- Configurations ----------
export interface ConfigurationObject {
  id: string;
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
  visible: boolean;
  color: string;
}

export interface Configuration {
  id: string;
  name: string;
  objects: ConfigurationObject[];
}

export interface ConfigurableObject extends JointPose {
  visible: boolean;
  scale: Vec3;
  color: string;
}

export function captureConfiguration(id: string, name: string, objects: ConfigurableObject[]): Configuration {
  return {
    id,
    name,
    objects: objects.map((o) => ({
      id: o.id,
      position: [...o.position] as Vec3,
      rotation: [...o.rotation] as Vec3,
      scale: [...o.scale] as Vec3,
      visible: o.visible,
      color: o.color,
    })),
  };
}

/** Apply a saved configuration to the objects that still exist. */
export function applyConfiguration<T extends ConfigurableObject>(objects: T[], config: Configuration): T[] {
  const map = new Map(config.objects.map((o) => [o.id, o]));
  return objects.map((o) => {
    const saved = map.get(o.id);
    if (!saved) return o;
    return {
      ...o,
      position: [...saved.position] as Vec3,
      rotation: [...saved.rotation] as Vec3,
      scale: [...saved.scale] as Vec3,
      visible: saved.visible,
      color: saved.color,
    };
  });
}

// ---------- Drawing ----------
export interface DrawingPart {
  name: string;
  /** World-space triangle positions (9 numbers per triangle). */
  triangles: Float32Array;
}

interface Bounds {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

function boundsOf(parts: DrawingPart[]): Bounds {
  const b: Bounds = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
  for (const part of parts) {
    const t = part.triangles;
    for (let i = 0; i + 2 < t.length; i += 3) {
      b.minX = Math.min(b.minX, t[i]);
      b.maxX = Math.max(b.maxX, t[i]);
      b.minY = Math.min(b.minY, t[i + 1]);
      b.maxY = Math.max(b.maxY, t[i + 1]);
      b.minZ = Math.min(b.minZ, t[i + 2]);
      b.maxZ = Math.max(b.maxZ, t[i + 2]);
    }
  }
  if (!Number.isFinite(b.minX)) return { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 };
  return b;
}

function edgeLines(parts: DrawingPart[], project: (x: number, y: number, z: number) => [number, number]): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const part of parts) {
    const t = part.triangles;
    for (let i = 0; i + 8 < t.length; i += 9) {
      const pts: [number, number][] = [];
      for (let k = 0; k < 3; k++) pts.push(project(t[i + k * 3], t[i + k * 3 + 1], t[i + k * 3 + 2]));
      for (let k = 0; k < 3; k++) {
        const p = pts[k];
        const q = pts[(k + 1) % 3];
        const k1 = `${p[0].toFixed(2)},${p[1].toFixed(2)}|${q[0].toFixed(2)},${q[1].toFixed(2)}`;
        const k2 = `${q[0].toFixed(2)},${q[1].toFixed(2)}|${p[0].toFixed(2)},${p[1].toFixed(2)}`;
        if (seen.has(k1) || seen.has(k2) || k1 === k2) continue;
        seen.add(k1);
        lines.push(`<line x1="${p[0].toFixed(2)}" y1="${p[1].toFixed(2)}" x2="${q[0].toFixed(2)}" y2="${q[1].toFixed(2)}"/>`);
      }
    }
  }
  return lines.join('');
}

/** Projected three-view drawing (top, front, right) with overall dimensions as SVG text. */
export function drawingSvg(parts: DrawingPart[], title = 'MeshSlice drawing'): string {
  const b = boundsOf(parts);
  const dx = Math.max(0.01, b.maxX - b.minX);
  const dy = Math.max(0.01, b.maxY - b.minY);
  const dz = Math.max(0.01, b.maxZ - b.minZ);
  const gap = Math.max(dx, dy, dz) * 0.18 + 12;
  const margin = 46;
  const topW = dx;
  const topH = dy;
  const sideW = dy;
  const sideH = dz;
  const frontW = dx;
  const frontH = dz;
  const totalW = Math.max(topW + gap + sideW, frontW);
  const totalH = topH + gap + frontH;
  const width = totalW + margin * 2;
  const height = totalH + margin * 2 + 22;
  const topX = margin;
  const topY = margin;
  const frontX = margin;
  const frontY = margin + topH + gap;
  const sideX = margin + topW + gap;
  const sideY = margin + topH + gap;
  // Top view: X right, Y up. Front view: X right, Z up. Right view: Y right, Z up.
  const topProj = (x: number, y: number, _z: number): [number, number] => [topX + (x - b.minX), topY + (b.maxY - y)];
  const frontProj = (x: number, _y: number, z: number): [number, number] => [frontX + (x - b.minX), frontY + (b.maxZ - z)];
  const sideProj = (_x: number, y: number, z: number): [number, number] => [sideX + (y - b.minY), sideY + (b.maxZ - z)];
  const dim = (x1: number, y1: number, x2: number, y2: number, text: string) => {
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    return (
      `<line class="dim" x1="${x1.toFixed(2)}" y1="${y1.toFixed(2)}" x2="${x2.toFixed(2)}" y2="${y2.toFixed(2)}"/>` +
      `<text x="${mx.toFixed(2)}" y="${(my - 3).toFixed(2)}" text-anchor="middle">${text}</text>`
    );
  };
  const svg: string[] = [];
  svg.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width.toFixed(1)}" height="${height.toFixed(1)}" viewBox="0 0 ${width.toFixed(1)} ${height.toFixed(1)}">`);
  svg.push('<style>line{stroke:#111;stroke-width:0.35}line.dim{stroke:#2563eb;stroke-width:0.25}text{font:5px sans-serif;fill:#111}</style>');
  svg.push(`<rect width="100%" height="100%" fill="#fff"/>`);
  svg.push(`<text x="${margin}" y="${(height - 10).toFixed(1)}" style="font:7px sans-serif">${title.replace(/[<>&]/g, '')}</text>`);
  svg.push('<g class="top">', edgeLines(parts, topProj), '</g>');
  svg.push('<g class="front">', edgeLines(parts, frontProj), '</g>');
  svg.push('<g class="right">', edgeLines(parts, sideProj), '</g>');
  svg.push('<text x="' + topX + '" y="' + (topY - 8) + '" style="font:5px sans-serif">Top</text>');
  svg.push('<text x="' + frontX + '" y="' + (frontY - 5) + '" style="font:5px sans-serif">Front</text>');
  svg.push('<text x="' + sideX + '" y="' + (sideY - 5) + '" style="font:5px sans-serif">Right</text>');
  svg.push(dim(topX, margin - 14, topX + dx, margin - 14, `${dx.toFixed(1)} mm`));
  svg.push(dim(topX - 14, topY, topX - 14, topY + dy, `${dy.toFixed(1)} mm`));
  svg.push(dim(frontX, frontY + dz + 12, frontX + dx, frontY + dz + 12, `${dx.toFixed(1)} mm`));
  svg.push(dim(sideX + dy + 12, sideY, sideX + dy + 12, sideY + dz, `${dz.toFixed(1)} mm`));
  svg.push('</svg>');
  return svg.join('\n');
}

// ---------- Beam simulation ----------
export type SimulationMaterial = 'pla' | 'petg' | 'abs' | 'nylon';

export const SIMULATION_MATERIALS: Record<SimulationMaterial, { label: string; modulusMpa: number; yieldMpa: number; density: number }> = {
  pla: { label: 'PLA', modulusMpa: 3500, yieldMpa: 50, density: 1.24e-3 },
  petg: { label: 'PETG', modulusMpa: 2200, yieldMpa: 50, density: 1.27e-3 },
  abs: { label: 'ABS', modulusMpa: 2300, yieldMpa: 40, density: 1.04e-3 },
  nylon: { label: 'Nylon', modulusMpa: 1800, yieldMpa: 70, density: 1.14e-3 },
};

export interface BeamInput {
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  loadN: number;
  material: SimulationMaterial;
}

export interface BeamResult {
  stressMpa: number;
  deflectionMm: number;
  safetyFactor: number;
  massG: number;
  ok: boolean;
  message: string;
}

/** Cantilever beam check. The beam is fixed at one end and loaded at the other. */
export function beamAnalysis(input: BeamInput): BeamResult {
  const L = Math.max(0.1, Number(input.lengthMm) || 1);
  const w = Math.max(0.1, Number(input.widthMm) || 1);
  const h = Math.max(0.1, Number(input.heightMm) || 1);
  const F = Math.max(0, Number(input.loadN) || 0);
  const mat = SIMULATION_MATERIALS[input.material] ?? SIMULATION_MATERIALS.pla;
  const I = (w * h * h * h) / 12;
  const c = h / 2;
  const stress = F > 0 ? (F * L * c) / I : 0;
  const deflection = F > 0 ? (F * L * L * L) / (3 * mat.modulusMpa * I) : 0;
  const safety = stress > 1e-9 ? mat.yieldMpa / stress : Infinity;
  const massG = L * w * h * mat.density;
  const ok = safety >= 1.5 && deflection <= L / 100;
  const message = ok
    ? 'The beam passes the first check: safety factor 1.5 or more and sag under L/100.'
    : safety < 1.5
      ? 'The beam is weak: the safety factor is under 1.5. Make it thicker or shorter.'
      : 'The beam sags too much: keep the tip sag under L/100. Make it thicker or shorter.';
  return { stressMpa: stress, deflectionMm: deflection, safetyFactor: safety, massG, ok, message };
}

// ---------- Generative design (shell + lightening holes) ----------
export interface GenerativeOptions {
  wall: number;
  spacing: number;
  holeDiameter: number;
}

/** Make a lightened concept from a solid: hollow it and cut a grid of lightening holes through it. */
export function generativeLighten(solid: Manifold, opts: GenerativeOptions): Manifold {
  const wall = Math.max(0.2, Number.isFinite(opts.wall) ? opts.wall : 2);
  const spacing = Math.max(wall * 2, Number.isFinite(opts.spacing) ? opts.spacing : 12);
  const d = Math.max(0.5, Number.isFinite(opts.holeDiameter) ? opts.holeDiameter : Math.min(6, spacing * 0.4));
  const { Manifold } = getKernel();
  const bb = solid.boundingBox();
  const dx = bb.max[0] - bb.min[0];
  const dy = bb.max[1] - bb.min[1];
  const dz = bb.max[2] - bb.min[2];
  let lightened: Manifold;
  try {
    lightened = shellManifold(solid, wall, false);
  } catch {
    lightened = solid;
  }
  const r = d / 2;
  const holes: Manifold[] = [];
  const nx = Math.max(1, Math.floor((dx - 2 * wall) / spacing));
  const ny = Math.max(1, Math.floor((dy - 2 * wall) / spacing));
  if (dx > d + 2 * wall && dy > d + 2 * wall && dz > d + 2 * wall) {
    for (let ix = 0; ix < nx; ix++) {
      for (let iy = 0; iy < ny; iy++) {
        if (holes.length >= 60) break;
        const x = bb.min[0] + wall + ((ix + 0.5) * (dx - 2 * wall)) / nx;
        const y = bb.min[1] + wall + ((iy + 0.5) * (dy - 2 * wall)) / ny;
        const cyl = Manifold.cylinder(dz + 2, r, r, 24, true).translate([x, y, (bb.min[2] + bb.max[2]) / 2]);
        holes.push(cyl);
      }
    }
  }
  if (holes.length === 0) return lightened;
  try {
    let result = lightened;
    for (const hole of holes) result = result.subtract(hole);
    if (!result.isEmpty() && result.volume() < solid.volume() * 0.98) return result;
  } catch {
    // Fall through to the shelled solid.
  }
  return lightened;
}

// ---------- CAM (2.5D contour G-code) ----------
export interface CamOptions {
  toolDiameter: number;
  stepdown: number;
  feed: number;
  plunge: number;
  safeZ: number;
}

function weldKey(x: number, y: number): string {
  return `${Math.round(x * 1000)},${Math.round(y * 1000)}`;
}

/** Intersect a triangle soup with a horizontal plane and join the segments into closed contours. */
export function sliceContoursAtZ(triangles: Float32Array, z: number): [number, number][][] {
  const segments: [number, number, number, number][] = [];
  for (let i = 0; i + 8 < triangles.length; i += 9) {
    const pts: [number, number, number][] = [
      [triangles[i], triangles[i + 1], triangles[i + 2]],
      [triangles[i + 3], triangles[i + 4], triangles[i + 5]],
      [triangles[i + 6], triangles[i + 7], triangles[i + 8]],
    ];
    const hits: [number, number][] = [];
    for (let e = 0; e < 3; e++) {
      const a = pts[e];
      const b = pts[(e + 1) % 3];
      const da = a[2] - z;
      const db = b[2] - z;
      if ((da > 0 && db > 0) || (da < 0 && db < 0)) continue;
      if (Math.abs(da) < 1e-9 && Math.abs(db) < 1e-9) continue;
      if (Math.abs(da - db) < 1e-12) continue;
      const t = da / (da - db);
      if (t < -1e-9 || t > 1 + 1e-9) continue;
      hits.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
    if (hits.length >= 2) segments.push([hits[0][0], hits[0][1], hits[1][0], hits[1][1]]);
  }
  if (segments.length === 0) return [];
  const used = new Uint8Array(segments.length);
  const loops: [number, number][][] = [];
  const segAt = (x: number, y: number): number => {
    const k = weldKey(x, y);
    for (let i = 0; i < segments.length; i++) {
      if (used[i]) continue;
      const s = segments[i];
      if (weldKey(s[0], s[1]) === k) return i * 2;
      if (weldKey(s[2], s[3]) === k) return i * 2 + 1;
    }
    return -1;
  };
  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const s = segments[i];
    const loop: [number, number][] = [
      [s[0], s[1]],
      [s[2], s[3]],
    ];
    let cx = s[2];
    let cy = s[3];
    const startKey = weldKey(s[0], s[1]);
    for (let guard = 0; guard < segments.length + 2; guard++) {
      if (weldKey(cx, cy) === startKey && loop.length > 2) break;
      const found = segAt(cx, cy);
      if (found < 0) break;
      const idx = Math.floor(found / 2);
      const reverse = found % 2 === 1;
      used[idx] = 1;
      const t = segments[idx];
      const nx = reverse ? t[0] : t[2];
      const ny = reverse ? t[1] : t[3];
      loop.push([nx, ny]);
      cx = nx;
      cy = ny;
    }
    if (loop.length >= 4) loops.push(loop);
  }
  return loops;
}

const gfmt = (v: number) => (Math.round(v * 1000) / 1000).toFixed(3);

/** 2.5D contour toolpath: each Z pass follows the model outline, lifts, moves and plunges for the next loop. */
export function camGcode(triangles: Float32Array, opts: CamOptions): string {
  const toolDiameter = Math.max(0.1, Number.isFinite(opts.toolDiameter) ? opts.toolDiameter : 3);
  const stepdown = Math.max(0.05, Number.isFinite(opts.stepdown) ? opts.stepdown : 1);
  const feed = Math.max(1, Number.isFinite(opts.feed) ? opts.feed : 600);
  const plunge = Math.max(1, Number.isFinite(opts.plunge) ? opts.plunge : 180);
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 2; i < triangles.length; i += 3) {
    minZ = Math.min(minZ, triangles[i]);
    maxZ = Math.max(maxZ, triangles[i]);
  }
  if (!Number.isFinite(minZ)) return '';
  const safeZ = Math.max(maxZ + 5, Number.isFinite(opts.safeZ) ? opts.safeZ : 10);
  const out: string[] = [
    '(MeshSlice CAM 2.5D contour)',
    `(tool diameter ${gfmt(toolDiameter)} mm, stepdown ${gfmt(stepdown)} mm)`,
    'G21',
    'G90',
    'G94',
    'G17',
    `G0 Z${gfmt(safeZ)}`,
    'M3 S10000',
  ];
  const height = maxZ - minZ;
  const passes = Math.max(1, Math.ceil(height / stepdown));
  let contoursCut = 0;
  for (let pass = 1; pass <= passes; pass++) {
    const z = Math.min(maxZ - 0.01, minZ + pass * stepdown);
    const loops = sliceContoursAtZ(triangles, z);
    if (loops.length === 0) continue;
    out.push(`(pass ${pass}: Z ${gfmt(z)})`);
    for (const loop of loops) {
      const first = loop[0];
      out.push(`G0 X${gfmt(first[0])} Y${gfmt(first[1])}`);
      out.push('G0 Z' + gfmt(Math.min(safeZ, z + 2)));
      out.push(`G1 Z${gfmt(z)} F${gfmt(plunge)}`);
      for (let i = 1; i < loop.length; i++) {
        out.push(`G1 X${gfmt(loop[i][0])} Y${gfmt(loop[i][1])} F${gfmt(feed)}`);
      }
      out.push(`G0 Z${gfmt(safeZ)}`);
      contoursCut++;
    }
  }
  out.push('M5', `G0 Z${gfmt(safeZ)}`, `(contours cut: ${contoursCut})`, '(end)', 'M2');
  return out.join('\n') + '\n';
}
