import type { Box, Manifold } from 'manifold-3d';
import { crossSectionPolygons } from './crossSection';
import type { PrintSettings } from './types';

export interface PlateSolid {
  name: string;
  manifold: Manifold;
}

export interface PlateIssue {
  kind: 'off-bed' | 'too-big' | 'overlap';
  text: string;
}

/** End of the slice-stop message for a model outside the bed. The UI looks for this text to offer a fix button. */
export const OFF_BED_HINT = 'Move it inside the bed or pick a larger printer.';
/** End of the slice-stop message for a model that is larger than the build volume. */
export const TOO_BIG_HINT = 'Scale it down or pick a larger printer.';
/** End of the slice-stop message for two overlapping models. The UI looks for this text to offer a fix button. */
export const OVERLAP_HINT = 'Move one of them apart.';

/** Bed edge tolerance and minimum box overlap; touching faces do not count as an overlap. */
export const BED_EPS = 0.01;

/** The part of the print settings that gives the size of the build volume. */
export type BedSize = Pick<PrintSettings, 'bedX' | 'bedY' | 'bedZ'>;

/** True when a box sticks out of the build volume on any side. */
export function outsideBed(b: { min: ArrayLike<number>; max: ArrayLike<number> }, bed: BedSize): boolean {
  return (
    b.min[0] < -BED_EPS ||
    b.min[1] < -BED_EPS ||
    b.min[2] < -BED_EPS ||
    b.max[0] > bed.bedX + BED_EPS ||
    b.max[1] > bed.bedY + BED_EPS ||
    b.max[2] > bed.bedZ + BED_EPS
  );
}

/** True when a box is larger than the build volume on any axis. */
export function biggerThanBed(b: { min: ArrayLike<number>; max: ArrayLike<number> }, bed: BedSize): boolean {
  return b.max[0] - b.min[0] > bed.bedX + BED_EPS || b.max[1] - b.min[1] > bed.bedY + BED_EPS || b.max[2] - b.min[2] > bed.bedZ + BED_EPS;
}

/** Where a box sits: inside the bed, off the bed but small enough to move in, or too big to fit. */
export type BedFit = 'inside' | 'off' | 'big';

export function bedFit(b: { min: ArrayLike<number>; max: ArrayLike<number> }, bed: BedSize): BedFit {
  if (biggerThanBed(b, bed)) return 'big';
  return outsideBed(b, bed) ? 'off' : 'inside';
}

/** True when the two bounding boxes overlap by more than BED_EPS on all three axes. */
function boxesOverlap(a: Box, b: Box): boolean {
  for (let k = 0; k < 3; k++) {
    if (Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]) <= BED_EPS) return false;
  }
  return true;
}

/**
 * Check the plate before slicing: every model must sit inside the build volume,
 * and two models must not overlap.
 * The bed test uses the solid's bounding box. For overlap, only pairs whose
 * bounding boxes overlap get a real solid intersection, so a turned part or a
 * part in a hole of another model does not count as an overlap.
 */
export function checkPlate(solids: PlateSolid[], bedX: number, bedY: number, bedZ: number): PlateIssue[] {
  const issues: PlateIssue[] = [];
  const boxes = solids.map((s) => s.manifold.boundingBox());
  const bed = { bedX, bedY, bedZ };
  for (let i = 0; i < solids.length; i++) {
    const fit = bedFit(boxes[i], bed);
    if (fit === 'inside') continue;
    const dims = `${bedX} × ${bedY} × ${bedZ} mm`;
    issues.push(
      fit === 'big'
        ? { kind: 'too-big', text: `${solids[i].name} is too big for the build volume (${dims}). ${TOO_BIG_HINT}` }
        : { kind: 'off-bed', text: `${solids[i].name} is outside the bed (${dims}). ${OFF_BED_HINT}` },
    );
  }
  for (let i = 0; i < solids.length; i++) {
    for (let j = i + 1; j < solids.length; j++) {
      if (!boxesOverlap(boxes[i], boxes[j])) continue;
      const hit = solids[i].manifold.intersect(solids[j].manifold);
      const overlaps = !hit.isEmpty();
      hit.delete();
      if (overlaps) {
        issues.push({ kind: 'overlap', text: `${solids[i].name} and ${solids[j].name} overlap. ${OVERLAP_HINT}` });
      }
    }
  }
  return issues;
}

type Poly = [number, number][];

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

/** Nearest hit distance of a ray (point + t*dir, t > 0) with the outline. */
function rayHit(polys: Poly[], px: number, py: number, dx: number, dy: number): number {
  let best = Infinity;
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const ex = b[0] - a[0];
      const ey = b[1] - a[1];
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-12) continue;
      const qx = a[0] - px;
      const qy = a[1] - py;
      const t = (qx * ey - qy * ex) / den;
      const u = (qx * dy - qy * dx) / den;
      if (t > 1e-5 && u >= -1e-9 && u <= 1 + 1e-9 && t < best) best = t;
    }
  }
  return best;
}

/**
 * Warning lines for walls thinner than the line width, sampled along the height at layer
 * height steps. In each cross-section, rays go inward from points along the outline; a ray
 * that hits the other side within one line width marks a thin wall. The thin area is the
 * sum of those ray lengths over the outline, so corners on thick parts give long rays and
 * do not trigger it. A thin rib or fin gives a short ray, but only at heights where it
 * exists, so the height samples must be close enough to hit it. A thin layer that lies flat
 * on the side of a thick body has no opposite face: its inward ray runs through the body.
 * It shows as a short step from its outer face down to the body face, so an outline edge
 * with a short step at one end, and an edge that runs the same way behind it, counts as a
 * thin layer of the step depth. A real thin wall has more area than one line width squared.
 */
export function thinWallWarnings(objects: { name: string; manifold: Manifold }[], s: PrintSettings): string[] {
  const lw = Math.max(0.08, s.lineWidth);
  const limit = lw * lw;
  const step = Math.max(0.25, lw);
  const out: string[] = [];
  for (const o of objects) {
    if (!o.manifold || o.manifold.isEmpty()) continue;
    const bb = o.manifold.boundingBox();
    const height = bb.max[2] - bb.min[2];
    if (height < 1e-3) continue;
    const samples = Math.min(400, Math.max(8, Math.ceil(height / Math.max(0.1, s.layerHeight))));
    let worstArea = 0;
    let worstWidth = lw;
    for (let i = 0; i < samples; i++) {
      const cs = o.manifold.slice(bb.min[2] + height * ((i + 0.5) / samples));
      if (cs.isEmpty()) {
        cs.delete();
        continue;
      }
      const polys = crossSectionPolygons(cs).map(mergeCollinear);
      const area = thinAreaOf(polys, lw, step);
      cs.delete();
      if (area.area > worstArea) {
        worstArea = area.area;
        worstWidth = area.length > 1e-6 ? Math.min(lw, (2 * area.area) / area.length) : lw;
      }
    }
    if (worstArea > limit) {
      out.push(
        `${o.name} has thin walls (about ${Math.max(0.05, worstWidth).toFixed(2)} mm wide, line width ${lw} mm). Thin walls may print weak or with gaps.`,
      );
    }
  }
  return out;
}

function collinear(a: [number, number], b: [number, number], c: [number, number]): boolean {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const vx = c[0] - b[0];
  const vy = c[1] - b[1];
  const lu = Math.hypot(ux, uy);
  const lv = Math.hypot(vx, vy);
  if (lu < 1e-9 || lv < 1e-9) return true;
  return Math.abs((ux * vy - uy * vx) / (lu * lv)) < 1e-6 && ux * vx + uy * vy > 0;
}

/**
 * Outline with the collinear points removed. The kernel splits long straight edges into
 * pieces, which would hide the steps of a thin layer behind the face edge.
 */
function mergeCollinear(poly: Poly): Poly {
  const pts: Poly = [];
  for (const p of poly) {
    while (pts.length >= 2 && collinear(pts[pts.length - 2], pts[pts.length - 1], p)) pts.pop();
    pts.push(p);
  }
  // Runs that cross the seam between the last point and the first point.
  let seam = true;
  while (seam && pts.length > 3) {
    seam = false;
    const n = pts.length;
    if (collinear(pts[n - 1], pts[0], pts[1])) {
      pts.shift();
      seam = true;
    } else if (collinear(pts[n - 2], pts[n - 1], pts[0])) {
      pts.pop();
      seam = true;
    }
  }
  return pts;
}

interface Edge {
  ax: number;
  ay: number;
  ex: number;
  ey: number;
  len: number;
  ux: number;
  uy: number;
}

function edgeOf(a: [number, number], b: [number, number]): Edge {
  const ex = b[0] - a[0];
  const ey = b[1] - a[1];
  const len = Math.hypot(ex, ey);
  return {
    ax: a[0],
    ay: a[1],
    ex,
    ey,
    len,
    ux: len < 1e-9 ? 0 : ex / len,
    uy: len < 1e-9 ? 0 : ey / len,
  };
}

/** Thin area and thin outline length of a cross-section. */
function thinAreaOf(polys: Poly[], lw: number, step: number): { area: number; length: number } {
  let area = 0;
  let length = 0;
  for (const poly of polys) {
    const n = poly.length;
    if (n < 3) continue;
    const edges = poly.map((p, i) => edgeOf(p, poly[(i + 1) % n]));
    for (let i = 0; i < n; i++) {
      const e = edges[i];
      if (e.len < 1e-6) continue;
      // Edge normal on the side that lies inside the section.
      let nx = -e.uy;
      let ny = e.ux;
      const mx = e.ax + e.ex / 2;
      const my = e.ay + e.ey / 2;
      if (!pointInPolys(polys, mx + nx * step * 0.05, my + ny * step * 0.05)) {
        nx = -nx;
        ny = -ny;
      }
      const m = Math.max(1, Math.min(200, Math.round(e.len / step)));
      const ds = e.len / m;
      for (let k = 0; k < m; k++) {
        const t = (k + 0.5) / m;
        const px = e.ax + e.ex * t;
        const py = e.ay + e.ey * t;
        const d = rayHit(polys, px + nx * 1e-4, py + ny * 1e-4, nx, ny);
        if (d < lw) {
          area += (d * ds) / 2;
          length += ds;
        }
      }
      // A thin layer flat on the side of a thick body: a short step at either end of
      // the edge goes down to a body edge that runs the same way behind it.
      const th = flatLayerDepth(poly, edges, i, nx, ny, lw);
      if (th > 0) {
        area += (th * e.len) / 2;
        length += e.len;
      }
    }
  }
  return { area, length };
}

/**
 * Depth of a thin flat layer at outline edge i, or 0 if the edge is not one.
 * The layer is an edge with a short step at its start or its end, about perpendicular to
 * it, and an edge that runs the same way as the face at the far end of the step, inside
 * the section, at a distance below the line width.
 */
function flatLayerDepth(poly: Poly, edges: Edge[], i: number, nx: number, ny: number, lw: number): number {
  const n = edges.length;
  if (n < 4) return 0;
  const face = edges[i];
  let best = 0;
  for (const dir of [1, -1]) {
    // Step edge next to the face, then the body edge behind the step.
    const step = edges[(i + dir + n) % n];
    if (step.len < 1e-6 || step.len >= lw) continue;
    if (Math.abs(step.ux * face.ux + step.uy * face.uy) > 0.2) continue;
    const beyond = edges[(i + dir * 2 + 2 * n) % n];
    if (beyond.len < 1e-6) continue;
    if (beyond.ux * face.ux + beyond.uy * face.uy < 0.99) continue;
    const mx = beyond.ax + beyond.ex / 2 - poly[i][0];
    const my = beyond.ay + beyond.ey / 2 - poly[i][1];
    const depth = mx * nx + my * ny;
    if (depth > 0 && depth < lw && depth > best) best = depth;
  }
  return best;
}

/**
 * Model colors as sent to an external slicer. Every new model gets its own color on screen, so unpainted models
 * share one filament unless the user asks for one filament per color. Painted models keep their colors.
 */
export function filamentColors(objects: { color: string; paint?: unknown[] }[], perColor: boolean): string[] {
  const painted = objects.find((o) => o.paint?.length);
  const shared = (painted ?? objects[0])?.color;
  return objects.map((o) => (perColor || o.paint?.length ? o.color : shared));
}
