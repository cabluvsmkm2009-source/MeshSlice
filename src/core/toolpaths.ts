import type { CrossSection } from 'manifold-3d';
import { clipSegmentsToPolygons, honeycombSegments, polylineLength, scanlineSegments, type Pt } from './infill';
import { cloneSection, crossSectionPolygons } from './crossSection';
import type { Feature, InfillPattern, PrintSettings, SeamPosition, WallGenerator } from './types';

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

type PathStyle = { tool?: number; paint?: string; width?: number };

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
function adjustSmallHole(polys: Pt[][], index: number, delta: number): Pt[] {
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

function pushWallRing(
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

// ---- Adhesion: skirt and brim on the first layer. ----

export function addSkirtPaths(buckets: PathBuckets, base: CrossSection, s: PrintSettings, lw: number, alignedSeam: boolean): void {
  for (let j = 0; j < s.skirtLoops; j++) {
    const dist = Math.max(0.2, s.skirtDistance) + (j + 0.5) * lw;
    const ring = base.offset(dist, 'Round');
    for (const poly of crossSectionPolygons(ring)) {
      pushRing(buckets, 'Skirt', poly, Math.min(s.firstLayerSpeed, s.skirtSpeed), alignedSeam, lw);
    }
    ring.delete();
  }
}

export function addBrimPaths(buckets: PathBuckets, footprint: CrossSection, s: PrintSettings, lw: number, alignedSeam: boolean): void {
  // Round to the nearest line count so the brim does not grow past the set width.
  const loops = Math.max(1, Math.min(60, Math.round(s.brimWidth / lw)));
  for (let k = 0; k < loops; k++) {
    const ring = footprint.offset((k + 0.5) * lw, 'Round');
    if (!ring.isEmpty()) {
      for (const poly of crossSectionPolygons(ring)) {
        pushRing(buckets, 'Brim', poly, Math.min(s.firstLayerSpeed, s.brimSpeed), alignedSeam, lw);
      }
    }
    ring.delete();
  }
}

// ---- Supports: sparse grid, dense on the top interface layers. ----

/** Tree support paths: two round walls along the branch region. Interface layers fill the region. */
function addTreeSupportPaths(
  buckets: PathBuckets,
  region: CrossSection,
  dense: boolean,
  s: PrintSettings,
  lw: number,
  speed: number,
): void {
  const lineSpeed = dense ? Math.min(s.supportInterfaceSpeed, speed) : speed;
  const maxLoops = dense ? 40 : 2;
  for (let k = 0; k < maxLoops; k++) {
    const ring = region.offset(-(k + 0.5) * lw, 'Round');
    if (ring.isEmpty() || ring.area() <= 1e-4) {
      ring.delete();
      break;
    }
    for (const poly of crossSectionPolygons(ring)) {
      pushRing(buckets, 'Support', poly, lineSpeed, false, lw);
    }
    ring.delete();
  }
}

export function addSupportPaths(
  buckets: PathBuckets,
  region: CrossSection,
  dense: boolean,
  s: PrintSettings,
  lw: number,
  speed: number,
  layerIndex = 0,
): void {
  const style = s.supportStyle;
  const lineSpeed = dense ? Math.min(s.supportInterfaceSpeed, speed) : speed;
  const polys = crossSectionPolygons(region);
  if (dense) {
    // Dense interface layers use the interface pattern for every support style.
    if (s.supportInterfacePattern === 'concentric') {
      for (let k = 0; k < 80; k++) {
        const ring = region.offset(-(k + 0.5) * lw, 'Round');
        if (ring.isEmpty() || ring.area() <= 1e-4) {
          ring.delete();
          break;
        }
        for (const poly of crossSectionPolygons(ring)) {
          pushRing(buckets, 'Support', poly, lineSpeed, false, lw);
        }
        ring.delete();
      }
      return;
    }
    const angles = s.supportInterfacePattern === 'grid' ? [0, 90] : [(layerIndex % 2) * 90];
    for (const angle of angles) {
      for (const [a, b] of scanlineSegments(polys, lw, angle)) {
        buckets.Support.push({ feature: 'Support', points: [a, b], closed: false, speed: lineSpeed });
      }
    }
    return;
  }
  if (style === 'organic') {
    // Round branch walls along the tree region.
    addTreeSupportPaths(buckets, region, false, s, lw, speed);
    return;
  }
  const spacing = lw / Math.max(0.05, s.supportDensity / 100);
  if (style === 'tree') {
    // A single branch outline plus a coarse cross lattice inside the tree region.
    for (const poly of polys) pushRing(buckets, 'Support', poly, lineSpeed, false, lw);
    for (const angle of [0, 90]) {
      for (const [a, b] of scanlineSegments(polys, spacing, angle)) {
        buckets.Support.push({ feature: 'Support', points: [a, b], closed: false, speed: lineSpeed });
      }
    }
    return;
  }
  if (style === 'snug') {
    // A support wall hugs the region outline; sparse lines fill the inside.
    for (const poly of polys) pushRing(buckets, 'Support', poly, lineSpeed, false, lw);
  }
  if (style === 'hybrid') addTreeSupportPaths(buckets, region, false, s, lw, speed);
  // Grid and hybrid use two crossing directions; normal uses one direction per layer.
  const angles = style === 'normal' ? [(layerIndex % 2) * 90] : [0, 90];
  for (const angle of angles) {
    for (const [a, b] of scanlineSegments(polys, spacing, angle)) {
      buckets.Support.push({ feature: 'Support', points: [a, b], closed: false, speed: lineSpeed });
    }
  }
}

/** Raft layers: dense base lines under the model footprint. The footprint is already expanded. */
export function addRaftPaths(
  buckets: PathBuckets,
  footprint: CrossSection,
  layerIndex: number,
  layers: number,
  s: PrintSettings,
  lw: number,
  alignedSeam: boolean,
): void {
  const polys = crossSectionPolygons(footprint);
  const spacing = lw;
  const isInterface = layerIndex === layers - 1;
  const angles = isInterface ? [45] : layerIndex % 2 === 0 ? [0] : [90];
  for (const angle of angles) {
    for (const [a, b] of scanlineSegments(polys, spacing, angle)) {
      buckets.Raft.push({ feature: 'Raft', points: [a, b], closed: false, speed: Math.min(s.firstLayerSpeed, s.supportSpeed) });
    }
  }
  // Outline loop on every raft layer keeps the pad edge clean.
  for (const poly of polys) {
    pushRing(buckets, 'Raft', poly, Math.min(s.firstLayerSpeed, s.supportSpeed), alignedSeam, lw);
  }
}

// ---- Model: walls, gap fill and infill for one object on one layer. ----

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

/**
 * Skin area inside the walls, as a new section. The skin reaches one line past the open surface,
 * so on steep slopes a strip about one line wide has its whole surface under the walls. Strips up to
 * 1.24 lines (at most a quarter line of surface) are dropped. Returns null when nothing is left.
 */
function skinInside(core: CrossSection, skin: CrossSection, lw: number): CrossSection | null {
  const raw = core.intersect(skin);
  const shrunk = raw.offset(-0.62 * lw, 'Miter', 2);
  raw.delete();
  const out = shrunk.offset(0.62 * lw, 'Miter', 2);
  shrunk.delete();
  if (out.isEmpty() || out.area() <= lw * lw) {
    out.delete();
    return null;
  }
  return out;
}

export function addModelLayerPaths(buckets: PathBuckets, cs: CrossSection, ctx: ModelLayerContext): void {
  const { lw, perimeters, density, alignedSeam } = ctx;
  const baseStyle = styleFor(ctx.paint, null);
  const csPolys = ctx.fuzzy ? crossSectionPolygons(cs) : null;
  const fuzzyOpt =
    ctx.fuzzy && csPolys
      ? { ...ctx.fuzzy, material: (x: number, y: number) => pointInPolygons(csPolys, x, y), probe: lw * 0.5 + 0.15 }
      : ctx.fuzzy;

  // Variable-width walls (Arachne style): when a section is thinner than the set
  // number of walls, use fewer, wider or narrower walls that fill the section.
  let wallCount = perimeters;
  let wallWidth = lw;
  if (ctx.wallGenerator === 'arachne' && perimeters > 0) {
    const allPolys = crossSectionPolygons(cs);
    const perim = polygonsPerimeter(allPolys);
    const avg = perim > 1e-6 ? (2 * cs.area()) / perim : perimeters * lw;
    if (avg > 1e-6 && avg < perimeters * lw) {
      wallCount = Math.max(1, Math.min(perimeters, Math.floor(avg / lw + 0.15)));
      wallWidth = Math.max(0.5 * lw, Math.min(2.5 * lw, avg / wallCount));
    }
  }
  const outerW = ctx.preciseWalls && ctx.outerWidth !== undefined ? ctx.outerWidth : wallWidth;
  const innerStyle: PathStyle = Math.abs(wallWidth - lw) > 1e-6 ? { ...baseStyle, width: wallWidth } : baseStyle;

  // Walls: k = 0 is the outer wall.
  for (let k = wallCount - 1; k >= 0; k--) {
    const inset = k === 0 ? outerW / 2 : outerW + (k - 0.5) * wallWidth;
    const ring = cs.offset(-inset, 'Miter', 2);
    const feature: Feature = k === 0 ? 'Wall-Outer' : 'Wall-Inner';
    const ringSpeed = k === 0 ? (ctx.outerWallSpeed ?? ctx.wallSpeed) : ctx.wallSpeed;
    const ringPolys = crossSectionPolygons(ring);
    for (let pi = 0; pi < ringPolys.length; pi++) {
      let poly = ringPolys[pi];
      if (ctx.polyhole && ctx.polyhole.compensation > 0) {
        poly = adjustSmallHole(ringPolys, pi, ctx.polyhole.compensation);
      }
      if (k === 0) {
        const outer = fuzzyOpt ? fuzzyRing(poly, fuzzyOpt) : poly;
        pushWallRing(
          buckets,
          outer,
          ringSpeed,
          alignedSeam,
          lw,
          ctx.paint,
          ctx,
          ctx.seamAnchors,
          Math.abs(outerW - lw) > 1e-6 ? outerW : undefined,
          ctx.scarf,
        );
      } else {
        pushRing(buckets, feature, poly, ringSpeed, alignedSeam, lw, innerStyle, ctx);
      }
    }
    ring.delete();
  }

  // Region available for infill: inside all walls.
  const wallReserve = wallCount > 0 ? outerW + (wallCount - 1) * wallWidth : 0;
  const inner = cs.offset(-wallReserve, 'Miter', 2);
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
          const color = ctx.paint ? ctx.paint.solid((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) : null;
          buckets['Gap-Fill'].push({
            feature: 'Gap-Fill',
            points: [a, b],
            closed: false,
            ...lineStyle(ctx.gapFillSpeed ?? ctx.solidSpeed, a, b, ctx),
            ...(thinWidth < lw - 1e-6 ? { width: thinWidth } : {}),
            ...(color ? styleFor(ctx.paint, color) : baseStyle),
          });
        }
      }
      thin.delete();
    }
    // With gap fill on, only the thick core takes solid or infill lines. Thin walls
    // were already filled above, so they must not be filled a second time.
    const core = ctx.gapFill ? thick : inner;
    if (core && core.area() > 1e-3) {
      // Solid lines fill the skin; the rest of the core takes the infill pattern.
      const skin = !ctx.isSolid && ctx.skin ? skinInside(core, ctx.skin, lw) : null;
      const solid = ctx.isSolid ? core : skin;
      const fill = ctx.isSolid ? null : skin ? core.subtract(skin) : core;
      if (solid) {
        const polys = crossSectionPolygons(solid);
        const angle = ctx.lineIndex % 2 === 0 ? 45 : 135;
        for (const [a, b] of scanlineSegments(polys, lw, angle)) {
          const color = ctx.paint ? ctx.paint.solid((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) : null;
          buckets.Solid.push({
            feature: 'Solid',
            points: [a, b],
            closed: false,
            ...(ctx.monotonicTop && ctx.topSurface ? { monotonic: true } : {}),
            ...lineStyle(ctx.solidSpeed, a, b, ctx),
            ...styleFor(ctx.paint, color),
          });
        }
        // Ironing: after the top solid lines, one more set of close, low-flow lines
        // at slow speed melts the top surface smooth.
        if (ctx.ironing && ctx.topSurface) {
          const spacing = Math.max(0.02, ctx.ironing.spacing);
          for (const [a, b] of scanlineSegments(polys, spacing, angle)) {
            const color = ctx.paint ? ctx.paint.solid((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) : null;
            buckets.Ironing.push({
              feature: 'Ironing',
              points: [a, b],
              closed: false,
              speed: ctx.ironing.speed,
              flow: ctx.ironing.flow,
              ...styleFor(ctx.paint, color),
            });
          }
        }
      }
      if (fill && density > 0 && fill.area() > 1e-3) {
        const polys = crossSectionPolygons(fill);
        const spacing = lw / density;
        const pushInfillSeg = (a: Pt, b: Pt) => {
          buckets.Infill.push({ feature: 'Infill', points: [a, b], closed: false, ...lineStyle(ctx.infillSpeed, a, b, ctx), ...baseStyle });
        };
        if (ctx.infillPattern === 'grid') {
          // The two line directions share the density: each fills half of it. At 100%
          // each direction prints lines 2 line widths apart, so the solid is full with no extra plastic.
          for (const angle of [45, 135]) {
            for (const [a, b] of scanlineSegments(polys, spacing * 2, angle)) pushInfillSeg(a, b);
          }
        } else if (ctx.infillPattern === 'lines') {
          const angle = ctx.lineIndex % 2 === 0 ? 45 : 135;
          for (const [a, b] of scanlineSegments(polys, spacing, angle)) pushInfillSeg(a, b);
        } else if (ctx.infillPattern === 'triangles') {
          // Three line directions share the density.
          for (const angle of [0, 60, 120]) {
            for (const [a, b] of scanlineSegments(polys, spacing * 3, angle)) pushInfillSeg(a, b);
          }
        } else if (ctx.infillPattern === 'honeycomb') {
          // Hexagon cells. The cell edge is sized so the line length gives the set density.
          const cell = Math.max(spacing * 1.1547, lw * 1.2);
          for (const [a, b] of honeycombSegments(polys, cell, false)) pushInfillSeg(a, b);
        } else if (ctx.infillPattern === 'trihexagon') {
          // Hexagon cells with a triangle inside every other cell. The cell size is set
          // so the combined hexagon and triangle line length gives the set density.
          const cell = Math.max(spacing * 2.1, lw * 2);
          for (const [a, b] of honeycombSegments(polys, cell, true)) pushInfillSeg(a, b);
        } else if (ctx.infillPattern === 'cubic') {
          // Square grid in XY that shifts by half a cell each layer, so the cells stack as cubes.
          const sDir = spacing * 2;
          const phase = sDir * (ctx.lineIndex % 2 === 0 ? 0.25 : 0.75);
          for (const angle of [0, 90]) {
            for (const [a, b] of scanlineSegments(polys, sDir, angle, phase)) pushInfillSeg(a, b);
          }
        } else if (ctx.infillPattern === 'adaptivecubic') {
          // Bands from the walls inward: dense near the walls, sparse in the middle.
          let minX = Infinity,
            minY = Infinity,
            maxX = -Infinity,
            maxY = -Infinity;
          for (const poly of polys) {
            for (const [x, y] of poly) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
          const minDim = Math.max(1, Math.min(maxX - minX, maxY - minY));
          const bandWidth = Math.max(lw * 3, minDim * 0.12);
          // Relative density of each band from the wall inward. The spacings are scaled by the
          // weighted average so the part as a whole still gets the set density.
          const factors = [2.2, 1.4, 0.8, 0.45];
          const bands: { polys: Pt[][]; factor: number }[] = [];
          let totalArea = 0;
          let weightedArea = 0;
          for (let k = 0; k < factors.length; k++) {
            const outer = k === 0 ? cloneSection(fill) : fill.offset(-k * bandWidth, 'Miter', 2);
            if (outer.isEmpty() || outer.area() <= 1e-3) {
              outer.delete();
              break;
            }
            const innerCs = fill.offset(-(k + 1) * bandWidth, 'Miter', 2);
            const hasInner = !innerCs.isEmpty() && innerCs.area() > 1e-3;
            const region = hasInner ? outer.subtract(innerCs) : outer;
            const area = region.area();
            if (area > 1e-3) {
              bands.push({ polys: crossSectionPolygons(region), factor: factors[k] });
              totalArea += area;
              weightedArea += area * factors[k];
            }
            if (hasInner) region.delete();
            innerCs.delete();
            outer.delete();
            if (!hasInner) break;
          }
          if (totalArea > 1e-3) {
            const avgFactor = weightedArea / totalArea;
            for (const band of bands) {
              const sBand = (spacing * 2 * avgFactor) / band.factor;
              const phase = sBand * (ctx.lineIndex % 2 === 0 ? 0.25 : 0.75);
              for (const angle of [0, 90]) {
                for (const [a, b] of scanlineSegments(band.polys, sBand, angle, phase)) pushInfillSeg(a, b);
              }
            }
          }
        } else if (ctx.infillPattern === 'gyroid') {
          // Wavy lines that change angle and wave phase each layer, like a gyroid surface.
          const angle = ctx.lineIndex % 2 === 0 ? 45 : 135;
          const a = (angle * Math.PI) / 180;
          const ca = Math.cos(a);
          const sa = Math.sin(a);
          const rot: Pt[][] = polys.map((poly) => poly.map(([x, y]) => [x * ca + y * sa, -x * sa + y * ca] as Pt));
          let uMin = Infinity,
            uMax = -Infinity,
            vMin = Infinity,
            vMax = -Infinity;
          for (const poly of rot) {
            for (const [u, v] of poly) {
              if (u < uMin) uMin = u;
              if (u > uMax) uMax = u;
              if (v < vMin) vMin = v;
              if (v > vMax) vMax = v;
            }
          }
          // Only one wave direction is printed on each layer, so the full density goes to it.
          const sDir = spacing;
          const amp = sDir * 0.35;
          const wavelength = Math.max(sDir * 3, lw * 4);
          const du = Math.max(0.3, Math.min(0.8, sDir / 2));
          const phase = ctx.lineIndex * 1.3;
          const kStart = Math.ceil((vMin - amp - sDir / 2) / sDir);
          const kEnd = Math.floor((vMax + amp - sDir / 2) / sDir);
          for (let k = kStart; k <= kEnd; k++) {
            const base = sDir / 2 + k * sDir;
            let run: Pt[] = [];
            const flush = () => {
              if (run.length >= 2 && polylineLength(run, false) > lw * 0.6) {
                buckets.Infill.push({
                  feature: 'Infill',
                  points: run,
                  closed: false,
                  ...pathSpeed(ctx.infillSpeed, run, false, ctx),
                  ...baseStyle,
                });
              }
              run = [];
            };
            for (let u = uMin; u <= uMax + du * 0.5; u += du) {
              const v = base + amp * Math.sin((2 * Math.PI * u) / wavelength + phase + k * 0.35);
              if (pointInPolygons(rot, u, v)) run.push([u * ca - v * sa, u * sa + v * ca]);
              else flush();
            }
            flush();
          }
        } else if (ctx.infillPattern === 'lightning') {
          // Sparse short branches on a wide grid: fast, little plastic, little strength.
          let minX = Infinity,
            minY = Infinity,
            maxX = -Infinity,
            maxY = -Infinity;
          for (const poly of polys) {
            for (const [x, y] of poly) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
          const step = Math.max(spacing * 4, 3 * lw);
          const len = step * 0.6;
          for (let x = minX + step * 0.5; x < maxX; x += step) {
            for (let y = minY + step * 0.5; y < maxY; y += step) {
              if (!pointInPolygons(polys, x, y)) continue;
              for (const deg of [90, 210, 330]) {
                const rad = (deg * Math.PI) / 180;
                const b: Pt = [x + len * Math.cos(rad), y + len * Math.sin(rad)];
                for (const [a, e] of clipSegmentsToPolygons(polys, [x, y], b)) pushInfillSeg(a, e);
              }
            }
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
      if (skin) {
        skin.delete();
        fill?.delete();
      }
    }
    if (thick) thick.delete();
  }
  inner.delete();
}
