import type { CrossSection } from 'manifold-3d';
import { cloneSection, crossSectionPolygons } from './crossSection';
import { clipSegmentsToPolygons, honeycombSegments, polylineLength, scanlineSegments, type Pt } from './infill';
import {
  adjustSmallHole,
  fuzzyRing,
  lineStyle,
  type ModelLayerContext,
  type PathBuckets,
  type PathStyle,
  pathSpeed,
  pointInPolygons,
  polygonsPerimeter,
  pushRing,
  pushWallRing,
  styleFor,
} from './toolpaths-core';
import type { Feature } from './types';

// ---- Model: walls, gap fill and infill for one object on one layer. ----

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

/** Fill a region with the infill pattern at the set density. */
function addInfill(buckets: PathBuckets, fill: CrossSection, ctx: ModelLayerContext, baseStyle: PathStyle): void {
  const { lw, density, alignedSeam } = ctx;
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
      if (fill && density > 0 && fill.area() > 1e-3) addInfill(buckets, fill, ctx, baseStyle);
      if (skin) {
        skin.delete();
        fill?.delete();
      }
    }
    if (thick) thick.delete();
  }
  inner.delete();
}
