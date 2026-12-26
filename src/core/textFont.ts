// Extruded text from an outline font (TTF, OTF or WOFF), read with opentype.js.
// The glyph outlines become one solid, centered on X/Y, that starts at Z = 0.
import { parse as parseOpentype, type Font, type FontPathCommand } from 'opentype.js';
import type { Manifold } from 'manifold-3d';
import { getKernel } from './kernel';

export interface FontTextOptions {
  /** Cap height in mm (the height of a capital letter). */
  height: number;
  /** Extrusion depth in mm. */
  depth: number;
  /** Font file bytes (.ttf, .otf or .woff). */
  data: Uint8Array;
  /** Font name for error messages. */
  name?: string;
}

type Pt = [number, number];

/** A clear error for a font file that cannot be read, with the reason when there is one. */
function fontReadError(label: string, data: Uint8Array, detail?: string): Error {
  const tag = data.length >= 4 ? String.fromCharCode(data[0], data[1], data[2], data[3]) : '';
  if (tag === 'ttcf') {
    return new Error(
      `The font "${label}" is a font collection (.ttc), which MeshSlice Studio cannot read. Use a single TTF, OTF or WOFF font file.`,
    );
  }
  if (tag === 'wOF2') {
    return new Error(`The font "${label}" is a WOFF2 file, which MeshSlice Studio cannot read. Use a TTF, OTF or WOFF font file.`);
  }
  const known = tag === '\u0000\u0001\u0000\u0000' || tag === 'OTTO' || tag === 'true' || tag === 'typ1' || tag === 'wOFF';
  if (!known) {
    return new Error(`The font "${label}" is not a font file MeshSlice Studio can read. Use a TTF, OTF or WOFF font file.`);
  }
  const why = detail ? ` (${detail})` : '';
  return new Error(
    `The font "${label}" could not be read${why}. The file may be damaged or use font features MeshSlice Studio cannot handle.`,
  );
}

function parseFont(data: Uint8Array, label: string): Font {
  const buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  let font: Font;
  try {
    font = parseOpentype(buf);
  } catch (err) {
    throw fontReadError(label, data, err instanceof Error ? err.message : undefined);
  }
  if (!font || !font.getPath || !font.getAdvanceWidth || !(font.unitsPerEm > 0)) {
    throw fontReadError(label, data);
  }
  return font;
}

/** Cap height as a fraction of the font size, from the first capital the font has. */
function capRatio(font: Font): number {
  for (const probe of ['H', 'X', 'I', 'E', 'T', '0']) {
    if (font.charToGlyphIndex(probe) === 0) continue;
    try {
      const bb = font.getPath(probe, 0, 0, 100).getBoundingBox();
      // Path Y grows downward: a glyph above the baseline has y1 < 0 and y2 = 0.
      const h = bb.y2 - bb.y1;
      if (h > 1) return h / 100;
    } catch {
      // Try the next probe.
    }
  }
  const asc = Math.abs(font.ascender || font.unitsPerEm || 1000);
  const desc = Math.abs(font.descender || 0);
  return asc + desc > 0 ? (asc / (asc + desc)) * 0.72 : 0.7;
}

/** Turn path commands into closed contours of points. Curves are split into short straight pieces. */
export function flattenFontPath(commands: FontPathCommand[], step: number): Pt[][] {
  const contours: Pt[][] = [];
  let cur: Pt[] = [];
  let sx = 0;
  let sy = 0;
  let x = 0;
  let y = 0;

  const push = (px: number, py: number) => {
    const last = cur[cur.length - 1];
    if (!last || Math.hypot(px - last[0], py - last[1]) > 1e-6) cur.push([px, py]);
  };
  const close = () => {
    if (cur.length >= 2) {
      const first = cur[0];
      const last = cur[cur.length - 1];
      if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-6) cur.pop();
    }
    if (cur.length >= 3) contours.push(cur);
    cur = [];
  };

  for (const c of commands) {
    if (c.type === 'M') {
      close();
      x = sx = c.x ?? 0;
      y = sy = c.y ?? 0;
      cur = [[x, y]];
    } else if (c.type === 'L') {
      x = c.x ?? x;
      y = c.y ?? y;
      push(x, y);
    } else if (c.type === 'Q') {
      const x1 = c.x1 ?? x;
      const y1 = c.y1 ?? y;
      const ex = c.x ?? x;
      const ey = c.y ?? y;
      const len = Math.hypot(x1 - x, y1 - y) + Math.hypot(ex - x1, ey - y1);
      const n = Math.max(2, Math.min(48, Math.ceil(len / step)));
      for (let i = 1; i <= n; i++) {
        const t = i / n;
        const mt = 1 - t;
        push(mt * mt * x + 2 * mt * t * x1 + t * t * ex, mt * mt * y + 2 * mt * t * y1 + t * t * ey);
      }
      x = ex;
      y = ey;
    } else if (c.type === 'C') {
      const x1 = c.x1 ?? x;
      const y1 = c.y1 ?? y;
      const x2 = c.x2 ?? x;
      const y2 = c.y2 ?? y;
      const ex = c.x ?? x;
      const ey = c.y ?? y;
      const len = Math.hypot(x1 - x, y1 - y) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(ex - x2, ey - y2);
      const n = Math.max(3, Math.min(64, Math.ceil(len / step)));
      for (let i = 1; i <= n; i++) {
        const t = i / n;
        const mt = 1 - t;
        const a = mt * mt * mt;
        const b = 3 * mt * mt * t;
        const cc = 3 * mt * t * t;
        const d = t * t * t;
        push(a * x + b * x1 + cc * x2 + d * ex, a * y + b * y1 + cc * y2 + d * ey);
      }
      x = ex;
      y = ey;
    } else if (c.type === 'Z') {
      x = sx;
      y = sy;
      close();
    }
  }
  close();
  return contours;
}

/**
 * Build one solid from text in an outline font. Upper and lower case keep their own shapes.
 * The result is centered on X/Y and starts at Z = 0. Height is the cap height in mm.
 */
export function fontTextToManifold(text: string, opts: FontTextOptions): Manifold {
  const { height, depth, data } = opts;
  const label = opts.name?.trim() || 'Added font';
  if (!Number.isFinite(height) || height <= 0) throw new Error('Text height must be greater than zero.');
  if (!Number.isFinite(depth) || depth <= 0) throw new Error('Text depth must be greater than zero.');
  const lines = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .split('\n');
  const joined = lines.join('').trim();
  if (!joined) throw new Error('Enter some text first.');
  if (joined.length > 300) throw new Error('The text is too long. Use 300 characters or fewer.');
  if (!data || data.length === 0) throw new Error(`The font "${label}" could not be read. Add it again.`);

  const font = parseFont(data, label);

  const unknown = new Set<string>();
  for (const line of lines) {
    for (const ch of line) {
      if (ch === ' ') continue;
      if (font.charToGlyphIndex(ch) === 0) unknown.add(ch);
    }
  }
  if (unknown.size > 0) {
    const list = [...unknown].map((ch) => `"${ch}"`).join(', ');
    throw new Error(`The font "${label}" cannot show ${list}. Use another font or text.`);
  }

  const fontSize = height / capRatio(font);
  // Length of one straight piece of a curve, in mm.
  const step = Math.max(0.05, Math.min(0.35, height / 70));
  const upm = font.unitsPerEm || 1000;
  const asc = Math.abs(font.ascender || upm * 0.8);
  const desc = Math.abs(font.descender || upm * 0.2);
  const lineStep = ((asc + desc) / upm) * fontSize;

  let width = 0;
  let anchored = false;
  const rows: { line: string; x0: number; baseline: number }[] = [];
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    const w = font.getAdvanceWidth(line, fontSize);
    if (!anchored) {
      width = w;
      anchored = true;
    } else {
      width = Math.max(width, w);
    }
    rows.push({ line, x0: 0, baseline: i * lineStep });
  });
  // Center each line on the widest line.
  for (const row of rows) row.x0 = (width - font.getAdvanceWidth(row.line, fontSize)) / 2;

  const polygons: Pt[][] = [];
  for (const row of rows) {
    const path = font.getPath(row.line, row.x0, row.baseline, fontSize);
    for (const contour of flattenFontPath(path.commands, step)) {
      // Path Y grows downward; Manifold Y grows upward.
      polygons.push(contour.map(([px, py]) => [px, -py] as Pt));
    }
  }
  if (polygons.length === 0) throw new Error('The text has no printable characters.');

  const { CrossSection } = getKernel();
  let solid: Manifold;
  try {
    // NonZero fills the glyph interior and leaves opposite-wound contours (holes) empty.
    solid = CrossSection.ofPolygons(polygons, 'NonZero').extrude(depth);
  } catch {
    throw new Error('The text could not be built. Try a different text, font or size.');
  }
  if (!solid || solid.isEmpty()) {
    throw new Error('The text could not be built. Try a different text, font or size.');
  }
  // Drop needless triangle edges (mostly on straight extruded sides) without changing the shape.
  try {
    const simple = solid.simplify(0.01);
    if (!simple.isEmpty() && Math.abs(simple.volume() - solid.volume()) < solid.volume() * 0.01) solid = simple;
  } catch {
    // Keep the full mesh.
  }
  const bb = solid.boundingBox();
  if (!bb || !(bb.max[0] - bb.min[0] > 1e-4) || !(bb.max[1] - bb.min[1] > 1e-4)) {
    throw new Error('The text has no printable characters.');
  }
  const cx = (bb.min[0] + bb.max[0]) / 2;
  const cy = (bb.min[1] + bb.max[1]) / 2;
  return solid.translate([-cx, -cy, -bb.min[2]]);
}
