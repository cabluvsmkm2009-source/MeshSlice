import type { CrossSection } from 'manifold-3d';
import { polylineLength, type Pt } from './infill';
import type { Feature, InfillPattern, SeamPosition, WallGenerator } from './types';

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
  /** Extrusion multiplier when it differs from the normal flow (ironing uses a low flow). */
  flow?: number;
  /** Keep the path order and direction from the generator (monotonic top fill). */
  monotonic?: boolean;
  /** Seam paint set the starting point of this ring; do not turn it to nearest or random. */
  seamLocked?: boolean;
  /** Flow multiplier per segment (scarf seam). Missing = path.flow for every segment. */
  segFlow?: number[];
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

export type PathStyle = { tool?: number; paint?: string; width?: number };

/** Air region and bridge speed of one layer: paths there print slower with full fan. */
export interface AirCtx {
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
export function styleFor(paint: LayerPaint | undefined, color: string | null): PathStyle {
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
    Raft: [],
    'Wall-Inner': [],
    'Wall-Outer': [],
    'Gap-Fill': [],
    Solid: [],
    Ironing: [],
    'Prime tower': [],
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
    // Monotonic top fill: keep the generator order and direction (all lines go the same way).
    const mono = paths.findIndex((p, i) => !used[i] && p.monotonic);
    if (mono >= 0) {
      used[mono] = 1;
      const p = paths[mono];
      const ordered = [...p.points];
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
        ...(p.flow !== undefined ? { flow: p.flow } : {}),
        ...(p.seamLocked ? { seamLocked: true } : {}),
        ...(p.segFlow ? { segFlow: p.segFlow } : {}),
      });
      continue;
    }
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
        if (p.seamLocked) {
          // Painted seam start: keep the first point as given.
          df = Math.hypot(pts[0][0] - px, pts[0][1] - py);
        } else if (seam === 'nearest') {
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
        const d = p.seamLocked ? df : Math.min(df, dr);
        if (d < bestD) {
          bestD = d;
          best = i;
          bestStart = start;
          bestRev = p.seamLocked ? false : dr < df;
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
      ...(p.flow !== undefined ? { flow: p.flow } : {}),
      ...(p.seamLocked ? { seamLocked: true } : {}),
      ...(p.segFlow ? { segFlow: p.segFlow } : {}),
    });
  }
  return out;
}

/** Speed and bridge flag of a path: bridge speed when any segment lies over air. */
export function pathSpeed(speed: number, pts: Pt[], closed: boolean, air?: AirCtx): { speed: number; bridge?: boolean } {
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
export function lineStyle(base: number, a: Pt, b: Pt, ctx: ModelLayerContext): { speed: number; bridge?: boolean } {
  if (ctx.overAir?.length && isOverAir(ctx.overAir, a, b)) return { speed: ctx.bridgeSpeed ?? base, bridge: true };
  return { speed: base };
}

/** Add a closed ring to its bucket. Rings shorter than a line are dropped. */
export function pushRing(
  buckets: PathBuckets,
  feature: Feature,
  pts: Pt[],
  speed: number,
  alignedSeam: boolean,
  lw: number,
  style: PathStyle = {},
  air?: AirCtx,
  locked = false,
): void {
  if (pts.length < 3 || polylineLength(pts, true) <= lw * 0.6) return;
  buckets[feature].push({
    feature,
    points: alignedSeam ? rotateAligned(pts) : pts,
    closed: true,
    ...pathSpeed(speed, pts, true, air),
    ...style,
    ...(locked ? { seamLocked: true } : {}),
  });
}

/**
 * Add an outer wall ring. With paint colors, each ring segment takes the color of the side face
 * next to it. A ring with more than one color becomes open paths, one per color run.
 */

/** Rotate a closed ring so it starts at the vertex nearest to any of the anchor points. */
export function rotateToSeam(points: Pt[], anchors: Pt[]): Pt[] {
  if (points.length < 3 || anchors.length === 0) return points;
  let idx = 0;
  let best = Infinity;
  for (let i = 0; i < points.length; i++) {
    for (const a of anchors) {
      const dx = points[i][0] - a[0];
      const dy = points[i][1] - a[1];
      const d = dx * dx + dy * dy;
      if (d < best) {
        best = d;
        idx = i;
      }
    }
  }
  if (idx === 0) return points;
  return [...points.slice(idx), ...points.slice(0, idx)];
}

function fuzzyNoise(x: number, y: number, seed: number): number {
  const v = Math.sin(x * 12.9898 + y * 78.233 + seed * 37.719 + 0.5) * 43758.5453;
  return v - Math.floor(v);
}

/**
 * Fuzzy skin: resample a closed outer wall ring and push points out along their normal by
 * a small pseudo-random amount. With opt.painted, only sides whose midpoint passes the test move.
 */
export function fuzzyRing(points: Pt[], opt: NonNullable<ModelLayerContext['fuzzy']>): Pt[] {
  const n = points.length;
  if (n < 3) return points;
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  const ccw = area2 >= 0 ? 1 : -1;
  const spacing = Math.max(0.2, opt.pointDist);
  const thick = Math.max(0, opt.thickness);
  if (thick <= 0) return points;
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    const active = !opt.painted || opt.painted(a[0], a[1], b[0], b[1]);
    if (!active) {
      out.push(b);
      continue;
    }
    // Outward normal: right of the edge for a counter-clockwise polygon.
    let nx = (dy / len) * ccw;
    let ny = (-dx / len) * ccw;
    // A hole ring can have either winding. Use the material cross-section itself:
    // the side with material is inward, so flip the normal when the probe lands in material.
    if (opt.material) {
      const mx = (a[0] + b[0]) / 2;
      const my = (a[1] + b[1]) / 2;
      const probe = opt.probe ?? 0.4;
      if (opt.material(mx + nx * probe, my + ny * probe)) {
        nx = -nx;
        ny = -ny;
      }
    }
    const steps = Math.max(1, Math.ceil(len / spacing));
    for (let k = 1; k <= steps; k++) {
      const t = k / steps;
      const x = a[0] + dx * t;
      const y = a[1] + dy * t;
      const amp = thick * (0.3 + 0.7 * fuzzyNoise(x, y, opt.seed));
      out.push([x + nx * amp, y + ny * amp]);
    }
  }
  return out.length >= 3 ? out : points;
}

/**
 * Flow multiplier for each segment of an outer wall ring with a scarf seam: the flow eases in
 * over the first scarfLength mm and eases out over the last scarfLength mm, meeting at the seam.
 */
function scarfFlows(points: Pt[], scarfLength: number): number[] | undefined {
  const n = points.length;
  let total = 0;
  const lens: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    lens.push(len);
    total += len;
  }
  if (total < 1e-6) return undefined;
  const ramp = Math.min(scarfLength, total / 3);
  const out: number[] = [];
  let at = 0;
  for (let i = 0; i < n; i++) {
    const mid = at + lens[i] / 2;
    at += lens[i];
    let f = 1;
    if (mid < ramp) f = 0.2 + 0.8 * (mid / ramp);
    else if (mid > total - ramp) f = 0.2 + 0.8 * ((total - mid) / ramp);
    out.push(Math.max(0.1, Math.min(1, f)));
  }
  return out;
}

/** Enlarge a hole contour (a loop inside another loop) by delta radius, for polyhole correction. */
export function adjustSmallHole(polys: Pt[][], index: number, delta: number): Pt[] {
  const poly = polys[index];
  if (poly.length < 3 || delta <= 0) return poly;
  const [px, py] = poly[0];
  let isHole = false;
  for (let j = 0; j < polys.length; j++) {
    if (j !== index && pointInPolygons([polys[j]], px, py)) {
      isHole = true;
      break;
    }
  }
  if (!isHole) return poly;
  let area2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const cr = a[0] * b[1] - b[0] * a[1];
    area2 += cr;
    cx += (a[0] + b[0]) * cr;
    cy += (a[1] + b[1]) * cr;
  }
  if (Math.abs(area2) < 1e-9) return poly;
  cx /= 3 * area2;
  cy /= 3 * area2;
  const radius = Math.sqrt(Math.abs(area2) / (2 * Math.PI));
  if (radius > 8) return poly;
  const k = (radius + delta) / radius;
  return poly.map(([x, y]) => [cx + (x - cx) * k, cy + (y - cy) * k] as Pt);
}

export function pushWallRing(
  buckets: PathBuckets,
  pts: Pt[],
  speed: number,
  alignedSeam: boolean,
  lw: number,
  paint: LayerPaint | undefined,
  air?: AirCtx,
  seamAnchors?: Pt[],
  width?: number,
  scarf?: { length: number },
): void {
  const anchored = pts.length >= 3 && seamAnchors && seamAnchors.length > 0;
  const startRing = anchored ? rotateToSeam(pts, seamAnchors as Pt[]) : pts;
  const wallStyle: PathStyle = width !== undefined && Math.abs(width - lw) > 1e-6 ? { width } : {};
  if (!paint) {
    const ring = anchored ? startRing : alignedSeam ? rotateAligned(pts) : pts;
    if (pts.length < 3 || polylineLength(pts, true) <= lw * 0.6) return;
    const scarfLen = scarf && scarf.length > 0 ? scarf.length : 0;
    const total = polylineLength(ring, true);
    const path = {
      feature: 'Wall-Outer' as const,
      points: ring,
      closed: true,
      ...pathSpeed(speed, ring, true, air),
      ...wallStyle,
      ...(anchored || scarfLen > 0 ? { seamLocked: true } : {}),
    };
    let segFlow: number[] | undefined;
    if (scarfLen > 0 && total > lw * 2) segFlow = scarfFlows(ring, scarfLen);
    buckets['Wall-Outer'].push(segFlow ? { ...path, segFlow } : path);
    return;
  }
  if (pts.length < 3 || polylineLength(pts, true) <= lw * 0.6) return;
  const ring = anchored ? startRing : alignedSeam ? rotateAligned(pts) : pts;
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
      ...wallStyle,
      ...(anchored ? { seamLocked: true } : {}),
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
        ...wallStyle,
      });
    }
    i = j;
  }
}
export interface ModelLayerContext {
  lineIndex: number;
  /** The whole layer is a solid shell layer. */
  isSolid: boolean;
  /** Part of the layer that is top or bottom skin (ledges, overhang undersides). The rest gets infill. */
  skin?: CrossSection;
  lw: number;
  perimeters: number;
  wallGenerator?: WallGenerator;
  preciseWalls?: boolean;
  /** Outer wall extrusion width when precise walls are on (mm). */
  outerWidth?: number;
  /** Polyhole correction: enlarge small hole contours by this radius (mm). */
  polyhole?: { compensation: number };
  scarf?: { length: number };
  gapFill: boolean;
  density: number;
  infillPattern: InfillPattern;
  wallSpeed: number;
  /** Outer wall speed when it differs from the other walls (overhang slowdown). */
  outerWallSpeed?: number;
  solidSpeed: number;
  /** Gap fill speed when it differs from the solid speed. */
  gapFillSpeed?: number;
  infillSpeed: number;
  alignedSeam: boolean;
  /** Paint colors of this object on this layer. Missing = one color (tool 0). */
  paint?: LayerPaint;
  /** Region of this layer that has no model below it (polygons). Lines there are bridges. */
  overAir?: [number, number][][];
  /** Speed for bridge lines (mm/s). Missing = solid speed. */
  bridgeSpeed?: number;
  /** Ironing over top solid layers: flow multiplier, speed and line spacing. */
  ironing?: { flow: number; speed: number; spacing: number };
  /** True when this layer is a top solid layer (ironing runs here). */
  topSurface?: boolean;
  /** Print top solid lines in one direction and keep their scan order. */
  monotonicTop?: boolean;
  /** Plate X/Y points where seams should start (seam paint). */
  seamAnchors?: Pt[];
  /** Fuzzy skin: random outward bumps on outer walls. Painted limits the bumps to painted sides. */
  fuzzy?: {
    thickness: number;
    pointDist: number;
    seed: number;
    painted?: (x1: number, y1: number, x2: number, y2: number) => boolean;
    /** True when the point is inside the layer's material. Used to point bumps away from it. */
    material?: (x: number, y: number) => boolean;
    /** Distance from the outer wall center line to probe for material. */
    probe?: number;
  };
}
