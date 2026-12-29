// Painted surface colors for the built-in slicer.
// Paint groups hold world-space triangles with a color (9 numbers per triangle).
// The slicer asks for the color of a side wall segment (from painted faces that cross the
// layer plane) and for the color of a solid fill point on a painted top or bottom face.
import { normalizeHex, type PaintTriangles } from './paint';

interface PaintTri {
  color: string;
  v: Float32Array; // 9 numbers
  minZ: number;
  maxZ: number;
  nx: number;
  ny: number;
  nz: number;
}

/** Where a painted face crosses a layer plane, as a 2D line segment. */
export interface SideSegment {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  ux: number; // unit direction
  uy: number;
  color: string;
}

/** True when (x, y) lies inside the XY outline of the triangle (edges count as inside). */
function coversXY(t: PaintTri, x: number, y: number): boolean {
  const v = t.v;
  const d1 = (x - v[0]) * (v[4] - v[1]) - (y - v[1]) * (v[3] - v[0]);
  const d2 = (x - v[3]) * (v[7] - v[4]) - (y - v[4]) * (v[6] - v[3]);
  const d3 = (x - v[6]) * (v[1] - v[7]) - (y - v[7]) * (v[0] - v[6]);
  const neg = d1 < -1e-9 || d2 < -1e-9 || d3 < -1e-9;
  const pos = d1 > 1e-9 || d2 > 1e-9 || d3 > 1e-9;
  return !(neg && pos);
}

/** Height of the triangle plane at (x, y). */
function planeZ(t: PaintTri, x: number, y: number): number {
  const v = t.v;
  return v[2] - (t.nx * (x - v[0]) + t.ny * (y - v[1])) / t.nz;
}

export class PaintSurface {
  private readonly tris: PaintTri[] = [];

  constructor(groups: PaintTriangles[] | undefined) {
    for (const g of groups ?? []) {
      const color = normalizeHex(g.color);
      if (!color) continue;
      const p = g.positions;
      for (let i = 0; i + 8 < p.length; i += 9) {
        const ax = p[i];
        const ay = p[i + 1];
        const az = p[i + 2];
        const bx = p[i + 3];
        const by = p[i + 4];
        const bz = p[i + 5];
        const cx = p[i + 6];
        const cy = p[i + 7];
        const cz = p[i + 8];
        const ux = bx - ax;
        const uy = by - ay;
        const uz = bz - az;
        const vx = cx - ax;
        const vy = cy - ay;
        const vz = cz - az;
        const nx = uy * vz - uz * vy;
        const ny = uz * vx - ux * vz;
        const nz = ux * vy - uy * vx;
        const len = Math.hypot(nx, ny, nz);
        if (len < 1e-12) continue;
        this.tris.push({
          color,
          v: Float32Array.from([ax, ay, az, bx, by, bz, cx, cy, cz]),
          minZ: Math.min(az, bz, cz),
          maxZ: Math.max(az, bz, cz),
          nx: nx / len,
          ny: ny / len,
          nz: nz / len,
        });
      }
    }
  }

  get isEmpty(): boolean {
    return this.tris.length === 0;
  }

  /** Painted faces that cross the horizontal plane at height z. */
  sideSegments(z: number): SideSegment[] {
    const out: SideSegment[] = [];
    const eps = 1e-6;
    for (const t of this.tris) {
      if (t.minZ >= z - eps || t.maxZ <= z + eps) continue;
      const v = t.v;
      const xs: number[] = [];
      const ys: number[] = [];
      for (let e = 0; e < 3; e++) {
        const i = e * 3;
        const j = ((e + 1) % 3) * 3;
        const d1 = v[i + 2] - z;
        const d2 = v[j + 2] - z;
        if (d1 * d2 < 0) {
          const f = d1 / (d1 - d2);
          xs.push(v[i] + (v[j] - v[i]) * f);
          ys.push(v[i + 1] + (v[j + 1] - v[i + 1]) * f);
        }
      }
      if (xs.length !== 2) continue;
      const dx = xs[1] - xs[0];
      const dy = ys[1] - ys[0];
      const len = Math.hypot(dx, dy);
      if (len < 1e-6) continue;
      out.push({ ax: xs[0], ay: ys[0], bx: xs[1], by: ys[1], ux: dx / len, uy: dy / len, color: t.color });
    }
    return out;
  }

  /** Color of the topmost painted face that looks up and covers (x, y) from zMin up to zMax. */
  topColor(x: number, y: number, zMin: number, zMax = Infinity): string | null {
    let bestZ = -Infinity;
    let best: string | null = null;
    for (const t of this.tris) {
      if (t.nz < 0.02) continue;
      if (t.maxZ < zMin - 1e-3) continue;
      if (!coversXY(t, x, y)) continue;
      const z = planeZ(t, x, y);
      if (z < zMin - 1e-3 || z > zMax + 1e-3) continue;
      if (z > bestZ) {
        bestZ = z;
        best = t.color;
      }
    }
    return best;
  }

  /** Color of the lowest painted face that looks down and covers (x, y) from zMax down to zMin. */
  bottomColor(x: number, y: number, zMax: number, zMin = -Infinity): string | null {
    let bestZ = Infinity;
    let best: string | null = null;
    for (const t of this.tris) {
      if (t.nz > -0.02) continue;
      if (t.minZ > zMax + 1e-3) continue;
      if (!coversXY(t, x, y)) continue;
      const z = planeZ(t, x, y);
      if (z > zMax + 1e-3 || z < zMin - 1e-3) continue;
      if (z < bestZ) {
        bestZ = z;
        best = t.color;
      }
    }
    return best;
  }
}

/**
 * Color of the painted side face next to a wall segment, or null for the base color.
 * The segment and the painted section line must run in about the same direction and
 * lie within maxDist of each other.
 */
export function segmentColor(
  segs: SideSegment[],
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  maxDist: number,
): string | null {
  if (segs.length === 0) return null;
  const lx = x2 - x1;
  const ly = y2 - y1;
  const len = Math.hypot(lx, ly);
  if (len < 1e-9) return null;
  const dx = lx / len;
  const dy = ly / len;
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  let best: string | null = null;
  let bestD = maxDist;
  for (const s of segs) {
    // Same line direction, within about 37 degrees.
    if (Math.abs(dx * s.ux + dy * s.uy) < 0.8) continue;
    const ex = s.bx - s.ax;
    const ey = s.by - s.ay;
    const el = ex * ex + ey * ey;
    const tp = el > 0 ? Math.max(0, Math.min(1, ((mx - s.ax) * ex + (my - s.ay) * ey) / el)) : 0;
    const d = Math.hypot(mx - (s.ax + tp * ex), my - (s.ay + tp * ey));
    if (d <= bestD) {
      bestD = d;
      best = s.color;
    }
  }
  return best;
}
