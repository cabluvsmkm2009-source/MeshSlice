// Extruded text from a compact built-in stroke font. The result is one solid, centered on X/Y.
import type { Manifold } from 'manifold-3d';
import { getKernel } from './kernel';

// Each glyph is drawn in a 4 x 6 box (x right, y up). "|" starts a new stroke, spaces separate points.
const GLYPH_SRC: Record<string, string> = {
  A: '0,0 0,4 2,6 4,4 4,0|0,2.2 4,2.2',
  B: '0,0 0,6 3,6 4,5.2 4,4 3,3.2 0,3.2|3,3.2 4,2.4 4,1 3,0 0,0',
  C: '4,5 3,6 1,6 0,5 0,1 1,0 3,0 4,1',
  D: '0,0 0,6 2.4,6 4,4.5 4,1.5 2.4,0 0,0',
  E: '4,6 0,6 0,0 4,0|0,3 3,3',
  F: '4,6 0,6 0,0|0,3 3,3',
  G: '4,5 3,6 1,6 0,5 0,1 1,0 3,0 4,1 4,3 2.2,3',
  H: '0,0 0,6|4,0 4,6|0,3 4,3',
  I: '1,6 3,6|2,6 2,0|1,0 3,0',
  J: '4,6 4,1 3,0 1,0 0,1',
  K: '0,0 0,6|4,6 0,3 4,0',
  L: '0,6 0,0 4,0',
  M: '0,0 0,6 2,2.8 4,6 4,0',
  N: '0,0 0,6 4,0 4,6',
  O: '1,0 0,1 0,5 1,6 3,6 4,5 4,1 3,0 1,0',
  P: '0,0 0,6 3,6 4,5 4,4 3,3 0,3',
  Q: '1,0 0,1 0,5 1,6 3,6 4,5 4,1 3,0 1,0|2.4,1.6 4,0',
  R: '0,0 0,6 3,6 4,5 4,4 3,3 0,3|2,3 4,0',
  S: '4,5 3,6 1,6 0,5 0,4 1,3 3,3 4,2 4,1 3,0 1,0 0,1',
  T: '0,6 4,6|2,6 2,0',
  U: '0,6 0,1 1,0 3,0 4,1 4,6',
  V: '0,6 2,0 4,6',
  W: '0,6 0.8,0 2,3.8 3.2,0 4,6',
  X: '0,0 4,6|0,6 4,0',
  Y: '0,6 2,3 4,6|2,3 2,0',
  Z: '0,6 4,6 0,0 4,0',
  '0': '1,0 0,1 0,5 1,6 3,6 4,5 4,1 3,0 1,0|1.2,1.4 2.8,4.6',
  '1': '1,4.8 2,6 2,0|1,0 3,0',
  '2': '0,5 1,6 3,6 4,5 4,4 0,0 4,0',
  '3': '0,5 1,6 3,6 4,5 4,4 3,3.1 1.4,3.1|3,3.1 4,2.2 4,1 3,0 1,0 0,1',
  '4': '3,0 3,6 0,2 4,2',
  '5': '4,6 0,6 0,3.2 3,3.2 4,2.4 4,1 3,0 1,0 0,1',
  '6': '4,5 3,6 1,6 0,5 0,1 1,0 3,0 4,1 4,2.2 3,3.2 0,3.2',
  '7': '0,6 4,6 1.6,0',
  '8': '1,3.2 0,4 0,5 1,6 3,6 4,5 4,4 3,3.2 1,3.2 0,2.2 0,1 1,0 3,0 4,1 4,2.2 3,3.2',
  '9': '0,1 1,0 3,0 4,1 4,5 3,6 1,6 0,5 0,4.2 1,3.2 4,3.2',
  '.': '2,0.3 2,0.9',
  ',': '2,0.6 1.6,-0.6',
  '-': '0.8,3 3.2,3',
  _: '0,-0.6 4,-0.6',
  '!': '2,6 2,2|2,0.3 2,0.9',
  '?': '0,5 1,6 3,6 4,5 4,4 2,3 2,2|2,0.3 2,0.9',
  ':': '2,1.4 2,2|2,4 2,4.6',
  ';': '2,1.4 2,2|2,4 2,4.6',
  '>': '0.5,5 3.5,3 0.5,1',
  '<': '3.5,5 0.5,3 3.5,1',
  '+': '2,1.2 2,4.8|0.2,3 3.8,3',
  '/': '0.4,0 3.6,6',
  '\\': '0.4,6 3.6,0',
  '(': '3,6 1.8,4.8 1.8,1.2 3,0',
  ')': '1,6 2.2,4.8 2.2,1.2 1,0',
  '=': '0.4,2 3.6,2|0.4,4 3.6,4',
  '"': '1.2,6 1.2,4.6|2.8,6 2.8,4.6',
  "'": '2,6 2,4.8',
  '*': '2,4.8 2,1.8|0.6,4 3.4,2.6|3.4,4 0.6,2.6',
};

type Pt = [number, number];
type Stroke = Pt[];

const GLYPHS = new Map<string, Stroke[]>();
for (const [ch, src] of Object.entries(GLYPH_SRC)) {
  const strokes: Stroke[] = src.split('|').map((stroke) =>
    stroke
      .trim()
      .split(/\s+/)
      .map((pair) => {
        const [x, y] = pair.split(',').map(Number);
        return [x, y] as Pt;
      }),
  );
  GLYPHS.set(ch, strokes);
}

export interface TextOptions {
  /** Cap height in mm. */
  height: number;
  /** Extrusion depth in mm. */
  depth: number;
}

/**
 * Build one solid from text. Lowercase letters use the uppercase glyphs.
 * The result is centered on X/Y and starts at Z = 0.
 */
export function textToManifold(text: string, opts: TextOptions): Manifold {
  const { height, depth } = opts;
  if (!Number.isFinite(height) || height <= 0) throw new Error('Text height must be greater than zero.');
  if (!Number.isFinite(depth) || depth <= 0) throw new Error('Text depth must be greater than zero.');
  const lines = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  const joined = lines.join('').trim();
  if (!joined) throw new Error('Enter some text first.');
  if (joined.length > 300) throw new Error('The text is too long. Use 300 characters or fewer.');
  const unknown = new Set<string>();
  for (const line of lines) {
    for (const ch of line.toUpperCase()) {
      if (ch !== ' ' && !GLYPHS.has(ch)) unknown.add(ch);
    }
  }
  if (unknown.size > 0) {
    const list = [...unknown].map((c) => `"${c}"`).join(', ');
    throw new Error(`The text cannot show ${list}. Use A-Z, 0-9 and common symbols.`);
  }

  const { Manifold } = getKernel();
  const unit = height / 6;
  // Stroke width: 14% of the height, at least 0.6 mm, clamped to the glyph size.
  const stroke = Math.max(0.5, Math.min(height * 0.3, Math.max(0.6, height * 0.14)));
  const advance = 5.2; // 4 units glyph width + 1.2 units gap
  const lineStep = 8; // 6 units glyph height + 2 units gap

  const lineWidths = lines.map(
    (line) => [...line.toUpperCase()].reduce((w, ch) => w + (ch === ' ' ? 3.4 : advance), 0) - (line.trim() ? 1.2 : 0),
  );
  const totalWidth = Math.max(0, ...lineWidths);
  const boxes: Manifold[] = [];

  lines.forEach((line, lineIndex) => {
    let cursor = (totalWidth - Math.max(0, lineWidths[lineIndex])) / 2;
    const baseline = (lines.length - 1 - lineIndex) * lineStep;
    for (const ch of line.toUpperCase()) {
      if (ch === ' ') {
        cursor += 3.4;
        continue;
      }
      const glyph = GLYPHS.get(ch);
      if (glyph) {
        for (const strokePts of glyph) {
          for (let i = 0; i + 1 < strokePts.length; i++) {
            const a = strokePts[i];
            const b = strokePts[i + 1];
            const ax = (cursor + a[0]) * unit;
            const ay = (baseline + a[1]) * unit;
            const bx = (cursor + b[0]) * unit;
            const by = (baseline + b[1]) * unit;
            const dx = bx - ax;
            const dy = by - ay;
            const len = Math.hypot(dx, dy);
            if (len < 1e-6) continue;
            const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
            boxes.push(
              Manifold.cube([len + stroke, stroke, depth], true)
                .rotate(0, 0, angle)
                .translate([(ax + bx) / 2, (ay + by) / 2, depth / 2]),
            );
          }
        }
      }
      cursor += advance;
    }
  });

  if (boxes.length === 0) throw new Error('The text has no printable characters.');
  let solid: Manifold;
  try {
    solid = Manifold.union(boxes);
  } catch {
    throw new Error('The text could not be built. Try a different text or size.');
  }
  if (solid.isEmpty()) throw new Error('The text could not be built. Try a different text or size.');
  const bb = solid.boundingBox();
  const cx = (bb.min[0] + bb.max[0]) / 2;
  const cy = (bb.min[1] + bb.max[1]) / 2;
  return solid.translate([-cx, -cy, -bb.min[2]]);
}
