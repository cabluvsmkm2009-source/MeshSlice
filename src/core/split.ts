// Split a model that is too large for the build volume into bed-sized parts, with optional joints.
import type { Manifold, Mat4 } from 'manifold-3d';
import { getKernel } from './kernel';
import { crossSectionPolygons } from './crossSection';
import type { Vec3 } from './types';

type Axis = 0 | 1 | 2;
type Pt = [number, number];
type Poly = Pt[];

/** How two neighbor parts join at a cut: flat faces, pins, tabs, plugs, dowels or snap pins. */
export type JointStyle = 'none' | 'pins' | 'tabs' | 'plug' | 'dowel' | 'snap' | 'dovetail';

export const JOINT_STYLES: { id: JointStyle; label: string; title: string }[] = [
  { id: 'none', label: 'Flat', title: 'Plain cut faces. Glue the parts together.' },
  { id: 'pins', label: 'Pins', title: 'Round pins in one part fit into matching holes in the other part.' },
  { id: 'tabs', label: 'Tabs', title: 'Square tabs in one part fit into matching slots in the other part.' },
  { id: 'plug', label: 'Plug', title: 'A plug with a collar in one part fits a hole in the other part.' },
  { id: 'dowel', label: 'Dowel', title: 'Loose round dowels join holes in both parts. Each dowel is printed as an extra part.' },
  { id: 'snap', label: 'Snap', title: 'A pin with a round snap head in one part fits a matching cavity in the other part.' },
  { id: 'dovetail', label: 'Dovetail', title: 'A flared dovetail tab locks the parts together. Plane cut only.' },
];

/** Joints that Fit to bed can add (dovetail works with Plane cut only). */
export const BED_JOINT_STYLES = JOINT_STYLES.filter((j) => j.id !== 'dovetail');

export interface BedSplitOptions {
  bedX: number;
  bedY: number;
  bedZ: number;
  /** Free space kept on every side of the bed, in mm. Default 2. */
  margin?: number;
  /** Joint style for the cut faces. Default 'none'. */
  joint?: JointStyle;
  /** Gap between a pin or tab and its hole, in mm. Default 0.25. */
  gap?: number;
  /** Base size of a joint in mm: pin diameter and depth, tab width is twice this. Default 6. */
  jointSize?: number;
  /** Place of a single cut on an axis, from 0.2 to 0.8 of the length. Default 0.5 (middle). */
  cutPosition?: number;
  /** Look for good places to cut instead of equal parts, and give loose bits their own part. Default false. */
  smart?: boolean;
}

export interface BedSplitResult {
  /** World-space pieces, in the same frame as the input solid. Empty when the solid already fits. */
  pieces: Manifold[];
  /** Number of cuts along each axis (0 means no cut on that axis). */
  cuts: [number, number, number];
  /** Joint features placed over all cut planes (pins or tabs). */
  joints: number;
  /** True when the solid already fits the bed; no split was made. */
  fits: boolean;
  /** Size of the input solid in mm. */
  size: [number, number, number];
}

const PIN_SEGMENTS = 20;
const MAX_PIECES = 64;
const MAX_JOINTS_PER_PLANE = 12;

const AXES: Axis[] = [0, 1, 2];
/** In-plane axes (b, c) for a cut whose normal is axis a. */
const IN_PLANE: [Axis, Axis][] = [
  [1, 2],
  [0, 2],
  [0, 1],
];

function pointInPolys(polys: Poly[], x: number, y: number): boolean {
  let inside = false;
  for (const poly of polys) {
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0],
        yi = poly[i][1];
      const xj = poly[j][0],
        yj = poly[j][1];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

/** Nearest distance from a point to any edge of the cross-section outlines. */
function distToBoundary(polys: Poly[], x: number, y: number): number {
  let best = Infinity;
  for (const poly of polys) {
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const ax = poly[j][0],
        ay = poly[j][1];
      const bx = poly[i][0],
        by = poly[i][1];
      const dx = bx - ax,
        dy = by - ay;
      const len2 = dx * dx + dy * dy;
      let t = len2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(x - (ax + dx * t), y - (ay + dy * t));
      if (d < best) best = d;
    }
  }
  return best;
}

/**
 * Candidate joint centres inside the cross-section, within the 2D rectangle of one cell.
 * Points stay `margin` away from every outline so the pin or tab stays in the material.
 */
function jointPoints(polys: Poly[], rect: { u0: number; u1: number; v0: number; v1: number }, spacing: number, margin: number): Pt[] {
  let minU = Infinity,
    minV = Infinity,
    maxU = -Infinity,
    maxV = -Infinity;
  for (const poly of polys) {
    for (const p of poly) {
      if (p[0] < minU) minU = p[0];
      if (p[0] > maxU) maxU = p[0];
      if (p[1] < minV) minV = p[1];
      if (p[1] > maxV) maxV = p[1];
    }
  }
  const u0 = Math.max(rect.u0, minU);
  const u1 = Math.min(rect.u1, maxU);
  const v0 = Math.max(rect.v0, minV);
  const v1 = Math.min(rect.v1, maxV);
  const w = u1 - u0;
  const h = v1 - v0;
  if (w <= 0 || h <= 0) return [];
  const cols = Math.max(1, Math.round(w / spacing));
  const rows = Math.max(1, Math.round(h / spacing));
  const du = w / cols;
  const dv = h / rows;
  const out: Pt[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const u = u0 + du * (c + 0.5);
      const v = v0 + dv * (r + 0.5);
      if (!pointInPolys(polys, u, v)) continue;
      if (distToBoundary(polys, u, v) < margin) continue;
      out.push([u, v]);
      if (out.length >= MAX_JOINTS_PER_PLANE) return out;
    }
  }
  return out;
}

/** World point on a cut plane from the 2D cross-section coordinates. */
function planeToWorld(axis: Axis, cut: number, u: number, v: number): Vec3 {
  if (axis === 0) return [cut, v, -u];
  if (axis === 1) return [u, cut, -v];
  return [u, v, cut];
}

/** 2D rectangle of one cell on the cut plane, in cross-section coordinates. */
function planeRect(axis: Axis, bLo: number, bHi: number, cLo: number, cHi: number): { u0: number; u1: number; v0: number; v1: number } {
  if (axis === 0) return { u0: -cHi, u1: -cLo, v0: bLo, v1: bHi }; // u = -z, v = y
  if (axis === 1) return { u0: bLo, u1: bHi, v0: -cHi, v1: -cLo }; // u = x, v = -z
  return { u0: bLo, u1: bHi, v0: cLo, v1: cHi }; // u = x, v = y
}

/** Cross-section outlines of the solid at a cut plane, in the 2D coordinates of that plane. */
function sectionAt(solid: Manifold, axis: Axis, cut: number): Poly[] {
  let rotated: Manifold | null = null;
  if (axis === 0) rotated = solid.rotate([0, -90, 0]);
  else if (axis === 1) rotated = solid.rotate([90, 0, 0]);
  const src = rotated ?? solid;
  const cs = src.slice(cut);
  const polys = cs.isEmpty() ? [] : crossSectionPolygons(cs);
  cs.delete();
  rotated?.delete();
  return polys;
}

/** Shortest part a smart cut may leave, as a share of an equal part. */
const SHORTEST = 0.25;

/**
 * Best cuts along one axis for n parts that are at most `cap` long. A good cut has one simple outline that is
 * large enough to glue, and does not run along a flat face, where it would leave a paper-thin layer.
 */
function smartCuts(solid: Manifold, axis: Axis, from: number, size: number, n: number, cap: number, jointWidth: number): number[] {
  const steps = Math.min(240, Math.max(n * 24, Math.ceil(size)));
  const step = size / steps;
  // Sections just beside each place show if the outline changes suddenly there.
  const area = (polys: Poly[]) =>
    Math.abs(
      polys.reduce(
        (sum, p) => sum + p.reduce((s, a, i) => s + (a[0] * p[(i + 1) % p.length][1] - a[1] * p[(i + 1) % p.length][0]) / 2, 0),
        0,
      ),
    );
  const sections = Array.from({ length: steps }, (_, i) => {
    const polys = sectionAt(solid, axis, from + (i + 0.5) * step);
    return { count: polys.length, area: area(polys) };
  });
  const largest = Math.max(...sections.map((s) => s.area), 1e-9);
  const enough = Math.min(largest, jointWidth * jointWidth * 4);
  const close = Math.ceil(4 / step);
  /** Cost of a cut between section i-1 and section i. */
  const cost = Array.from({ length: steps + 1 }, (_, i) => {
    if (i === 0 || i === steps) return Infinity;
    const [a, b] = [sections[i - 1], sections[i]];
    const face = Math.min(a.area, b.area);
    // Largest sudden change close to this place.
    let jump = 0;
    for (let j = Math.max(1, i - close); j <= Math.min(steps - 1, i + close); j++)
      jump = Math.max(jump, Math.abs(sections[j].area - sections[j - 1].area) / largest);
    return (
      Math.max(0, a.count - 1, b.count - 1) +
      Math.max(0, jump - 0.3) * 3 +
      Math.max(0, 1 - face / enough) * 2 +
      // A small face shows less of a seam, once the joint has room.
      (face / largest) * 0.3
    );
  });
  const longest = Math.floor(cap / step + 1e-6);
  const shortest = Math.max(1, Math.ceil((steps / n) * SHORTEST));
  // Cheapest way to end part k at place i. Equal parts win when places are equally good.
  let row = new Array<number>(steps + 1).fill(Infinity);
  row[0] = 0;
  const backs: Int32Array[] = [];
  for (let k = 1; k <= n; k++) {
    const next = new Array<number>(steps + 1).fill(Infinity);
    const back = new Int32Array(steps + 1).fill(-1);
    for (let i = 1; i <= steps; i++) {
      if ((i === steps) !== (k === n)) continue;
      for (let j = Math.max(0, i - longest); j <= i - shortest; j++) {
        const uneven = ((i - j) / (steps / n) - 1) ** 2;
        const c = row[j] + (i === steps ? 0 : cost[i]) + 0.4 * uneven;
        if (c < next[i]) {
          next[i] = c;
          back[i] = j;
        }
      }
    }
    backs.push(back);
    row = next;
  }
  if (!Number.isFinite(row[steps])) return Array.from({ length: n - 1 }, (_, i) => from + (size * (i + 1)) / n);
  const cuts: number[] = [];
  for (let k = n - 1, i = steps; k > 0; k--) {
    i = backs[k][i];
    cuts.unshift(from + i * step);
  }
  return cuts;
}

/** A cylinder along the given axis, centred at the origin. */
function cylinderAlong(axis: Axis, height: number, radius: number): Manifold {
  const { Manifold } = getKernel();
  const cyl = Manifold.cylinder(height, radius, radius, PIN_SEGMENTS, true);
  if (axis === 0) return cyl.rotate([0, 90, 0]);
  if (axis === 1) return cyl.rotate([90, 0, 0]);
  return cyl;
}

/** Separate bodies of a solid. An empty space inside a body belongs to it. */
function bodies(solid: Manifold): number {
  const all = solid.decompose();
  const count = all.filter((m) => m.volume() > 0).length;
  for (const m of all) m.delete();
  return count;
}

/** A cut can leave bits that no longer touch each other. One of them would hang in the air, so each gets its own part. */
function apart(piece: Manifold): Manifold[] {
  const all = piece.decompose();
  if (all.length < 2 || all.some((m) => m.volume() <= 0)) {
    for (const m of all) m.delete();
    return [piece];
  }
  piece.delete();
  // Dust from the cut is not worth printing.
  const dust = all.filter((m) => m.volume() < 0.5);
  for (const m of dust) m.delete();
  return all.filter((m) => !dust.includes(m));
}

/**
 * Split a solid into parts that each fit inside the bed. The cut is a grid along the axes that are too long.
 * With pins or tabs, each inner cut face gets matching joints: the low part gets a pin or tab, and the
 * high part gets a hole or slot with the set gap.
 */
export function splitToFitBed(solid: Manifold, opts: BedSplitOptions): BedSplitResult {
  const { Manifold } = getKernel();
  const margin = Math.max(0, opts.margin ?? 2);
  const joint: JointStyle = opts.joint ?? 'none';
  if (joint === 'dovetail') throw new Error('Dovetail joints work with the Plane cut tool. Pick another joint for Cut to fit bed.');
  const gap = Math.max(0, Math.min(5, Number.isFinite(opts.gap) ? (opts.gap as number) : 0.25));
  const jointSize = Math.max(1, Math.min(50, Number.isFinite(opts.jointSize) ? (opts.jointSize as number) : 6));
  const cutPosition = Math.max(0.2, Math.min(0.8, Number.isFinite(opts.cutPosition) ? (opts.cutPosition as number) : 0.5));
  // Joint sizes follow the base joint size. The defaults (6 mm) give 6 mm pins and 12 × 8 × 5 mm tabs.
  const pinRadiusMax = jointSize / 2;
  const pinDepthMax = jointSize;
  const pinSpacing = Math.max(12, jointSize * 3);
  const tabWidth = jointSize * 2;
  const tabHeight = (jointSize * 4) / 3;
  const tabDepthMax = (jointSize * 5) / 6;
  const tabSpacing = Math.max(16, jointSize * 4);
  const bb = solid.boundingBox();
  const size: [number, number, number] = [bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]];
  const bed: [number, number, number] = [opts.bedX, opts.bedY, opts.bedZ];
  const reserve = joint === 'tabs' ? tabDepthMax : joint === 'none' ? 0 : pinDepthMax;

  const dims: [number, number, number] = [1, 1, 1];
  const capacity: [number, number, number] = [bed[0], bed[1], bed[2]];
  for (const a of AXES) {
    // A model that fits the bed on this axis is not cut on it. This is the same rule the slice check uses.
    if (size[a] <= bed[a] + 0.01) continue;
    const usable = bed[a] - 2 * margin;
    if (usable <= 1) {
      throw new Error('The bed is too small for this model. Pick a larger printer.');
    }
    let n = Math.max(2, Math.ceil(size[a] / usable - 1e-9));
    let cap = usable;
    if (joint !== 'none') {
      // Leave room for the pin or tab that sticks out of a piece.
      const jointUsable = bed[a] - 2 * margin - reserve;
      if (jointUsable <= 1) {
        throw new Error('The bed is too small to split this model with joints. Use flat cuts or a larger printer.');
      }
      n = Math.max(2, Math.ceil(size[a] / jointUsable - 1e-9));
      cap = jointUsable;
    }
    dims[a] = n;
    capacity[a] = cap;
  }
  const total = dims[0] * dims[1] * dims[2];
  if (total === 1) {
    return { pieces: [], cuts: [0, 0, 0], joints: 0, fits: true, size };
  }
  if (total > MAX_PIECES) {
    throw new Error(
      `This model needs ${total} parts to fit the bed. That is more than ${MAX_PIECES}. Use a larger printer or make the model smaller.`,
    );
  }

  const cuts: [number[], number[], number[]] = [[], [], []];
  for (const a of AXES) {
    const n = dims[a];
    if (n === 1) continue;
    if (opts.smart) {
      cuts[a].push(...smartCuts(solid, a, bb.min[a], size[a], n, capacity[a], joint === 'none' ? 3 : jointSize));
    } else if (n === 2) {
      // One cut: the user can pick its place. Clamp it so both parts still fit the bed.
      const cap = capacity[a];
      const lo = Math.max(0.2, (size[a] - cap) / size[a]);
      const hi = Math.min(0.8, cap / size[a]);
      const pos = lo <= hi ? Math.max(lo, Math.min(hi, cutPosition)) : 0.5;
      cuts[a].push(bb.min[a] + size[a] * pos);
    } else {
      for (let i = 1; i < n; i++) cuts[a].push(bb.min[a] + (size[a] * i) / n);
    }
  }
  const cellRange = (axis: Axis, i: number): [number, number] => {
    const lo = i === 0 ? bb.min[axis] : cuts[axis][i - 1];
    const hi = i === dims[axis] - 1 ? bb.max[axis] : cuts[axis][i];
    return [lo, hi];
  };

  const [nx, ny, nz] = dims;
  const cells: (Manifold | null)[] = new Array<Manifold | null>(nx * ny * nz).fill(null);
  const cellIndex = (ix: number, iy: number, iz: number) => ix + nx * (iy + ny * iz);
  for (let iz = 0; iz < nz; iz++) {
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const x0 = ix === 0 ? bb.min[0] - 1 : cuts[0][ix - 1];
        const x1 = ix === nx - 1 ? bb.max[0] + 1 : cuts[0][ix];
        const y0 = iy === 0 ? bb.min[1] - 1 : cuts[1][iy - 1];
        const y1 = iy === ny - 1 ? bb.max[1] + 1 : cuts[1][iy];
        const z0 = iz === 0 ? bb.min[2] - 1 : cuts[2][iz - 1];
        const z1 = iz === nz - 1 ? bb.max[2] + 1 : cuts[2][iz];
        const box = Manifold.cube([x1 - x0, y1 - y0, z1 - z0], true).translate([(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2]);
        const piece = solid.intersect(box);
        box.delete();
        if (piece.isEmpty()) piece.delete();
        else cells[cellIndex(ix, iy, iz)] = piece;
      }
    }
  }

  let joints = 0;
  const looseDowels: Manifold[] = [];
  if (joint !== 'none') {
    for (const a of AXES) {
      const planes = cuts[a];
      if (planes.length === 0) continue;
      const [b, c] = IN_PLANE[a];
      for (let k = 0; k < planes.length; k++) {
        const cut = planes[k];
        const polys = sectionAt(solid, a, cut);
        if (polys.length === 0) continue;
        for (let ib = 0; ib < dims[b]; ib++) {
          for (let ic = 0; ic < dims[c]; ic++) {
            const loCoords: [number, number, number] = [0, 0, 0];
            loCoords[a] = k;
            loCoords[b] = ib;
            loCoords[c] = ic;
            const hiCoords: [number, number, number] = [loCoords[0], loCoords[1], loCoords[2]];
            hiCoords[a] = k + 1;
            const lowIdx = cellIndex(loCoords[0], loCoords[1], loCoords[2]);
            const highIdx = cellIndex(hiCoords[0], hiCoords[1], hiCoords[2]);
            const lowPiece = cells[lowIdx];
            const highPiece = cells[highIdx];
            if (!lowPiece || !highPiece) continue;
            let lo: Manifold = lowPiece;
            let hi: Manifold = highPiece;

            const [aLo] = cellRange(a, k);
            const [, aHi] = cellRange(a, k + 1);
            const thick = Math.min(cut - aLo, aHi - cut);
            const [bLo, bHi] = cellRange(b, ib);
            const [cLo, cHi] = cellRange(c, ic);
            const rect = planeRect(a, bLo, bHi, cLo, cHi);

            if (joint === 'tabs') {
              const depth = Math.min(tabDepthMax, 0.4 * thick);
              if (depth < 1) continue;
              const pts = jointPoints(polys, rect, Math.max(tabSpacing, tabWidth + 6), Math.max(tabWidth, tabHeight) / 2 + gap + 1);
              for (const [u, v] of pts) {
                const p = planeToWorld(a, cut, u, v);
                // Tab from the low part into the high part.
                const tabSize: [number, number, number] = [0, 0, 0];
                tabSize[a] = 2 * depth;
                tabSize[b] = tabWidth;
                tabSize[c] = tabHeight;
                const tab = Manifold.cube(tabSize, true).translate(p);
                const nextLo: Manifold = lo.add(tab);
                tab.delete();
                lo.delete();
                lo = nextLo;
                // Matching slot in the high part with the gap around it.
                const slotSize: [number, number, number] = [0, 0, 0];
                slotSize[a] = depth + gap + 1;
                slotSize[b] = tabWidth + 2 * gap;
                slotSize[c] = tabHeight + 2 * gap;
                const slotCentre: Vec3 = [p[0], p[1], p[2]];
                slotCentre[a] += (depth + gap - 1) / 2;
                const slot = Manifold.cube(slotSize, true).translate(slotCentre);
                const nextHi: Manifold = hi.subtract(slot);
                slot.delete();
                hi.delete();
                hi = nextHi;
                joints++;
              }
            } else {
              // Round family: pins, plugs, dowels and snap pins share the shaft size and spacing.
              const depth = Math.min(pinDepthMax, 0.4 * thick);
              const radius = Math.min(pinRadiusMax, 0.4 * thick);
              if (depth < 1 || radius < 0.5) continue;
              const collarRadius = joint === 'plug' ? radius * 1.4 : radius;
              const headRadius = joint === 'snap' ? radius * 1.3 : radius;
              const outer = Math.max(collarRadius, headRadius, radius);
              const pts = jointPoints(polys, rect, Math.max(pinSpacing, outer * 2 + 4), outer + gap + 1);
              for (const [u, v] of pts) {
                const p = planeToWorld(a, cut, u, v);
                if (joint === 'dowel') {
                  // Matching blind holes in both parts, and a loose dowel that spans the cut.
                  const holeHeight = depth + gap + 1;
                  const loCentre: Vec3 = [p[0], p[1], p[2]];
                  loCentre[a] -= (depth + gap - 1) / 2;
                  const lowHole = cylinderAlong(a, holeHeight, radius + gap).translate(loCentre);
                  const nextLoD: Manifold = lo.subtract(lowHole);
                  lowHole.delete();
                  lo.delete();
                  lo = nextLoD;
                  const hiCentre: Vec3 = [p[0], p[1], p[2]];
                  hiCentre[a] += (depth + gap - 1) / 2;
                  const highHole = cylinderAlong(a, holeHeight, radius + gap).translate(hiCentre);
                  const nextHiD: Manifold = hi.subtract(highHole);
                  highHole.delete();
                  hi.delete();
                  hi = nextHiD;
                  const dowel = cylinderAlong(a, Math.max(1, 2 * depth - gap), radius).translate(p);
                  looseDowels.push(dowel);
                  joints++;
                  continue;
                }
                // Shaft from the low part into the high part, as a round pin.
                const pin = cylinderAlong(a, 2 * depth, radius).translate(p);
                let nextLo: Manifold = lo.add(pin);
                pin.delete();
                if (joint === 'plug') {
                  // A wider collar starts at the cut face on the low part and sits in the high part's counterbore.
                  const collarHeight = Math.max(0.8, Math.min(depth * 0.4, 2));
                  const collarCentre: Vec3 = [p[0], p[1], p[2]];
                  collarCentre[a] += collarHeight / 2;
                  const collar = cylinderAlong(a, collarHeight, collarRadius).translate(collarCentre);
                  const withCollar: Manifold = nextLo.add(collar);
                  collar.delete();
                  nextLo.delete();
                  nextLo = withCollar;
                } else if (joint === 'snap') {
                  // A round head near the tip springs into a matching cavity in the high part.
                  const headCentre: Vec3 = [p[0], p[1], p[2]];
                  headCentre[a] += depth * 0.75;
                  const head = Manifold.sphere(headRadius, 16).translate(headCentre);
                  const withHead: Manifold = nextLo.add(head);
                  head.delete();
                  nextLo.delete();
                  nextLo = withHead;
                }
                lo.delete();
                lo = nextLo;
                // Matching hole in the high part, with the gap all around and at the bottom.
                const holeHeight = depth + gap + 1;
                const holeCentre: Vec3 = [p[0], p[1], p[2]];
                holeCentre[a] += (depth + gap - 1) / 2;
                const hole = cylinderAlong(a, holeHeight, radius + gap).translate(holeCentre);
                let nextHi: Manifold = hi.subtract(hole);
                hole.delete();
                if (joint === 'plug') {
                  // Counterbore in the high part for the collar, with clearance at the top and around the side.
                  const collarHeight = Math.max(0.8, Math.min(depth * 0.4, 2));
                  const cbHeight = collarHeight + gap + 1;
                  const cbCentre: Vec3 = [p[0], p[1], p[2]];
                  cbCentre[a] += (cbHeight - 1) / 2;
                  const cb = cylinderAlong(a, cbHeight, collarRadius + gap).translate(cbCentre);
                  const cutHiP: Manifold = nextHi.subtract(cb);
                  cb.delete();
                  nextHi.delete();
                  nextHi = cutHiP;
                }
                if (joint === 'snap') {
                  const cavityCentre: Vec3 = [p[0], p[1], p[2]];
                  cavityCentre[a] += depth * 0.75;
                  const cavity = Manifold.sphere(headRadius + gap, 16).translate(cavityCentre);
                  const cutHi: Manifold = nextHi.subtract(cavity);
                  cavity.delete();
                  nextHi.delete();
                  nextHi = cutHi;
                }
                hi.delete();
                hi = nextHi;
                joints++;
              }
            }
            cells[lowIdx] = lo;
            cells[highIdx] = hi;
          }
        }
      }
    }
  }

  const parts = cells.filter((m): m is Manifold => m !== null);
  const pieces = [...(opts.smart && bodies(solid) === 1 ? parts.flatMap(apart) : parts), ...looseDowels];
  if (pieces.length === 0) throw new Error('The split left no parts. The model may be empty.');
  return { pieces, cuts: [cuts[0].length, cuts[1].length, cuts[2].length], joints, fits: false, size };
}

// ---------------------------------------------------------------------------
// Plane cut with connectors, on any angled or planar cut.
// ---------------------------------------------------------------------------

export interface PlaneCutOptions {
  joint?: JointStyle;
  gap?: number;
  jointSize?: number;
}

export interface PlaneCutResult {
  /** World-space half on the + normal side. */
  pos: Manifold;
  /** World-space half on the - normal side. */
  neg: Manifold;
  /** Loose dowels to print (dowel joint only), in world space. */
  dowels: Manifold[];
  /** Number of joints that fit on the cut face. */
  joints: number;
}

function vlen(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}

function unit(v: Vec3): Vec3 {
  const l = vlen(v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/**
 * Cut a solid with any plane and add matching connectors to both halves.
 * The cut keeps the + side and the - side in the same frame as the input (plane: n . p = offset).
 */
export function splitPlaneWithJoints(solid: Manifold, normalIn: Vec3, offset: number, opts: PlaneCutOptions = {}): PlaneCutResult {
  const { Manifold, CrossSection } = getKernel();
  const n = unit(normalIn);
  const joint: JointStyle = opts.joint ?? 'none';
  const gap = Math.max(0, Math.min(5, Number.isFinite(opts.gap) ? (opts.gap as number) : 0.25));
  const jointSize = Math.max(1, Math.min(50, Number.isFinite(opts.jointSize) ? (opts.jointSize as number) : 6));

  const [posBase, negBase] = solid.splitByPlane(n, offset);
  const empty = (m: Manifold) => m.isEmpty();
  if (joint === 'none' || empty(posBase) || empty(negBase)) {
    return { pos: posBase, neg: negBase, dowels: [], joints: 0 };
  }

  // Orthonormal frame: local X = u, local Y = v, local Z = n. Plane is local z = 0.
  const up: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = unit([up[1] * n[2] - up[2] * n[1], up[2] * n[0] - up[0] * n[2], up[0] * n[1] - up[1] * n[0]]);
  const v: Vec3 = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
  // Matrix local -> world (column-major) with the plane origin at offset * n.
  const toWorldM: Mat4 = [
    u[0],
    u[1],
    u[2],
    0,
    v[0],
    v[1],
    v[2],
    0,
    n[0],
    n[1],
    n[2],
    0,
    n[0] * offset,
    n[1] * offset,
    n[2] * offset,
    1,
  ] as unknown as Mat4;
  // Matrix world -> local (column-major).
  const toLocalM: Mat4 = [u[0], v[0], n[0], 0, u[1], v[1], n[1], 0, u[2], v[2], n[2], 0, 0, 0, -offset, 1] as unknown as Mat4;
  const toWorld = (m: Manifold): Manifold => m.transform(toWorldM);

  const local = solid.transform(toLocalM);
  const lb = local.boundingBox();
  const cs = local.slice(0);
  const polys = cs.isEmpty() ? [] : crossSectionPolygons(cs);
  cs.delete();
  const thick = Math.min(-lb.min[2], lb.max[2]);
  local.delete();
  if (polys.length === 0 || !(thick > 0)) {
    return { pos: posBase, neg: negBase, dowels: [], joints: 0 };
  }

  const pinRadiusMax = jointSize / 2;
  const pinDepthMax = jointSize;
  const pinSpacing = Math.max(12, jointSize * 3);
  const tabWidth = jointSize * 2;
  const tabHeight = (jointSize * 4) / 3;
  const tabDepthMax = (jointSize * 5) / 6;
  const tabSpacing = Math.max(16, jointSize * 4);

  let minU = Infinity,
    minV = Infinity,
    maxU = -Infinity,
    maxV = -Infinity;
  for (const poly of polys) {
    for (const p of poly) {
      if (p[0] < minU) minU = p[0];
      if (p[0] > maxU) maxU = p[0];
      if (p[1] < minV) minV = p[1];
      if (p[1] > maxV) maxV = p[1];
    }
  }
  const rect = { u0: minU, u1: maxU, v0: minV, v1: maxV };

  let pos: Manifold = posBase;
  let neg: Manifold = negBase;
  const dowels: Manifold[] = [];
  let joints = 0;

  const cyl = (height: number, radius: number): Manifold => Manifold.cylinder(height, radius, radius, PIN_SEGMENTS, true);

  /** Trapezoid prism extruded across local Y (dovetail profile in X/Z). */
  const dovetail = (profile: [number, number][], heightY: number): Manifold => {
    const section = new CrossSection([profile], 'Positive');
    const solidPrism = section.extrude(heightY, 1, 0, undefined, true).rotate([90, 0, 0]);
    section.delete();
    return solidPrism;
  };

  if (joint === 'tabs' || joint === 'dovetail') {
    const depth = Math.min(tabDepthMax, 0.4 * thick);
    if (depth >= 1) {
      const isDove = joint === 'dovetail';
      const clearance = isDove ? Math.max(tabWidth, tabHeight) * 0.5 + gap + 1.5 : Math.max(tabWidth, tabHeight) / 2 + gap + 1;
      const pts = jointPoints(polys, rect, Math.max(tabSpacing, tabWidth + 6), clearance);
      for (const [pu, pv] of pts) {
        let tab: Manifold;
        let slot: Manifold;
        if (isDove) {
          const baseW = tabWidth * 0.65;
          const tipW = tabWidth * 1.15;
          tab = dovetail(
            [
              [-baseW / 2, -depth],
              [baseW / 2, -depth],
              [tipW / 2, depth],
              [-tipW / 2, depth],
            ],
            tabHeight,
          ).translate([pu, pv, 0]);
          const w0 = (baseW + tipW) / 2 + 2 * gap;
          const w1 = tipW + 2 * gap;
          slot = dovetail(
            [
              [-w0 / 2, -1],
              [w0 / 2, -1],
              [w1 / 2, depth + gap],
              [-w1 / 2, depth + gap],
            ],
            tabHeight + 2 * gap,
          ).translate([pu, pv, 0]);
        } else {
          tab = Manifold.cube([tabWidth, tabHeight, 2 * depth], true).translate([pu, pv, 0]);
          slot = Manifold.cube([tabWidth + 2 * gap, tabHeight + 2 * gap, depth + gap + 1], true).translate([pu, pv, (depth + gap - 1) / 2]);
        }
        const wTab = toWorld(tab);
        tab.delete();
        const nextNeg: Manifold = neg.add(wTab);
        wTab.delete();
        if (neg !== negBase) neg.delete();
        neg = nextNeg;
        const wSlot = toWorld(slot);
        slot.delete();
        const nextPos: Manifold = pos.subtract(wSlot);
        wSlot.delete();
        if (pos !== posBase) pos.delete();
        pos = nextPos;
        joints++;
      }
    }
  } else {
    const depth = Math.min(pinDepthMax, 0.4 * thick);
    const radius = Math.min(pinRadiusMax, 0.4 * thick);
    if (depth >= 1 && radius >= 0.5) {
      const collarRadius = joint === 'plug' ? radius * 1.4 : radius;
      const headRadius = joint === 'snap' ? radius * 1.3 : radius;
      const outer = Math.max(collarRadius, headRadius, radius);
      const pts = jointPoints(polys, rect, Math.max(pinSpacing, outer * 2 + 4), outer + gap + 1);
      for (const [pu, pv] of pts) {
        if (joint === 'dowel') {
          const holeHeight = depth + gap + 1;
          const lowHole = toWorld(cyl(holeHeight, radius + gap).translate([pu, pv, -(depth + gap - 1) / 2]));
          const nextNeg: Manifold = neg.subtract(lowHole);
          lowHole.delete();
          if (neg !== negBase) neg.delete();
          neg = nextNeg;
          const highHole = toWorld(cyl(holeHeight, radius + gap).translate([pu, pv, (depth + gap - 1) / 2]));
          const nextPos: Manifold = pos.subtract(highHole);
          highHole.delete();
          if (pos !== posBase) pos.delete();
          pos = nextPos;
          const dowel = toWorld(cyl(Math.max(1, 2 * depth - gap), radius));
          dowels.push(dowel);
          joints++;
          continue;
        }
        // Shaft from the - side through the cut into the + side.
        const pin = toWorld(cyl(2 * depth, radius).translate([pu, pv, 0]));
        let nextNeg: Manifold = neg.add(pin);
        pin.delete();
        if (joint === 'plug') {
          const collarHeight = Math.max(0.8, Math.min(depth * 0.4, 2));
          const collar = toWorld(cyl(collarHeight, collarRadius).translate([pu, pv, collarHeight / 2]));
          const withCollar: Manifold = nextNeg.add(collar);
          collar.delete();
          nextNeg.delete();
          nextNeg = withCollar;
        } else if (joint === 'snap') {
          const head = toWorld(Manifold.sphere(headRadius, 16).translate([pu, pv, depth * 0.75]));
          const withHead: Manifold = nextNeg.add(head);
          head.delete();
          nextNeg.delete();
          nextNeg = withHead;
        }
        if (neg !== negBase) neg.delete();
        neg = nextNeg;
        // Matching hole in the + side.
        const holeHeight = depth + gap + 1;
        const hole = toWorld(cyl(holeHeight, radius + gap).translate([pu, pv, (depth + gap - 1) / 2]));
        let nextPos: Manifold = pos.subtract(hole);
        hole.delete();
        if (joint === 'plug') {
          const collarHeight = Math.max(0.8, Math.min(depth * 0.4, 2));
          const cbHeight = collarHeight + gap + 1;
          const cb = toWorld(cyl(cbHeight, collarRadius + gap).translate([pu, pv, (cbHeight - 1) / 2]));
          const cutPos: Manifold = nextPos.subtract(cb);
          cb.delete();
          nextPos.delete();
          nextPos = cutPos;
        }
        if (joint === 'snap') {
          const cavity = toWorld(Manifold.sphere(headRadius + gap, 16).translate([pu, pv, depth * 0.75]));
          const cutPos: Manifold = nextPos.subtract(cavity);
          cavity.delete();
          nextPos.delete();
          nextPos = cutPos;
        }
        if (pos !== posBase) pos.delete();
        pos = nextPos;
        joints++;
      }
    }
  }

  if (joints === 0) {
    // pos and neg are still the base handles; hand them to the caller, do not delete them.
    return { pos: posBase, neg: negBase, dowels: [], joints: 0 };
  }
  posBase.delete();
  negBase.delete();
  return { pos, neg, dowels, joints };
}
