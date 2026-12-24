import type { CrossSection } from 'manifold-3d';
import { polylineLength, scanlineSegments, type Pt } from './infill';
import { cloneSection, crossSectionPolygons } from './crossSection';
import type { Feature, InfillPattern, PrintSettings, SeamPosition } from './types';

export interface ToolPath {
  feature: Feature;
  points: Pt[];
  closed: boolean;
  speed: number; // mm/s
  /** Tool (extruder) number. Missing means tool 0. */
  tool?: number;
  /** Paint color (hex) of this path. Missing means the object base color. */
  paint?: string;
  /** Extrusion width in mm when it differs from the line width (narrow gap fill). */
  width?: number;
  /** True for a line printed over air (a bridge): slower speed and full fan. */
  bridge?: boolean;
}

/** Paint colors for one object on one layer. */
export interface LayerPaint {
  /** Tool number for a paint color (hex); null gives the tool of the object base color. */
  tool(color: string | null): number;
  /** Color of the painted side face next to a wall segment, or null for the base color. */
  side(x1: number, y1: number, x2: number, y2: number): string | null;
  /** Color of a painted top or bottom face over a solid fill point, or null for the base color. */
  solid(x: number, y: number): string | null;
}

type PathStyle = { tool?: number; paint?: string };

/** Air region and bridge speed of one layer: paths there print slower with full fan. */
interface AirCtx {
  overAir?: [number, number][][];
  bridgeSpeed?: number;
}

/** Total length of the closed rings of a polygon set. */
export function polygonsPerimeter(polys: [number, number][][]): number {
  let total = 0;
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      total += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
  }
  return total;
}

/** True when the point is inside the polygons (even-odd rule, holes work). */
export function pointInPolygons(polys: [number, number][][], x: number, y: number): boolean {
  let inside = false;
  for (const poly of polys) {
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0];
      const yi = poly[i][1];
      const xj = poly[j][0];
      const yj = poly[j][1];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

/** True when the middle of a line a-b lies in the over-air region (a bridge). */
function isOverAir(polys: [number, number][][] | undefined, a: Pt, b: Pt): boolean {
  if (!polys || polys.length === 0) return false;
  return pointInPolygons(polys, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
}

/** Tool and paint fields for a path of the given color (null = object base color). */
function styleFor(paint: LayerPaint | undefined, color: string | null): PathStyle {
  if (!paint) return {};
  const tool = paint.tool(color);
  return { ...(tool ? { tool } : {}), ...(color ? { paint: color } : {}) };
}

export type PathBuckets = Record<Feature, ToolPath[]>;

export function emptyBuckets(): PathBuckets {
  return {
    Travel: [],
    Skirt: [],
    Brim: [],
    'Wall-Inner': [],
    'Wall-Outer': [],
    'Gap-Fill': [],
    Solid: [],
    Infill: [],
    Support: [],
  };
}

/** Rotate a closed ring so it starts at its top-most (then right-most) vertex. */
export function rotateAligned(points: Pt[]): Pt[] {
  let idx = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i];
    const b = points[idx];
    if (a[1] > b[1] + 1e-9 || (Math.abs(a[1] - b[1]) <= 1e-9 && a[0] > b[0])) idx = i;
  }
  if (idx === 0) return points;
  return [...points.slice(idx), ...points.slice(0, idx)];
}

/**
 * Greedy nearest-neighbour ordering of paths starting from `from`.
 * Closed rings can start at any vertex when the seam is 'nearest' or 'random';
 * for 'aligned' the ring was already rotated to its seam vertex.
 */
export function orderPaths(paths: ToolPath[], from: Pt, seam: SeamPosition, seed: number): ToolPath[] {
  const out: ToolPath[] = [];
  const used = new Uint8Array(paths.length);
  let px = from[0];
  let py = from[1];
  for (let n = 0; n < paths.length; n++) {
    let best = -1;
    let bestStart = 0;
    let bestRev = false;
    let bestD = Infinity;
    for (let i = 0; i < paths.length; i++) {
      if (used[i]) continue;
      const p = paths[i];
      const pts = p.points;
      const len = pts.length;
      if (len < 2) continue;
      if (p.closed) {
        let start = 0;
        let df: number;
        if (seam === 'nearest') {
          let dmin = Infinity;
          for (let j = 0; j < len; j++) {
            const dx = pts[j][0] - px;
            const dy = pts[j][1] - py;
            const d = dx * dx + dy * dy;
            if (d < dmin) {
              dmin = d;
              start = j;
            }
          }
          df = Math.sqrt(dmin);
        } else {
          if (seam === 'random') {
            start = (Math.imul(seed + i + 1, 2654435761) >>> 0) % len;
          }
          df = Math.hypot(pts[start][0] - px, pts[start][1] - py);
        }
        const prev = (start - 1 + len) % len;
        const dr = Math.hypot(pts[prev][0] - px, pts[prev][1] - py);
        const d = Math.min(df, dr);
        if (d < bestD) {
          bestD = d;
          best = i;
          bestStart = start;
          bestRev = dr < df;
        }
      } else {
        const a = pts[0];
        const b = pts[len - 1];
        const df = Math.hypot(a[0] - px, a[1] - py);
        const dr = Math.hypot(b[0] - px, b[1] - py);
        const d = Math.min(df, dr);
        if (d < bestD) {
          bestD = d;
          best = i;
          bestStart = 0;
          bestRev = dr < df;
        }
      }
    }
    if (best < 0) break;
    used[best] = 1;
    const p = paths[best];
    const pts = p.points;
    let ordered: Pt[];
    if (p.closed) {
      const len = pts.length;
      ordered = new Array(len);
      for (let j = 0; j < len; j++) {
        const idx = bestRev ? (bestStart - j + len * 2) % len : (bestStart + j) % len;
        ordered[j] = pts[idx];
      }
    } else {
      ordered = bestRev ? [...pts].reverse() : [...pts];
    }
    const end = ordered[ordered.length - 1];
    px = end[0];
    py = end[1];
    out.push({
      feature: p.feature,
      points: ordered,
      closed: p.closed,
      speed: p.speed,
      ...(p.tool !== undefined ? { tool: p.tool } : {}),
      ...(p.paint !== undefined ? { paint: p.paint } : {}),
      ...(p.width !== undefined ? { width: p.width } : {}),
      ...(p.bridge ? { bridge: true } : {}),
    });
  }
  return out;
}

/** Speed and bridge flag of a path: bridge speed when any segment lies over air. */
function pathSpeed(speed: number, pts: Pt[], closed: boolean, air?: AirCtx): { speed: number; bridge?: boolean } {
  if (!air?.overAir?.length) return { speed };
  const n = pts.length;
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    if (isOverAir(air.overAir, pts[i], pts[(i + 1) % n])) {
      return { speed: air.bridgeSpeed ?? speed, bridge: true };
    }
  }
  return { speed };
}

/** Speed and bridge flag of a straight infill, gap-fill or solid line. */
function lineStyle(base: number, a: Pt, b: Pt, ctx: ModelLayerContext): { speed: number; bridge?: boolean } {
  if (ctx.overAir?.length && isOverAir(ctx.overAir, a, b)) return { speed: ctx.bridgeSpeed ?? base, bridge: true };
  return { speed: base };
}

/** Add a closed ring to its bucket. Rings shorter than a line are dropped. */
function pushRing(
  buckets: PathBuckets,
  feature: Feature,
  pts: Pt[],
  speed: number,
  alignedSeam: boolean,
  lw: number,
  style: PathStyle = {},
  air?: AirCtx,
): void {
  if (pts.length < 3 || polylineLength(pts, true) <= lw * 0.6) return;
  buckets[feature].push({ feature, points: alignedSeam ? rotateAligned(pts) : pts, closed: true, ...pathSpeed(speed, pts, true, air), ...style });
}

/**
 * Add an outer wall ring. With paint colors, each ring segment takes the color of the side face
 * next to it. A ring with more than one color becomes open paths, one per color run.
 */
function pushWallRing(
  buckets: PathBuckets,
  pts: Pt[],
  speed: number,
  alignedSeam: boolean,
  lw: number,
  paint: LayerPaint | undefined,
  air?: AirCtx,
): void {
  if (!paint) {
    pushRing(buckets, 'Wall-Outer', pts, speed, alignedSeam, lw, {}, air);
    return;
  }
  if (pts.length < 3 || polylineLength(pts, true) <= lw * 0.6) return;
  const ring = alignedSeam ? rotateAligned(pts) : pts;
  const n = ring.length;
  const colors: (string | null)[] = new Array(n);
  let allSame = true;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    colors[i] = paint.side(a[0], a[1], b[0], b[1]);
    if (i > 0 && colors[i] !== colors[0]) allSame = false;
  }
  if (allSame) {
    buckets['Wall-Outer'].push({
      feature: 'Wall-Outer',
      points: ring,
      closed: true,
      ...pathSpeed(speed, ring, true, air),
      ...styleFor(paint, colors[0]),
    });
    return;
  }
  // Start at a color change so every run is one open path.
  let start = 0;
  for (let i = 0; i < n; i++) {
    if (colors[i] !== colors[(i - 1 + n) % n]) {
      start = i;
      break;
    }
  }
  let i = 0;
  while (i < n) {
    const c = colors[(start + i) % n];
    const run: Pt[] = [ring[(start + i) % n]];
    let j = i;
    while (j < n && colors[(start + j) % n] === c) {
      run.push(ring[(start + j + 1) % n]);
      j++;
    }
    if (run.length >= 2 && polylineLength(run, false) > lw * 0.6) {
      buckets['Wall-Outer'].push({
        feature: 'Wall-Outer',
        points: run,
        closed: false,
        ...pathSpeed(speed, run, false, air),
        ...styleFor(paint, c),
      });
    }
    i = j;
  }
}

// ---- Adhesion: skirt and brim on the first layer. ----

export function addSkirtPaths(
  buckets: PathBuckets,
  base: CrossSection,
  s: PrintSettings,
  lw: number,
  alignedSeam: boolean,
): void {
  for (let j = 0; j < s.skirtLoops; j++) {
    const dist = Math.max(0.2, s.skirtDistance) + (j + 0.5) * lw;
    const ring = base.offset(dist, 'Round');
    for (const poly of crossSectionPolygons(ring)) pushRing(buckets, 'Skirt', poly, s.firstLayerSpeed, alignedSeam, lw);
    ring.delete();
  }
}

export function addBrimPaths(
  buckets: PathBuckets,
  footprint: CrossSection,
  s: PrintSettings,
  lw: number,
  alignedSeam: boolean,
): void {
  // Round to the nearest line count so the brim does not grow past the set width.
  const loops = Math.max(1, Math.min(60, Math.round(s.brimWidth / lw)));
  for (let k = 0; k < loops; k++) {
    const ring = footprint.offset((k + 0.5) * lw, 'Round');
    if (!ring.isEmpty()) {
      for (const poly of crossSectionPolygons(ring)) pushRing(buckets, 'Brim', poly, s.firstLayerSpeed, alignedSeam, lw);
    }
    ring.delete();
  }
}

// ---- Supports: sparse grid, dense on the top interface layers. ----

export function addSupportPaths(
  buckets: PathBuckets,
  region: CrossSection,
  dense: boolean,
  s: PrintSettings,
  lw: number,
  speed: number,
): void {
  const spacing = dense ? lw : lw / Math.max(0.05, s.supportDensity / 100);
  const polys = crossSectionPolygons(region);
  for (const angle of [0, 90]) {
    for (const [a, b] of scanlineSegments(polys, spacing, angle)) {
      buckets.Support.push({ feature: 'Support', points: [a, b], closed: false, speed });
    }
  }
}

// ---- Model: walls, gap fill and infill for one object on one layer. ----

export interface ModelLayerContext {
  lineIndex: number;
  isSolid: boolean;
  lw: number;
  perimeters: number;
  gapFill: boolean;
  density: number;
  infillPattern: InfillPattern;
  wallSpeed: number;
  solidSpeed: number;
  infillSpeed: number;
  alignedSeam: boolean;
  /** Paint colors of this object on this layer. Missing = one color (tool 0). */
  paint?: LayerPaint;
  /** Region of this layer that has no model below it (polygons). Lines there are bridges. */
  overAir?: [number, number][][];
  /** Speed for bridge lines (mm/s). Missing = solid speed. */
  bridgeSpeed?: number;
}

export function addModelLayerPaths(buckets: PathBuckets, cs: CrossSection, ctx: ModelLayerContext): void {
  const { lw, perimeters, density, alignedSeam } = ctx;
  const baseStyle = styleFor(ctx.paint, null);

  // Walls: k = 0 is the outer wall.
  for (let k = perimeters - 1; k >= 0; k--) {
    const inset = (k + 0.5) * lw;
    const ring = cs.offset(-inset, 'Miter', 2);
    const feature: Feature = k === 0 ? 'Wall-Outer' : 'Wall-Inner';
    for (const poly of crossSectionPolygons(ring)) {
      if (k === 0) pushWallRing(buckets, poly, ctx.wallSpeed, alignedSeam, lw, ctx.paint, ctx);
      else pushRing(buckets, feature, poly, ctx.wallSpeed, alignedSeam, lw, baseStyle, ctx);
    }
    ring.delete();
  }

  // Region available for infill: inside all walls.
  const inner = cs.offset(-perimeters * lw, 'Miter', 2);
  if (inner.area() > 1e-3) {
    // Gap fill: thin walls are the parts of the inner region that vanish in
    // a small open (shrink by r, then grow by r again). Normal infill would
    // leave holes there, so they get dense single lines instead. The rest
    // (the thick core) takes solid or infill lines. A small open also rounds
    // convex corners of thick parts (about 0.06 mm² per corner); slivers
    // under two line widths squared are ignored.
    let thick: CrossSection | null = null;
    if (ctx.gapFill) {
      const r = 0.75 * lw;
      const shrunk = inner.offset(-r, 'Round');
      if (!shrunk.isEmpty()) {
        thick = shrunk.offset(r, 'Round');
      }
      shrunk.delete();
      if (thick && thick.area() <= 1e-3) {
        thick.delete();
        thick = null;
      }
      const thin = thick ? inner.subtract(thick) : cloneSection(inner);
      if (!thin.isEmpty() && thin.area() > 2 * lw * lw) {
        const angle = ctx.lineIndex % 2 === 0 ? 45 : 135;
        const thinPolys = crossSectionPolygons(thin);
        const ring = polygonsPerimeter(thinPolys);
        // Narrow gaps print with a thinner line, so the plastic fits the wall.
        const thinWidth = ring > 1e-6 ? Math.max(0.4 * lw, Math.min(lw, (2 * thin.area()) / ring)) : lw;
        const spacing = Math.min(lw, thinWidth);
        for (const [a, b] of scanlineSegments(thinPolys, spacing, angle)) {
          // Gap fill on a visible solid layer takes the top or bottom face color too.
          const color = ctx.paint && ctx.isSolid ? ctx.paint.solid((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) : null;
          buckets['Gap-Fill'].push({
            feature: 'Gap-Fill',
            points: [a, b],
            closed: false,
            ...lineStyle(ctx.solidSpeed, a, b, ctx),
            ...(thinWidth < lw - 1e-6 ? { width: thinWidth } : {}),
            ...(color ? styleFor(ctx.paint, color) : baseStyle),
          });
        }
      }
      thin.delete();
    }
    // With gap fill on, only the thick core takes solid or infill lines. Thin walls
    // were already filled above, so they must not be filled a second time.
    const fill = ctx.gapFill ? thick : inner;
    if (fill && fill.area() > 1e-3) {
      const polys = crossSectionPolygons(fill);
      if (ctx.isSolid) {
        const angle = ctx.lineIndex % 2 === 0 ? 45 : 135;
        for (const [a, b] of scanlineSegments(polys, lw, angle)) {
          const color = ctx.paint ? ctx.paint.solid((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) : null;
          buckets.Solid.push({
            feature: 'Solid',
            points: [a, b],
            closed: false,
            ...lineStyle(ctx.solidSpeed, a, b, ctx),
            ...styleFor(ctx.paint, color),
          });
        }
      } else if (density > 0) {
        const spacing = lw / density;
        if (ctx.infillPattern === 'grid') {
          // The two line directions share the density: each fills half of it. At 100%
          // each direction prints lines 2 line widths apart, so the solid is full with no extra plastic.
          for (const angle of [45, 135]) {
            for (const [a, b] of scanlineSegments(polys, spacing * 2, angle)) {
              buckets.Infill.push({ feature: 'Infill', points: [a, b], closed: false, ...lineStyle(ctx.infillSpeed, a, b, ctx), ...baseStyle });
            }
          }
        } else if (ctx.infillPattern === 'lines') {
          const angle = ctx.lineIndex % 2 === 0 ? 45 : 135;
          for (const [a, b] of scanlineSegments(polys, spacing, angle)) {
            buckets.Infill.push({ feature: 'Infill', points: [a, b], closed: false, ...lineStyle(ctx.infillSpeed, a, b, ctx), ...baseStyle });
          }
        } else {
          // Concentric: nested offsets of the inner region.
          for (let j = 0; j < 200; j++) {
            const loop = fill.offset(-(j + 0.5) * spacing, 'Miter', 2);
            if (loop.isEmpty() || loop.area() <= 1e-3) {
              loop.delete();
              break;
            }
            for (const poly of crossSectionPolygons(loop)) {
              pushRing(buckets, 'Infill', poly, ctx.infillSpeed, alignedSeam, lw, baseStyle, ctx);
            }
            loop.delete();
          }
        }
      }
    }
    if (thick) thick.delete();
  }
  inner.delete();
}
