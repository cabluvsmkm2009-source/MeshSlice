import { FEATURES, FEATURE_COLORS, type Feature } from './types';

export interface ParsedLayer {
  index: number;
  z: number;
  /** First extruding segment index of this layer (cumulative). */
  segStart: number;
  /** First travel segment index of this layer (cumulative). */
  travelStart: number;
  /** First seam index of this layer (cumulative). */
  seamStart?: number;
}

export interface ParsedGcode {
  /** Segment endpoints xyz xyz ..., ordered by layer. */
  segments: Float32Array;
  /** RGB per vertex, same layout as segments. */
  colors: Float32Array;
  /** Feature index of each extrusion segment (index in FEATURES), so the preview can show or hide one type. */
  segFeatures?: Uint8Array;
  travels: Float32Array;
  /** Points xyz where an outer wall starts, ordered by layer. */
  seams?: Float32Array;
  layers: ParsedLayer[];
  segCount: number;
  travelCount: number;
}

export function normalizeFeature(raw: string): Feature | null {
  const n = raw.trim().toLowerCase();
  if (!n) return null;
  if (n.includes('travel')) return 'Travel';
  if (n.includes('prime tower')) return 'Prime tower';
  if (n.includes('brim')) return 'Brim';
  if (n.includes('skirt')) return 'Skirt';
  if (n.includes('raft')) return 'Raft';
  if (n.includes('gap fill') || n.includes('gap-fill') || n.includes('gapfill')) return 'Gap-Fill';
  if (n.includes('support')) return 'Support';
  if (n.includes('wall-outer') || n.includes('external perimeter') || n.includes('outer wall')) return 'Wall-Outer';
  if (
    n.includes('wall-inner') ||
    n.includes('perimeter') ||
    n.includes('inner wall') ||
    n.includes('overhang wall')
  ) {
    return 'Wall-Inner';
  }
  if (n.includes('ironing')) return 'Ironing';
  if (n.includes('solid') || n.includes('bridge') || n.includes('thin wall')) return 'Solid';
  if (n.includes('infill')) return 'Infill';
  return null;
}

function colorTable(): Record<Feature, [number, number, number]> {
  const table = {} as Record<Feature, [number, number, number]>;
  for (const f of FEATURES) {
    const hex = FEATURE_COLORS[f];
    table[f] = [
      parseInt(hex.slice(1, 3), 16) / 255,
      parseInt(hex.slice(3, 5), 16) / 255,
      parseInt(hex.slice(5, 7), 16) / 255,
    ];
  }
  return table;
}

/**
 * Points along a G2 (clockwise) or G3 (counter-clockwise) arc. The start point is
 * left out and the end point is the last entry. I/J are offsets from the start
 * to the arc centre; R is the radius (negative R selects the large arc).
 */
function arcPoints(
  sx: number,
  sy: number,
  sz: number,
  ex: number,
  ey: number,
  ez: number,
  clockwise: boolean,
  iOff: number,
  jOff: number,
  radius: number | null,
  hasCenter: boolean,
): [number, number, number][] {
  let cx: number;
  let cy: number;
  if (hasCenter) {
    cx = sx + iOff;
    cy = sy + jOff;
  } else if (radius !== null && radius !== 0) {
    const dx = ex - sx;
    const dy = ey - sy;
    const d = Math.hypot(dx, dy);
    if (d < 1e-9) return [[ex, ey, ez]];
    let r = Math.abs(radius);
    if (r < d / 2) r = d / 2;
    const h = Math.sqrt(Math.max(0, r * r - (d / 2) * (d / 2)));
    const mx = (sx + ex) / 2;
    const my = (sy + ey) / 2;
    const px = -dy / d;
    const py = dx / d;
    const c1: [number, number] = [mx + px * h, my + py * h];
    const c2: [number, number] = [mx - px * h, my - py * h];
    const cross = (c: [number, number]) => (sx - c[0]) * (ey - c[1]) - (sy - c[1]) * (ex - c[0]);
    // A minor arc turns left for G3 and right for G2; a major arc turns the other way.
    const wantSign = clockwise !== (radius < 0) ? -1 : 1;
    const c = Math.sign(cross(c1)) === wantSign ? c1 : c2;
    cx = c[0];
    cy = c[1];
  } else {
    return [[ex, ey, ez]];
  }
  const r = Math.hypot(sx - cx, sy - cy);
  if (r < 1e-9) return [[ex, ey, ez]];
  const a0 = Math.atan2(sy - cy, sx - cx);
  const a1 = Math.atan2(ey - cy, ex - cx);
  let sweep = a1 - a0;
  if (clockwise) {
    if (sweep >= 0) sweep -= Math.PI * 2;
  } else if (sweep <= 0) {
    sweep += Math.PI * 2;
  }
  if (Math.hypot(ex - sx, ey - sy) < 1e-6) sweep = clockwise ? -Math.PI * 2 : Math.PI * 2;
  const steps = Math.min(720, Math.max(1, Math.ceil((Math.abs(sweep) * r) / 0.2)));
  const out: [number, number, number][] = [];
  for (let k = 1; k <= steps; k++) {
    if (k === steps) {
      out.push([ex, ey, ez]);
    } else {
      const a = a0 + (sweep * k) / steps;
      out.push([cx + r * Math.cos(a), cy + r * Math.sin(a), sz + ((ez - sz) * k) / steps]);
    }
  }
  return out;
}

/**
 * Parse G-code into line segments for preview.
 * Works for the built-in slicer and for PrusaSlicer/OrcaSlicer output.
 */
export function parseGcode(gcode: string): ParsedGcode {
  const colors = colorTable();
  const segs: number[] = [];
  const cols: number[] = [];
  const travels: number[] = [];
  const seams: number[] = [];
  // True after a move without plastic, until the next line: an outer wall that starts then has its seam there.
  let jumped = true;
  const segFeatureList: number[] = [];
  const featureIdx = new Map(FEATURES.map((f, i) => [f, i]));

  const layers: ParsedLayer[] = [];
  let curLayer: ParsedLayer | null = null;
  // G-code with no layer markers at all (some hosts send a bare move list): put all moves in layer 0.
  // MeshSlice output always uses layer markers, even when the model makes no lines.
  // Bambu printer profiles write CHANGE_LAYER, Z_HEIGHT and FEATURE in place of LAYER_CHANGE, Z and TYPE.
  const hasLayerMarkers = /;LAYER:|;LAYER_CHANGE|; ?CHANGE_LAYER/i.test(gcode) || gcode.startsWith(';generated by MeshSlice');
  let feature: Feature = 'Solid';
  // Paint color set by a ";COLOR:#rrggbb" comment; null uses the feature color.
  let paintColor: [number, number, number] | null = null;
  let x = 0;
  let y = 0;
  let z = 0;
  let absXYZ = true;
  let relE = true;
  let lastE = 0;
  let segCount = 0;
  let travelCount = 0;

  const startLayer = (index: number) => {
    curLayer = { index, z, segStart: segCount, travelStart: travelCount, seamStart: seams.length / 3 };
    layers.push(curLayer);
  };

  const pushSeg = (
    target: number[],
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
  ) => {
    target.push(ax, ay, az, bx, by, bz);
  };

  const lines = gcode.split('\n');
  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li];
    const semi = raw.indexOf(';');
    const code = semi >= 0 ? raw.slice(0, semi).trim() : raw.trim();
    const comment = semi >= 0 ? raw.slice(semi + 1).trim() : '';

    if (comment) {
      if (comment.startsWith('TYPE:') || comment.startsWith('FEATURE:')) {
        const f = normalizeFeature(comment.slice(comment.indexOf(':') + 1));
        if (f) feature = f;
      } else if (comment.startsWith('COLOR:')) {
        const v = comment.slice(6).trim();
        if (/^#[0-9a-fA-F]{6}$/.test(v)) {
          paintColor = [
            parseInt(v.slice(1, 3), 16) / 255,
            parseInt(v.slice(3, 5), 16) / 255,
            parseInt(v.slice(5, 7), 16) / 255,
          ];
        } else {
          paintColor = null;
        }
      } else if (comment.startsWith('LAYER:')) {
        const idx = parseInt(comment.slice(6), 10);
        if (!Number.isNaN(idx)) startLayer(idx);
      } else if (comment.startsWith('Z:') || comment.startsWith('Z_HEIGHT:')) {
        const zz = parseFloat(comment.slice(comment.indexOf(':') + 1));
        if (!Number.isNaN(zz)) {
          z = zz;
          const layerNow = curLayer as ParsedLayer | null;
          if (layerNow) layerNow.z = zz;
        }
      } else if (comment.toUpperCase() === 'LAYER_CHANGE' || comment.toUpperCase() === 'CHANGE_LAYER') {
        // External slicers only emit LAYER_CHANGE. Our output adds ";LAYER:n" next.
        let hasExplicit = false;
        for (let j = li + 1; j < Math.min(lines.length, li + 5); j++) {
          if (lines[j].includes(';LAYER:')) {
            hasExplicit = true;
            break;
          }
        }
        if (!hasExplicit) startLayer(layers.length);
      }
    }
    if (!code) continue;
    const parts = code.split(/\s+/);
    const cmd = parts[0].toUpperCase();
    if (cmd === 'M83') {
      relE = true;
      continue;
    }
    if (cmd === 'M82') {
      relE = false;
      continue;
    }
    if (cmd === 'G90') {
      absXYZ = true;
      continue;
    }
    if (cmd === 'G91') {
      absXYZ = false;
      continue;
    }
    if (cmd === 'G92') {
      for (let i = 1; i < parts.length; i++) {
        const p = parts[i].toUpperCase();
        if (p.startsWith('E')) {
          const v = parseFloat(p.slice(1));
          if (!Number.isNaN(v)) lastE = v;
        }
      }
      continue;
    }
    if (cmd !== 'G0' && cmd !== 'G1' && cmd !== 'G2' && cmd !== 'G3') continue;

    let nx = x;
    let ny = y;
    let nz = z;
    let eVal: number | null = null;
    let iOff = 0;
    let jOff = 0;
    let rVal: number | null = null;
    let hasCenter = false;
    const relMove = !absXYZ;
    for (let i = 1; i < parts.length; i++) {
      const p = parts[i];
      const key = p[0].toUpperCase();
      const v = parseFloat(p.slice(1));
      if (Number.isNaN(v)) continue;
      if (key === 'X') nx = relMove ? x + v : v;
      else if (key === 'Y') ny = relMove ? y + v : v;
      else if (key === 'Z') nz = relMove ? z + v : v;
      else if (key === 'E') eVal = v;
      else if (key === 'I') {
        iOff = v;
        hasCenter = true;
      } else if (key === 'J') {
        jOff = v;
        hasCenter = true;
      } else if (key === 'R') rVal = v;
    }

    let de = 0;
    if (eVal !== null) {
      if (relE) {
        de = eVal;
      } else {
        // Absolute E. Guard against files that reset E without G92.
        de = eVal - lastE;
        if (de < -50) de = eVal;
        lastE = eVal;
      }
    }

    const moved = Math.hypot(nx - x, ny - y) > 1e-4 || Math.abs(nz - z) > 1e-4;
    if (moved) {
      const extruding = de > 1e-7;
      if (extruding || cmd === 'G0' || Math.hypot(nx - x, ny - y) > 1e-4) {
        // External slicers write travel moves as G1 without E. A G1 that only
        // moves Z (Z-hop, retraction lift) is not a travel line.
        // Moves before the first layer marker are start G-code (for example
        // the prime line). They move the head but are not part of the preview.
        if (!curLayer && !hasLayerMarkers) startLayer(0);
        if (curLayer) {
          const arc = cmd === 'G2' || cmd === 'G3';
          const pts = arc
            ? arcPoints(x, y, z, nx, ny, nz, cmd === 'G2', iOff, jOff, rVal, hasCenter)
            : ([[nx, ny, nz]] as [number, number, number][]);
          const c = paintColor ?? colors[feature];
          let px = x;
          let py = y;
          let pz = z;
          for (const [qx, qy, qz] of pts) {
            if (extruding) {
              if (jumped && feature === 'Wall-Outer') seams.push(px, py, pz);
              jumped = false;
              pushSeg(segs, px, py, pz, qx, qy, qz);
              for (let k = 0; k < 2; k++) cols.push(c[0], c[1], c[2]);
              segFeatureList.push(featureIdx.get(feature) ?? 0);
              segCount++;
            } else {
              jumped = true;
              pushSeg(travels, px, py, pz, qx, qy, qz);
              travelCount++;
            }
            px = qx;
            py = qy;
            pz = qz;
          }
        }
      }
    }
    x = nx;
    y = ny;
    z = nz;
  }

  // Drop trailing layers that contain no extrusion.
  const used = layers.filter((l, i) => {
    const next = layers[i + 1];
    const end = next ? next.segStart : segCount;
    return end > l.segStart;
  });

  return {
    segments: new Float32Array(segs),
    colors: new Float32Array(cols),
    segFeatures: new Uint8Array(segFeatureList),
    travels: new Float32Array(travels),
    seams: new Float32Array(seams),
    layers: used,
    segCount,
    travelCount,
  };
}

/** Move a preview by dx, dy. Used when the printer counts from another bed corner than the MeshSlice plate. */
export function shiftPreview(p: ParsedGcode, dx: number, dy: number): void {
  if (!dx && !dy) return;
  for (const list of [p.segments, p.travels, p.seams]) {
    if (!list) continue;
    for (let i = 0; i + 2 < list.length; i += 3) {
      list[i] += dx;
      list[i + 1] += dy;
    }
  }
}
