import type { CrossSection } from 'manifold-3d';
import { cloneSection } from './crossSection';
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

  const angle = Math.max(5, Math.min(85, s.supportOverhangAngle));
  const tanAngle = Math.tan((angle * Math.PI) / 180);
  const gap = Math.max(0, s.supportGap);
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

  // Support blocker paint: an area painted to block stays free of support from that layer down.
  let blockCol: (CrossSection | null)[] | null = null;
  if (mods) {
    blockCol = new Array<CrossSection | null>(totalLayers).fill(null);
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
  }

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
      const block = m.offset(gap, 'Round');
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

  // Bottom-up: support on layer li must rest on the bed (li = 0), on the model
  // below it, or on support kept on layer li - 1. Anything else would float.
  let below: CrossSection | null = null;
  for (let li = 0; li < totalLayers; li++) {
    const d = demand[li];
    if (!d) {
      below = null;
      continue;
    }
    let keep: CrossSection | null = d;
    if (li > 0) {
      const m = modelCs[li - 1];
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

  // Solid interface: the top nInt support layers below each overhang.
  const nInt = Math.max(0, Math.round(s.supportInterfaceLayers));
  if (!s.adaptiveLayers && !varyingLayers) {
    let dist = 0;
    for (let li = totalLayers - 1; li >= 0; li--) {
      dist = li + 1 < totalLayers && hasOverhang[li + 1] ? 0 : dist + 1;
      interfaceFlags[li] = nInt > 0 && dist < nInt && supportRegions[li] !== null;
    }
    return { supportRegions, interfaceFlags };
  }
  // Adaptive layers: the interface keeps its thickness in mm (nInt × layer height).
  const target = nInt * Math.max(0.02, s.layerHeight);
  let above = 0;
  for (let li = totalLayers - 1; li >= 0; li--) {
    if (li + 1 < totalLayers && hasOverhang[li + 1]) above = 0;
    else if (li + 1 < totalLayers) above += heights[li + 1];
    interfaceFlags[li] = nInt > 0 && above + heights[li] <= target + 1e-6 && supportRegions[li] !== null;
  }
  return { supportRegions, interfaceFlags };
}
