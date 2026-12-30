// Resin (masked stereolithography) slicing: monochrome PNG layer masks in a ZIP job package.
// The package is generic: manifest.json plus layers/NNNN.png (1-bit PNG, white = exposed).
import { zipSync, zlibSync, strToU8 } from 'fflate';
import type { CrossSection, Manifold } from 'manifold-3d';
import { cloneSection, crossSectionPolygons } from './crossSection';
import { planSupports } from './supports';
import { formatDuration } from './printInfo';
import type { SliceObject } from './slicer';
import type { PrintSettings } from './types';

export interface ResinLayerInfo {
  index: number;
  /** Layer centre height above the bed (mm). */
  z: number;
  exposureSec: number;
  base: boolean;
  /** Path inside the ZIP. */
  file: string;
}

export interface ResinManifest {
  format: 'meshslice-resin-job';
  version: 1;
  printer: string;
  bed: { x: number; y: number; z: number };
  /** Effective pixel size after the resolution cap (mm). */
  pixelSize: number;
  resolution: { width: number; height: number };
  layerHeight: number;
  baseLayers: number;
  exposureSec: number;
  baseExposureSec: number;
  liftDistanceMm: number;
  liftSpeedMmMin: number;
  retractSpeedMmMin: number;
  supports: boolean;
  layers: ResinLayerInfo[];
}

export interface ResinStats {
  layers: number;
  exposureSec: number;
  /** Rough total time: exposures, lift, retract and 1.5 s per layer. */
  timeSec: number;
  /** Model volume in cm3 (mL) from the sliced cross-sections. */
  volumeMl: number;
}

export interface ResinResult {
  zip: Uint8Array;
  manifest: ResinManifest;
  stats: ResinStats;
}

/** Largest mask side in pixels; larger beds get a coarser effective pixel size. */
export const RESIN_MAX_PIXELS = 4096;

type Pt = [number, number];

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

/** Encode 1-bit row-packed mask bits as a grayscale 1-bit PNG (bit 1 = white = exposed). */
export function encodeMaskPng(width: number, height: number, bits: Uint8Array, stride: number): Uint8Array {
  const raw = new Uint8Array(height * (stride + 1));
  for (let r = 0; r < height; r++) {
    raw[r * (stride + 1)] = 0; // filter: none
    raw.set(bits.subarray(r * stride, (r + 1) * stride), r * (stride + 1) + 1);
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width, false);
  dv.setUint32(4, height, false);
  ihdr[8] = 1; // bit depth
  ihdr[9] = 0; // color type: grayscale
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlibSync(raw, { level: 6 });
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks = [pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', new Uint8Array(0))];
  const total = sig.length + chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  out.set(sig, 0);
  let at = sig.length;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

export interface MaskGrid {
  width: number;
  height: number;
  pixelSize: number;
  /** World X of the left edge of the image. */
  x0: number;
  /** World Y of the top edge of the image. */
  yTop: number;
  stride: number;
}

/** Mask pixel grid for a bed and pixel size, capped at RESIN_MAX_PIXELS per side. */
export function maskGrid(bedX: number, bedY: number, pixelSize: number): MaskGrid {
  let px = Math.max(0.005, pixelSize);
  const cap = Math.max(16, RESIN_MAX_PIXELS);
  px = Math.max(px, bedX / cap, bedY / cap);
  const width = Math.max(1, Math.ceil(bedX / px));
  const height = Math.max(1, Math.ceil(bedY / px));
  return {
    width,
    height,
    pixelSize: px,
    x0: (bedX - width * px) / 2,
    yTop: (bedY + height * px) / 2,
    stride: Math.ceil(width / 8),
  };
}

/** Set every pixel whose centre is inside the polygons (even-odd rule; handles holes). */
export function rasterizeToMask(polys: Pt[][], grid: MaskGrid, bits: Uint8Array): void {
  const { width, height, pixelSize: px, x0, yTop, stride } = grid;
  const edges: { x1: number; y1: number; x2: number; y2: number; minY: number; maxY: number }[] = [];
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      if (Math.abs(a[1] - b[1]) < 1e-12) continue;
      edges.push({ x1: a[0], y1: a[1], x2: b[0], y2: b[1], minY: Math.min(a[1], b[1]), maxY: Math.max(a[1], b[1]) });
    }
  }
  if (edges.length === 0) return;
  const rowEdges: number[][] = Array.from({ length: height }, () => []);
  for (let ei = 0; ei < edges.length; ei++) {
    const e = edges[ei];
    const rMin = Math.max(0, Math.ceil((yTop - e.maxY) / px - 0.5));
    const rMax = Math.min(height - 1, Math.floor((yTop - e.minY) / px - 0.5));
    for (let r = rMin; r <= rMax; r++) rowEdges[r].push(ei);
  }
  const xs: number[] = [];
  for (let r = 0; r < height; r++) {
    const list = rowEdges[r];
    if (list.length < 2) continue;
    const yc = yTop - (r + 0.5) * px;
    xs.length = 0;
    for (const ei of list) {
      const e = edges[ei];
      if (yc < e.minY || yc >= e.maxY) continue;
      xs.push(e.x1 + ((yc - e.y1) * (e.x2 - e.x1)) / (e.y2 - e.y1));
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    const rowOffset = r * stride;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const c0 = Math.max(0, Math.ceil((xs[k] - x0) / px - 0.5));
      const c1 = Math.min(width - 1, Math.floor((xs[k + 1] - x0) / px - 0.5));
      for (let c = c0; c <= c1; c++) bits[rowOffset + (c >> 3)] |= 1 << (7 - (c & 7));
    }
  }
}

function safeFileName(name: string): string {
  const base = name
    .trim()
    .replace(/[^\w.-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return base || 'plate';
}

/**
 * Slice FDM models into a resin mask job: one 1-bit PNG per layer, a manifest with exposure
 * times and a README, all in one ZIP. Negative volumes cut the model; modifier parts are
 * ignored. Supports use the normal overhang support planner when support is on.
 */
export function sliceResin(objects: SliceObject[], settings: PrintSettings, blockers: Manifold[] = []): ResinResult {
  const s = settings;
  const bases = objects.filter((o) => !o.negative && !o.modifier && o.manifold && !o.manifold.isEmpty());
  if (bases.length === 0) throw new Error('Nothing to slice: the plate is empty.');
  const negatives = objects.filter((o) => o.negative && o.manifold && !o.manifold.isEmpty());
  const work = bases
    .map((base) => {
      let shape = base.manifold;
      let owned = false;
      for (const neg of negatives) {
        if (neg.hostId && neg.hostId !== base.id) continue;
        if (shape.isEmpty()) break;
        const cut = shape.subtract(neg.manifold);
        if (owned) shape.delete();
        shape = cut;
        owned = true;
      }
      return { id: base.id, shape, owned };
    })
    .filter((w) => !w.shape.isEmpty());
  if (work.length === 0) throw new Error('Nothing to slice: the negative parts removed all models.');
  try {
    const maxZ = Math.max(...work.map((w) => w.shape.boundingBox().max[2]));
    const h = Math.max(0.01, Math.min(0.5, s.resinLayerHeight));
    const count = Math.max(1, Math.ceil((maxZ - 1e-6) / h));
    const heights = new Array<number>(count).fill(h);
    const modelCs: (CrossSection | null)[] = new Array<CrossSection | null>(count).fill(null);
    let volumeMl = 0;
    for (let li = 0; li < count; li++) {
      const z = Math.min((li + 0.5) * h, maxZ - 0.01);
      let merged: CrossSection | null = null;
      let mergedOwned = false;
      for (const w of work) {
        const cs = w.shape.slice(z);
        if (cs.isEmpty()) {
          cs.delete();
          continue;
        }
        if (!merged) merged = cs;
        else {
          const sum: CrossSection = merged.add(cs);
          if (mergedOwned) merged.delete();
          cs.delete();
          merged = sum;
          mergedOwned = true;
        }
      }
      modelCs[li] = merged;
    }
    const supportPlan = s.support
      ? planSupports(modelCs, count, { ...s, supportInterfaceLayers: 0 }, heights, false)
      : { supportRegions: new Array<CrossSection | null>(count).fill(null), interfaceFlags: new Array<boolean>(count).fill(false) };
    const grid = maskGrid(s.bedX, s.bedY, Math.max(0.005, s.resinPixelSize));
    const files: Record<string, Uint8Array> = {};
    const layerInfos: ResinLayerInfo[] = [];
    const baseLayers = Math.max(0, Math.round(s.resinBaseLayers));
    let exposureSec = 0;
    const liftSpeed = Math.max(1, s.resinLiftSpeed) / 60; // mm/s
    const retractSpeed = Math.max(1, s.resinRetractSpeed) / 60;
    const liftDist = Math.max(0, s.resinLiftDistance);
    const moveSec = liftDist > 0 ? liftDist / liftSpeed + liftDist / retractSpeed : 0;
    for (let li = 0; li < count; li++) {
      const z = Math.min((li + 0.5) * h, maxZ - 0.01);
      const cs = modelCs[li];
      if (cs) volumeMl += (cs.area() * h) / 1000;
      const bits = new Uint8Array(grid.stride * grid.height);
      if (cs) {
        rasterizeToMask(crossSectionPolygons(cs), grid, bits);
        cs.delete();
        modelCs[li] = null;
      }
      const support = supportPlan.supportRegions[li];
      if (support) {
        let draw: CrossSection | null = support;
        let ownDraw = false;
        if (blockers.length > 0) {
          let kept: CrossSection = cloneSection(support);
          for (const b of blockers) {
            const bc = b.slice(z);
            if (bc.isEmpty()) {
              bc.delete();
              continue;
            }
            const cut: CrossSection = kept.subtract(bc);
            kept.delete();
            bc.delete();
            kept = cut;
            if (kept.isEmpty()) break;
          }
          supportPlan.supportRegions[li] = null;
          support.delete();
          draw = kept.isEmpty() ? null : kept;
          if (!draw) kept.delete();
          ownDraw = true;
        }
        if (draw) rasterizeToMask(crossSectionPolygons(draw), grid, bits);
        if (draw && supportPlan.supportRegions[li]) {
          supportPlan.supportRegions[li] = null;
          support.delete();
        } else if (draw && ownDraw) draw.delete();
      }
      const file = `layers/${String(li).padStart(4, '0')}.png`;
      files[file] = encodeMaskPng(grid.width, grid.height, bits, grid.stride);
      const base = li < baseLayers;
      const exposure = base ? s.resinBaseExposure : s.resinExposure;
      exposureSec += exposure;
      layerInfos.push({ index: li, z, exposureSec: exposure, base, file });
    }
    const manifest: ResinManifest = {
      format: 'meshslice-resin-job',
      version: 1,
      printer: s.printerName.trim() || 'Resin printer',
      bed: { x: s.bedX, y: s.bedY, z: s.bedZ },
      pixelSize: grid.pixelSize,
      resolution: { width: grid.width, height: grid.height },
      layerHeight: h,
      baseLayers,
      exposureSec: s.resinExposure,
      baseExposureSec: s.resinBaseExposure,
      liftDistanceMm: liftDist,
      liftSpeedMmMin: s.resinLiftSpeed,
      retractSpeedMmMin: s.resinRetractSpeed,
      supports: !!s.support,
      layers: layerInfos,
    };
    files['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2));
    files['README.txt'] = strToU8(
      [
        'MeshSlice resin mask job',
        '',
        `Printer: ${manifest.printer}`,
        `Bed: ${s.bedX} x ${s.bedY} x ${s.bedZ} mm`,
        `Resolution: ${grid.width} x ${grid.height} px at ${grid.pixelSize.toFixed(4)} mm per pixel`,
        `Layer height: ${h} mm, ${count} layers`,
        `Exposure: ${s.resinExposure} s, base layers: ${baseLayers} at ${s.resinBaseExposure} s`,
        '',
        'layers/NNNN.png are 1-bit grayscale PNG masks: white = exposed resin, black = masked.',
        'manifest.json has the per-layer Z, exposure time and file name.',
        'This is a generic mask package. Encrypted printer job formats (CTB, PWMA, VS3 and others) are not written.',
        'Use a tool that accepts PNG layer masks, or import the masks into your printer workflow.',
        '',
      ].join('\n'),
    );
    const zip = zipSync(files, { level: 6 });
    const stats: ResinStats = {
      layers: count,
      exposureSec,
      timeSec: exposureSec + count * (moveSec + 1.5),
      volumeMl,
    };
    return { zip, manifest, stats };
  } finally {
    for (const w of work) if (w.owned) w.shape.delete();
  }
}

/** Default output name for a resin job ZIP. */
export function resinJobFileName(name: string): string {
  return `${safeFileName(name)}.resin.zip`;
}

/** Text summary of a resin job for the panel and notice. */
export function resinSummary(stats: ResinStats): string {
  return `${stats.layers} layers, ${formatDuration(stats.timeSec)}, ${stats.volumeMl.toFixed(1)} mL model volume`;
}
