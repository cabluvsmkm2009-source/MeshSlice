import type { CrossSection } from 'manifold-3d';
import { cloneSection, crossSectionPolygons } from './crossSection';
import { getKernel } from './kernel';
import { pointInPolygons } from './toolpaths-core';
import type { Pt } from './infill';
import type { PrintSettings } from './types';

/** Painted support modifiers in layer space: XY areas that force support or block it. */
export interface SupportModifiers {
  /** Enforce: per layer, area that gets support below this layer. */
  enforce: (CrossSection | null)[];
  /** Block: per layer, area where support is removed from this layer down. */
  block: (CrossSection | null)[];
}

export interface SupportPlan {
  /** Support area on each layer; null when the layer has no support. */
  supportRegions: (CrossSection | null)[];
  /** True when the support on that layer is solid (top interface). */
  interfaceFlags: boolean[];
}

/**
 * Plan supports top-down from overhang regions, then keep only the support that
 * can stand on the bed, on the model, or on support below it.
 * `modelCs` holds the merged model section of each layer (null when empty).
 * `heights` holds the thickness of each layer (mm).
 */
export function planSupports(
  modelCs: (CrossSection | null)[],
  totalLayers: number,
  s: PrintSettings,
  heights: number[],
  /** True when layers have different thickness (adaptive, variable layer height or height ranges). */
  varyingLayers = false,
  /** Support enforcer and blocker paint, already mapped to layers. */
  mods?: SupportModifiers,
): SupportPlan {
  const supportRegions: (CrossSection | null)[] = new Array<CrossSection | null>(totalLayers).fill(null);
  const interfaceFlags: boolean[] = new Array<boolean>(totalLayers).fill(false);
  if (!s.support) return { supportRegions, interfaceFlags };
  if (s.supportStyle === 'tree' || s.supportStyle === 'organic') {
    return planTreeSupports(modelCs, totalLayers, s, heights, varyingLayers, mods);
  }

  const { overhangs, hasOverhang } = overhangLayers(modelCs, totalLayers, s, heights, mods);
  const blockCol = blockLayers(mods, totalLayers);

  // Top-down demand: support printed on layer li holds overhangs at li + 1 and
  // the support above it, and keeps the wall gap to the model on layer li.
  const demand: (CrossSection | null)[] = new Array<CrossSection | null>(totalLayers).fill(null);
  let carry: CrossSection | null = null;
  for (let li = totalLayers - 1; li >= 0; li--) {
    const above = li + 1 < totalLayers ? overhangs[li + 1] : null;
    if (above) overhangs[li + 1] = null;
    let region: CrossSection | null;
    if (above && carry) {
      region = above.add(carry);
      above.delete();
    } else if (above) {
      region = above;
    } else if (carry) {
      // Keep the demand entry of the layer above intact for the pass below.
      region = cloneSection(carry);
    } else {
      region = null;
    }
    const m = modelCs[li];
    if (region && m) {
      const block = m.offset(Math.max(0, s.supportGap), 'Round');
      const kept = region.subtract(block);
      block.delete();
      region.delete();
      if (kept.isEmpty() || kept.area() <= 1e-3) {
        kept.delete();
        region = null;
      } else {
        region = kept;
      }
    }
    const blk = blockCol?.[li] ?? null;
    if (region && blk) {
      const kept = region.subtract(blk);
      region.delete();
      if (kept.isEmpty() || kept.area() <= 1e-3) {
        kept.delete();
        region = null;
      } else {
        region = kept;
      }
    }
    if (region && region.area() <= 1e-3) {
      region.delete();
      region = null;
    }
    demand[li] = region;
    carry = region;
  }
  if (blockCol) for (const b of blockCol) if (b) b.delete();
  for (const ov of overhangs) if (ov) ov.delete();

  keepStanding(demand, modelCs, totalLayers, supportRegions, s.supportPlacement === 'buildplate');
  const interfaceFlagsOut = markInterfaces(hasOverhang, supportRegions, totalLayers, s, heights, varyingLayers);
  return { supportRegions, interfaceFlags: interfaceFlagsOut };
}

/** Overhang area of each layer (needs support below), including support enforcer paint. */
function overhangLayers(
  modelCs: (CrossSection | null)[],
  totalLayers: number,
  s: PrintSettings,
  heights: number[],
  mods?: SupportModifiers,
): { overhangs: (CrossSection | null)[]; hasOverhang: boolean[] } {
  const angle = Math.max(5, Math.min(85, s.supportOverhangAngle));
  const tanAngle = Math.tan((angle * Math.PI) / 180);
  const hasOverhang: boolean[] = new Array<boolean>(totalLayers).fill(false);
  // Overhang regions: parts of a layer that the layer below does not hold
  // within the allowed overhang angle (plus floating sections).
  const overhangs: (CrossSection | null)[] = new Array<CrossSection | null>(totalLayers).fill(null);
  for (let li = 0; li < totalLayers; li++) {
    const m = modelCs[li];
    if (m && li > 0) {
      const below = modelCs[li - 1];
      if (below) {
        // A thicker layer can step out farther within the overhang angle.
        const allowed = Math.max(0.01, heights[li] ?? 0.2) * tanAngle;
        const grown = below.offset(allowed, 'Round');
        const diff = m.subtract(grown);
        grown.delete();
        if (!diff.isEmpty() && diff.area() > 1e-3) overhangs[li] = diff;
        else diff.delete();
      } else {
        // The object starts in the air: the whole section needs support below.
        overhangs[li] = cloneSection(m);
      }
    }
    // Support enforcer paint: these areas get support even when the wall angle needs none.
    const en = mods?.enforce[li];
    if (en && en.area() > 1e-3) {
      if (overhangs[li]) {
        const sum: CrossSection = overhangs[li]!.add(en);
        overhangs[li]!.delete();
        overhangs[li] = sum;
      } else {
        overhangs[li] = cloneSection(en);
      }
    }
    if (overhangs[li] && (overhangs[li]!.isEmpty() || overhangs[li]!.area() <= 1e-3)) {
      overhangs[li]!.delete();
      overhangs[li] = null;
    }
    if (overhangs[li]) hasOverhang[li] = true;
  }
  return { overhangs, hasOverhang };
}

/** Support blocker paint: an area painted to block stays free of support from that layer down. */
function blockLayers(mods: SupportModifiers | undefined, totalLayers: number): (CrossSection | null)[] | null {
  if (!mods) return null;
  const blockCol: (CrossSection | null)[] = new Array<CrossSection | null>(totalLayers).fill(null);
  let run: CrossSection | null = null;
  for (let li = totalLayers - 1; li >= 0; li--) {
    const b = mods.block[li];
    if (b && b.area() > 1e-3) {
      if (run) {
        const sum: CrossSection = run.add(b);
        run.delete();
        run = sum;
      } else {
        run = cloneSection(b);
      }
    }
    if (run) blockCol[li] = cloneSection(run);
  }
  if (run) run.delete();
  return blockCol;
}

/**
 * Bottom-up: support on layer li must rest on the bed (li = 0), on the model
 * below it, or on support kept on layer li - 1. Anything else would float.
 * Takes ownership of the demand sections and writes the kept ones into supportRegions.
 */
function keepStanding(
  demand: (CrossSection | null)[],
  modelCs: (CrossSection | null)[],
  totalLayers: number,
  supportRegions: (CrossSection | null)[],
  buildplateOnly = false,
): void {
  let below: CrossSection | null = null;
  for (let li = 0; li < totalLayers; li++) {
    const d = demand[li];
    if (!d) {
      below = null;
      continue;
    }
    let keep: CrossSection | null = d;
    if (li > 0) {
      const m = buildplateOnly ? null : modelCs[li - 1];
      const a = m ? cloneSection(m) : null;
      const b = below ? cloneSection(below) : null;
      let base: CrossSection | null;
      if (a && b) {
        base = a.add(b);
        a.delete();
        b.delete();
      } else {
        base = a ?? b;
      }
      if (base) {
        const kept = d.intersect(base);
        base.delete();
        d.delete();
        if (kept.isEmpty() || kept.area() <= 1e-3) {
          kept.delete();
          keep = null;
        } else {
          keep = kept;
        }
      } else {
        d.delete();
        keep = null;
      }
    }
    supportRegions[li] = keep;
    below = keep;
  }
}

/** Solid interface: the top nInt support layers below each overhang. */
function markInterfaces(
  hasOverhang: boolean[],
  supportRegions: (CrossSection | null)[],
  totalLayers: number,
  s: PrintSettings,
  heights: number[],
  varyingLayers: boolean,
): boolean[] {
  const interfaceFlags: boolean[] = new Array<boolean>(totalLayers).fill(false);
  const nInt = Math.max(0, Math.round(s.supportInterfaceLayers));
  if (!s.adaptiveLayers && !varyingLayers) {
    let dist = 0;
    for (let li = totalLayers - 1; li >= 0; li--) {
      dist = li + 1 < totalLayers && hasOverhang[li + 1] ? 0 : dist + 1;
      interfaceFlags[li] = nInt > 0 && dist < nInt && supportRegions[li] !== null;
    }
    return interfaceFlags;
  }
  // Adaptive layers: the interface keeps its thickness in mm (nInt × layer height).
  const target = nInt * Math.max(0.02, s.layerHeight);
  let above = 0;
  for (let li = totalLayers - 1; li >= 0; li--) {
    if (li + 1 < totalLayers && hasOverhang[li + 1]) above = 0;
    else if (li + 1 < totalLayers) above += heights[li + 1];
    interfaceFlags[li] = nInt > 0 && above + heights[li] <= target + 1e-6 && supportRegions[li] !== null;
  }
  return interfaceFlags;
}

// ---- Tree supports: thin round branches that grow down from the overhang and merge. ----

/** One branch at one layer. r is the radius; (tx, ty) is the trunk point it grows toward. */
interface TreeNode {
  x: number;
  y: number;
  r: number;
  tx: number;
  ty: number;
}

/** Merge branches whose discs touch: the new branch sits between them and is thicker. */
function mergeBranches(list: TreeNode[], maxR: number): TreeNode[] {
  let out = list;
  for (let pass = 0; pass < 8; pass++) {
    let merged = false;
    const used: boolean[] = new Array<boolean>(out.length).fill(false);
    const next: TreeNode[] = [];
    for (let i = 0; i < out.length; i++) {
      if (used[i]) continue;
      let a = out[i];
      for (let j = i + 1; j < out.length; j++) {
        if (used[j]) continue;
        const b = out[j];
        if (Math.hypot(a.x - b.x, a.y - b.y) >= 0.85 * (a.r + b.r)) continue;
        const w1 = a.r * a.r;
        const w2 = b.r * b.r;
        const big = w2 > w1 ? b : a;
        a = {
          x: (a.x * w1 + b.x * w2) / (w1 + w2),
          y: (a.y * w1 + b.y * w2) / (w1 + w2),
          r: Math.min(maxR, Math.hypot(a.r, b.r)),
          tx: big.tx,
          ty: big.ty,
        };
        used[j] = true;
        merged = true;
      }
      next.push(a);
    }
    out = next;
    if (!merged) break;
  }
  return out;
}

/** Points on a grid inside a region, so each overhang gets a set of branch tips. */
function tipPoints(region: CrossSection, spacing: number): Pt[] {
  const polys = crossSectionPolygons(region);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const poly of polys) {
    for (const [x, y] of poly) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (!Number.isFinite(minX)) return [];
  const pts: Pt[] = [];
  const nx = Math.max(1, Math.floor((maxX - minX) / spacing) + 1);
  const ny = Math.max(1, Math.floor((maxY - minY) / spacing) + 1);
  const ox = (minX + maxX) / 2 - ((nx - 1) * spacing) / 2;
  const oy = (minY + maxY) / 2 - ((ny - 1) * spacing) / 2;
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const x = ox + ix * spacing;
      const y = oy + iy * spacing;
      if (pointInPolygons(polys, x, y)) pts.push([x, y]);
    }
  }
  if (pts.length > 0) return pts;
  // Narrow overhang: use the middle of each ring when that point is inside the region.
  for (const poly of polys) {
    let sx = 0;
    let sy = 0;
    for (const [x, y] of poly) {
      sx += x;
      sy += y;
    }
    const x = sx / poly.length;
    const y = sy / poly.length;
    if (pointInPolygons(polys, x, y)) pts.push([x, y]);
  }
  return pts;
}

/**
 * Tree supports: branch tips are placed under each overhang. Each branch grows down
 * toward a trunk point that is free all the way to the bed (or the model top), and
 * branches that touch merge into one thicker branch. The support area of a layer is
 * the union of the branch discs, kept clear of the model, paint blockers and the bed edge.
 */
function planTreeSupports(
  modelCs: (CrossSection | null)[],
  totalLayers: number,
  s: PrintSettings,
  heights: number[],
  varyingLayers: boolean,
  mods?: SupportModifiers,
): SupportPlan {
  const supportRegions: (CrossSection | null)[] = new Array<CrossSection | null>(totalLayers).fill(null);
  const { overhangs, hasOverhang } = overhangLayers(modelCs, totalLayers, s, heights, mods);
  const kernel = getKernel();
  const lw = Math.max(0.08, s.lineWidth);
  const tipR = Math.max(0.6, 2 * lw);
  const maxR = Math.max(2.4, 5 * lw);
  const spacing = Math.max(4, 9 * lw);
  const gap = Math.max(0, s.supportGap);
  const driftAngle = (35 * Math.PI) / 180;
  const blockCol = blockLayers(mods, totalLayers);

  // Areas a branch center must stay out of: the model grown by the wall gap and the tip radius.
  const pole = gap + tipR;
  const avoid: Pt[][][] = modelCs.map((m) => {
    if (!m) return [];
    const grown = m.offset(pole, 'Round');
    const polys = crossSectionPolygons(grown);
    grown.delete();
    return polys;
  });
  const modelKeep: (CrossSection | null)[] = modelCs.map((m) => (m ? m.offset(gap, 'Round') : null));
  const blockPolys: Pt[][][] = blockCol ? blockCol.map((b) => (b ? crossSectionPolygons(b) : [])) : [];

  /** True when a vertical column at (x, y) from the bed up to layer upTo is free. */
  const freeColumn = (x: number, y: number, upTo: number): boolean => {
    if (x < 1 || y < 1 || x > s.bedX - 1 || y > s.bedY - 1) return false;
    for (let k = 0; k <= upTo; k++) {
      if (pointInPolygons(avoid[k], x, y)) return false;
      if (blockPolys.length > 0 && pointInPolygons(blockPolys[k], x, y)) return false;
    }
    return true;
  };

  /** Nearest free column to (cx, cy), searched outward in rings. Null when none is near. */
  const findTarget = (cx: number, cy: number, upTo: number): Pt | null => {
    for (let radius = 0; radius <= 40; radius += 2) {
      const steps = radius === 0 ? 1 : Math.max(8, Math.round((2 * Math.PI * radius) / 3));
      for (let i = 0; i < steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        const x = cx + radius * Math.cos(a);
        const y = cy + radius * Math.sin(a);
        if (freeColumn(x, y, upTo)) return [x, y];
      }
    }
    return null;
  };

  /** True when a branch from (x0, y0) that drifts toward (tx, ty) stays clear of the model. */
  const pathClear = (x0: number, y0: number, tx: number, ty: number, upTo: number): boolean => {
    let x = x0;
    let y = y0;
    for (let k = upTo; k >= 0; k--) {
      const step = Math.tan(driftAngle) * heights[k];
      const dx = tx - x;
      const dy = ty - y;
      const d = Math.hypot(dx, dy);
      if (d <= step) {
        x = tx;
        y = ty;
      } else {
        x += (dx / d) * step;
        y += (dy / d) * step;
      }
      if (pointInPolygons(avoid[k], x, y)) return false;
    }
    return true;
  };

  let branches: TreeNode[] = [];
  for (let li = totalLayers - 1; li >= 0; li--) {
    // Existing branches drift toward their trunk point.
    const step = Math.tan(driftAngle) * heights[li];
    for (const b of branches) {
      const dx = b.tx - b.x;
      const dy = b.ty - b.y;
      const d = Math.hypot(dx, dy);
      if (d <= step || d < 1e-6) {
        b.x = b.tx;
        b.y = b.ty;
      } else {
        b.x += (dx / d) * step;
        b.y += (dy / d) * step;
      }
    }
    // New tips under the overhang of the layer above.
    const ov = li + 1 < totalLayers ? overhangs[li + 1] : null;
    if (ov) {
      overhangs[li + 1] = null;
      const tips = tipPoints(ov, spacing);
      ov.delete();
      if (tips.length > 0) {
        let cx = 0;
        let cy = 0;
        for (const [x, y] of tips) {
          cx += x;
          cy += y;
        }
        // One trunk point for the overhang, so branches grow toward each other and merge.
        const common = findTarget(cx / tips.length, cy / tips.length, li);
        for (const [x, y] of tips) {
          const target = common && pathClear(x, y, common[0], common[1], li) ? common : findTarget(x, y, li);
          if (target) branches.push({ x, y, r: tipR, tx: target[0], ty: target[1] });
        }
      }
    }
    branches = mergeBranches(branches, maxR);
    branches = branches.filter((b) => !pointInPolygons(avoid[li], b.x, b.y));
    if (branches.length === 0) continue;
    // Union of the branch discs, kept clear of the model and paint blockers.
    let region: CrossSection | null = null;
    for (const b of branches) {
      const disc = kernel.CrossSection.circle(b.r, 14).translate([b.x, b.y]);
      if (!region) region = disc;
      else {
        const sum: CrossSection = region.add(disc);
        disc.delete();
        region.delete();
        region = sum;
      }
    }
    if (region && modelKeep[li]) {
      const kept = region.subtract(modelKeep[li] as CrossSection);
      region.delete();
      region = kept;
    }
    if (region && blockCol?.[li]) {
      const kept = region.subtract(blockCol[li] as CrossSection);
      region.delete();
      region = kept;
    }
    if (region && (region.isEmpty() || region.area() <= 1e-3)) {
      region.delete();
      region = null;
    }
    supportRegions[li] = region;
  }
  for (const ov of overhangs) if (ov) ov.delete();
  for (const m of modelKeep) if (m) m.delete();
  if (blockCol) for (const b of blockCol) if (b) b.delete();

  // Tree regions are already top-down shapes; keep only the parts that stand on the bed or model.
  const kept: (CrossSection | null)[] = new Array<CrossSection | null>(totalLayers).fill(null);
  keepStanding(supportRegions, modelCs, totalLayers, kept, s.supportPlacement === 'buildplate');
  const interfaceFlags = markInterfaces(hasOverhang, kept, totalLayers, s, heights, varyingLayers);
  return { supportRegions: kept, interfaceFlags };
}
