// SVG import: read the filled shapes of a vector file and extrude them into one solid.
// Supported: path, rect, circle, ellipse, polygon and polyline elements, group transforms,
// fill-rule (nonzero or evenodd) and inherited fill / display settings.
// Strokes, text, images, clip paths, masks and <use> are not drawn. Curves are flattened to line segments.
import type { CrossSection as CrossSectionType, Manifold } from 'manifold-3d';
import { getKernel } from './kernel';

/** Width in mm used when an SVG is imported from the file dialog. */
export const SVG_DEFAULT_WIDTH = 50;
/** Thickness in mm used when an SVG is imported from the file dialog. */
export const SVG_DEFAULT_DEPTH = 3;

export interface SvgOptions {
  /** Final width of the logo on the plate in mm. The height keeps the logo shape. */
  width: number;
  /** Extrusion thickness in mm. */
  depth: number;
}

type Pt = [number, number];
type Contour = Pt[];
type FillRule = 'NonZero' | 'EvenOdd';

interface Mat {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

const IDENTITY: Mat = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/** Compose two SVG matrices: the result applies n first, then m. */
function compose(m: Mat, n: Mat): Mat {
  return {
    a: m.a * n.a + m.c * n.b,
    b: m.b * n.a + m.d * n.b,
    c: m.a * n.c + m.c * n.d,
    d: m.b * n.c + m.d * n.d,
    e: m.a * n.e + m.c * n.f + m.e,
    f: m.b * n.e + m.d * n.f + m.f,
  };
}

function applyMat(m: Mat, p: Pt): Pt {
  return [m.a * p[0] + m.c * p[1] + m.e, m.b * p[0] + m.d * p[1] + m.f];
}

/** Parse an SVG transform list, for example "translate(10 20) rotate(45)". Bad functions are skipped. */
function parseTransform(text: string): Mat {
  let m = IDENTITY;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/gi;
  let hit: RegExpExecArray | null;
  while ((hit = re.exec(text))) {
    const name = hit[1].toLowerCase();
    const v = hit[2]
      .trim()
      .split(/[\s,]+/)
      .map((x) => parseFloat(x));
    let t: Mat | null = null;
    if (name === 'matrix' && v.length >= 6 && v.slice(0, 6).every(Number.isFinite)) {
      t = { a: v[0], b: v[1], c: v[2], d: v[3], e: v[4], f: v[5] };
    } else if (name === 'translate' && v.length >= 1 && v.every(Number.isFinite)) {
      t = { a: 1, b: 0, c: 0, d: 1, e: v[0], f: v[1] ?? 0 };
    } else if (name === 'scale' && v.length >= 1 && v.every(Number.isFinite)) {
      t = { a: v[0], b: 0, c: 0, d: v[1] ?? v[0], e: 0, f: 0 };
    } else if (name === 'rotate' && v.length >= 1 && v.every(Number.isFinite)) {
      const rad = (v[0] * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const rot: Mat = { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 };
      if (v.length >= 3) {
        const cx = v[1];
        const cy = v[2];
        t = compose(compose({ a: 1, b: 0, c: 0, d: 1, e: cx, f: cy }, rot), { a: 1, b: 0, c: 0, d: 1, e: -cx, f: -cy });
      } else {
        t = rot;
      }
    } else if (name === 'skewx' && v.length >= 1 && Number.isFinite(v[0])) {
      t = { a: 1, b: 0, c: Math.tan((v[0] * Math.PI) / 180), d: 1, e: 0, f: 0 };
    } else if (name === 'skewy' && v.length >= 1 && Number.isFinite(v[0])) {
      t = { a: 1, b: Math.tan((v[0] * Math.PI) / 180), c: 0, d: 1, e: 0, f: 0 };
    }
    if (t) m = compose(m, t);
  }
  return m;
}

function cubicPoints(p0: Pt, c1: Pt, c2: Pt, p1: Pt, steps = 16): Pt[] {
  const out: Pt[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const x = u * u * u * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p1[0];
    const y = u * u * u * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p1[1];
    out.push([x, y]);
  }
  return out;
}

function quadPoints(p0: Pt, c: Pt, p1: Pt, steps = 12): Pt[] {
  const out: Pt[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    out.push([u * u * p0[0] + 2 * u * t * c[0] + t * t * p1[0], u * u * p0[1] + 2 * u * t * c[1] + t * t * p1[1]]);
  }
  return out;
}

/** Points along an SVG elliptical arc from p0 to p1 (endpoint parameterization). */
function arcPoints(p0: Pt, rxIn: number, ryIn: number, phiDeg: number, largeArc: boolean, sweep: boolean, p1: Pt): Pt[] {
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-9 || ry < 1e-9) return [p1];
  const phi = (phiDeg * Math.PI) / 180;
  const cosP = Math.cos(phi);
  const sinP = Math.sin(phi);
  const dx = (p0[0] - p1[0]) / 2;
  const dy = (p0[1] - p1[1]) / 2;
  const x1p = cosP * dx + sinP * dy;
  const y1p = -sinP * dx + cosP * dy;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }
  const sign = largeArc !== sweep ? 1 : -1;
  const top = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const bot = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const co = bot > 0 ? sign * Math.sqrt(Math.max(0, top / bot)) : 0;
  const cxp = (co * rx * y1p) / ry;
  const cyp = (-co * ry * x1p) / rx;
  const cx = cosP * cxp - sinP * cyp + (p0[0] + p1[0]) / 2;
  const cy = sinP * cxp + cosP * cyp + (p0[1] + p1[1]) / 2;
  const angle = (ux: number, uy: number, vx: number, vy: number): number => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const a = Math.acos(Math.max(-1, Math.min(1, len > 0 ? dot / len : 1)));
    return ux * vy - uy * vx < 0 ? -a : a;
  };
  const ux = (x1p - cxp) / rx;
  const uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx;
  const vy = (-y1p - cyp) / ry;
  const start = angle(1, 0, ux, uy);
  let delta = angle(ux, uy, vx, vy);
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  else if (sweep && delta < 0) delta += 2 * Math.PI;
  const steps = Math.max(2, Math.ceil(Math.abs(delta) / (Math.PI / 18)));
  const out: Pt[] = [];
  for (let k = 1; k <= steps; k++) {
    const t = start + (delta * k) / steps;
    out.push([cosP * rx * Math.cos(t) - sinP * ry * Math.sin(t) + cx, sinP * rx * Math.cos(t) + cosP * ry * Math.sin(t) + cy]);
  }
  return out;
}

const isCmd = (ch: string) => /[MmLlHhVvCcSsQqTtAaZz]/.test(ch);

/** Flatten SVG path data into closed contours (open subpaths are closed for filling). */
function parsePathData(d: string): Contour[] {
  const out: Contour[] = [];
  const n = d.length;
  let i = 0;
  const skip = () => {
    while (i < n && /[\s,]/.test(d[i])) i++;
  };
  const readNum = (): number | null => {
    skip();
    const m = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(d.slice(i));
    if (!m) return null;
    i += m[0].length;
    return parseFloat(m[0]);
  };
  const readFlag = (): boolean | null => {
    skip();
    const ch = d[i];
    if (ch === '0' || ch === '1') {
      i++;
      return ch === '1';
    }
    return null;
  };
  let cmd = '';
  let cur: Pt = [0, 0];
  let start: Pt = [0, 0];
  let lastCtrl: Pt | null = null;
  let contour: Contour | null = null;
  const flush = () => {
    if (contour && contour.length >= 3) out.push(contour);
    contour = null;
  };
  const add = (p: Pt) => {
    if (!contour) contour = [];
    const last = contour[contour.length - 1];
    if (!last || Math.hypot(last[0] - p[0], last[1] - p[1]) > 1e-9) contour.push(p);
  };
  const need = (): number => {
    const v = readNum();
    if (v === null) {
      i = n;
      return 0;
    }
    return v;
  };
  while (i < n) {
    skip();
    if (i >= n) break;
    if (isCmd(d[i])) {
      cmd = d[i++];
    } else if (!cmd || cmd === 'Z' || cmd === 'z') {
      break;
    } else if (cmd === 'M') {
      cmd = 'L';
    } else if (cmd === 'm') {
      cmd = 'l';
    }
    if (cmd === 'Z' || cmd === 'z') {
      if (contour) {
        add(start);
        flush();
      }
      cur = start;
      lastCtrl = null;
      continue;
    }
    const rel = cmd === cmd.toLowerCase();
    const upper = cmd.toUpperCase();
    const ox = rel ? cur[0] : 0;
    const oy = rel ? cur[1] : 0;
    if (upper === 'M') {
      const x = need();
      const y = need();
      flush();
      cur = [ox + x, oy + y];
      start = cur;
      add(cur);
      lastCtrl = null;
    } else if (upper === 'L') {
      const x = need();
      const y = need();
      const p: Pt = [ox + x, oy + y];
      add(p);
      cur = p;
      lastCtrl = null;
    } else if (upper === 'H') {
      const x = need();
      const p: Pt = [rel ? cur[0] + x : x, cur[1]];
      add(p);
      cur = p;
      lastCtrl = null;
    } else if (upper === 'V') {
      const y = need();
      const p: Pt = [cur[0], rel ? cur[1] + y : y];
      add(p);
      cur = p;
      lastCtrl = null;
    } else if (upper === 'C') {
      const x1 = need();
      const y1 = need();
      const x2 = need();
      const y2 = need();
      const x = need();
      const y = need();
      const c1: Pt = [ox + x1, oy + y1];
      const c2: Pt = [ox + x2, oy + y2];
      const p: Pt = [ox + x, oy + y];
      for (const q of cubicPoints(cur, c1, c2, p)) add(q);
      cur = p;
      lastCtrl = c2;
    } else if (upper === 'S') {
      const x2 = need();
      const y2 = need();
      const x = need();
      const y = need();
      const c1: Pt = lastCtrl ? [2 * cur[0] - lastCtrl[0], 2 * cur[1] - lastCtrl[1]] : cur;
      const c2: Pt = [ox + x2, oy + y2];
      const p: Pt = [ox + x, oy + y];
      for (const q of cubicPoints(cur, c1, c2, p)) add(q);
      cur = p;
      lastCtrl = c2;
    } else if (upper === 'Q') {
      const x1 = need();
      const y1 = need();
      const x = need();
      const y = need();
      const c: Pt = [ox + x1, oy + y1];
      const p: Pt = [ox + x, oy + y];
      for (const q of quadPoints(cur, c, p)) add(q);
      cur = p;
      lastCtrl = c;
    } else if (upper === 'T') {
      const x = need();
      const y = need();
      const c: Pt = lastCtrl ? [2 * cur[0] - lastCtrl[0], 2 * cur[1] - lastCtrl[1]] : cur;
      const p: Pt = [ox + x, oy + y];
      for (const q of quadPoints(cur, c, p)) add(q);
      cur = p;
      lastCtrl = c;
    } else if (upper === 'A') {
      const rx = need();
      const ry = need();
      const rot = need();
      const laf = readFlag();
      const sf = readFlag();
      const x = need();
      const y = need();
      if (laf === null || sf === null) {
        i = n;
        break;
      }
      const p: Pt = [ox + x, oy + y];
      for (const q of arcPoints(cur, rx, ry, rot, laf, sf, p)) add(q);
      cur = p;
      lastCtrl = null;
    } else {
      break;
    }
  }
  flush();
  return out;
}

function parseNumbers(text: string): number[] {
  const out: number[] = [];
  const re = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push(parseFloat(m[0]));
  return out;
}

function numAttr(attrs: Record<string, string>, name: string, fallback = 0): number {
  const raw = attrs[name];
  if (raw === undefined) return fallback;
  const v = parseFloat(raw);
  return Number.isFinite(v) ? v : fallback;
}

function rectContours(attrs: Record<string, string>): Contour[] {
  const x = numAttr(attrs, 'x');
  const y = numAttr(attrs, 'y');
  const w = numAttr(attrs, 'width');
  const h = numAttr(attrs, 'height');
  if (w <= 0 || h <= 0) return [];
  let rx = attrs.rx !== undefined ? numAttr(attrs, 'rx') : attrs.ry !== undefined ? numAttr(attrs, 'ry') : 0;
  let ry = attrs.ry !== undefined ? numAttr(attrs, 'ry') : attrs.rx !== undefined ? numAttr(attrs, 'rx') : 0;
  rx = Math.max(0, Math.min(rx, w / 2));
  ry = Math.max(0, Math.min(ry, h / 2));
  if (rx <= 1e-9 || ry <= 1e-9) {
    return [
      [
        [x, y],
        [x + w, y],
        [x + w, y + h],
        [x, y + h],
      ],
    ];
  }
  const seg = 8;
  const pts: Contour = [];
  const quarter = (cx: number, cy: number, from: number) => {
    for (let k = 0; k <= seg; k++) {
      const a = from + (k / seg) * (Math.PI / 2);
      pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
    }
  };
  quarter(x + w - rx, y + ry, -Math.PI / 2);
  quarter(x + w - rx, y + h - ry, 0);
  quarter(x + rx, y + h - ry, Math.PI / 2);
  quarter(x + rx, y + ry, Math.PI);
  return [pts];
}

function ellipseContours(attrs: Record<string, string>, circle: boolean): Contour[] {
  const cx = numAttr(attrs, 'cx');
  const cy = numAttr(attrs, 'cy');
  const rx = circle ? numAttr(attrs, 'r') : numAttr(attrs, 'rx');
  const ry = circle ? rx : numAttr(attrs, 'ry');
  if (rx <= 0 || ry <= 0) return [];
  const steps = 64;
  const pts: Contour = [];
  for (let k = 0; k < steps; k++) {
    const a = (k / steps) * Math.PI * 2;
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return [pts];
}

function pointsContours(attrs: Record<string, string>): Contour[] {
  const nums = parseNumbers(attrs.points ?? '');
  const pts: Contour = [];
  for (let k = 0; k + 1 < nums.length; k += 2) pts.push([nums[k], nums[k + 1]]);
  return pts.length >= 3 ? [pts] : [];
}

function shapeContours(tag: string, attrs: Record<string, string>): Contour[] {
  if (tag === 'path') return parsePathData(attrs.d ?? '');
  if (tag === 'rect') return rectContours(attrs);
  if (tag === 'circle') return ellipseContours(attrs, true);
  if (tag === 'ellipse') return ellipseContours(attrs, false);
  if (tag === 'polygon' || tag === 'polyline') return pointsContours(attrs);
  return [];
}

function parseStyle(text: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!text) return out;
  for (const part of text.split(';')) {
    const idx = part.indexOf(':');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim().toLowerCase();
    const value = part
      .slice(idx + 1)
      .trim()
      .replace(/\s*!important$/i, '');
    if (key) out[key] = value;
  }
  return out;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseAttrs(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? '');
  return out;
}

interface Ctx {
  m: Mat;
  fillRule: FillRule;
  fill: string | null;
  hidden: boolean;
}

interface RawShape {
  contours: Contour[];
  fillRule: FillRule;
}

const SHAPE_TAGS = new Set(['path', 'rect', 'circle', 'ellipse', 'polygon', 'polyline']);
const CONTAINER_TAGS = new Set(['svg', 'g', 'a', 'switch']);
// Content that does not draw the logo itself.
const SKIP_TAGS = new Set([
  'defs',
  'clippath',
  'mask',
  'pattern',
  'marker',
  'symbol',
  'script',
  'style',
  'title',
  'desc',
  'metadata',
  'lineargradient',
  'radialgradient',
  'filter',
  'text',
  'tspan',
  'image',
  'use',
]);

/** Collect the filled shapes of an SVG document, with transforms applied. */
function collectShapes(svgText: string): RawShape[] {
  const text = svgText
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[^>]*>/gi, '');
  const shapes: RawShape[] = [];
  const base: Ctx = { m: IDENTITY, fillRule: 'NonZero', fill: null, hidden: false };
  const stack: ({ kind: 'node'; ctx: Ctx } | { kind: 'skip' })[] = [];
  let skip = 0;
  const tagRe = /<\s*(\/?)\s*([A-Za-z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^'">])*?)(\/?)\s*>/g;
  let hit: RegExpExecArray | null;
  while ((hit = tagRe.exec(text))) {
    const closing = hit[1] === '/';
    const tag = hit[2].toLowerCase();
    const attrText = hit[3] ?? '';
    const selfClosing = hit[4] === '/' || (!closing && /\/\s*$/.test(attrText));
    if (closing) {
      const top = stack.pop();
      if (top && top.kind === 'skip') skip = Math.max(0, skip - 1);
      continue;
    }
    if (tag === '!doctype' || tag.startsWith('?')) continue;
    if (skip > 0 || SKIP_TAGS.has(tag)) {
      if (!selfClosing) {
        stack.push({ kind: 'skip' });
        skip++;
      }
      continue;
    }
    const attrs = parseAttrs(attrText);
    const style = parseStyle(attrs.style);
    const prop = (name: string): string | undefined => style[name] ?? attrs[name];
    const parent = stack.length && stack[stack.length - 1].kind === 'node' ? (stack[stack.length - 1] as { ctx: Ctx }).ctx : base;
    const m = attrs.transform ? compose(parent.m, parseTransform(attrs.transform)) : parent.m;
    const fill = prop('fill') ?? parent.fill;
    const ruleAttr = prop('fill-rule')?.toLowerCase();
    const fillRule: FillRule = ruleAttr === 'evenodd' ? 'EvenOdd' : ruleAttr === 'nonzero' ? 'NonZero' : parent.fillRule;
    const hidden = parent.hidden || prop('display') === 'none' || prop('visibility') === 'hidden';
    const ctx: Ctx = { m, fillRule, fill, hidden };
    if (SHAPE_TAGS.has(tag)) {
      if (!hidden && fill !== 'none' && fill !== 'transparent') {
        try {
          const local = shapeContours(tag, attrs);
          const contours = local
            .map((c) => c.map((p) => applyMat(m, p)))
            .filter((c) => c.length >= 3);
          if (contours.length) shapes.push({ contours, fillRule });
        } catch {
          // A broken shape is skipped; the rest of the logo still loads.
        }
      }
      if (!selfClosing) stack.push({ kind: 'node', ctx });
    } else if (CONTAINER_TAGS.has(tag) || !selfClosing) {
      if (!selfClosing) stack.push({ kind: 'node', ctx });
    }
  }
  return shapes;
}

function contourArea(c: Contour): number {
  let a = 0;
  for (let i = 0, j = c.length - 1; i < c.length; j = i++) a += c[j][0] * c[i][1] - c[i][0] * c[j][1];
  return Math.abs(a) / 2;
}

/**
 * Read an SVG logo and extrude its filled shapes into one solid.
 * The logo is scaled to the given width (the height keeps the aspect ratio), centered on X/Y
 * and rests on Z = 0 with the given thickness.
 */
export function svgToManifold(svgText: string, opts: SvgOptions): Manifold {
  const { width, depth } = opts;
  if (!Number.isFinite(width) || width <= 0) throw new Error('Logo width must be greater than zero.');
  if (!Number.isFinite(depth) || depth <= 0) throw new Error('Thickness must be greater than zero.');
  const shapes = collectShapes(String(svgText ?? ''));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let count = 0;
  for (const s of shapes) {
    for (const c of s.contours) {
      if (contourArea(c) < 1e-9) continue;
      for (const p of c) {
        if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
        minX = Math.min(minX, p[0]);
        maxX = Math.max(maxX, p[0]);
        minY = Math.min(minY, p[1]);
        maxY = Math.max(maxY, p[1]);
        count++;
      }
    }
  }
  if (count === 0 || maxX - minX <= 1e-9) {
    throw new Error('The SVG file has no filled shapes to extrude.');
  }
  const bw = maxX - minX;
  const scale = width / bw;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const toMm = (c: Contour): Contour => c.map((p) => [(p[0] - cx) * scale, -(p[1] - cy) * scale]);
  const { CrossSection } = getKernel();
  let acc: CrossSectionType | null = null;
  for (const s of shapes) {
    const contours = s.contours.map(toMm).filter((c) => c.length >= 3 && contourArea(c) > 1e-7);
    if (!contours.length) continue;
    let cs: CrossSectionType;
    try {
      cs = new CrossSection(contours, s.fillRule);
    } catch {
      continue;
    }
    if (cs.isEmpty() || cs.area() <= 1e-5) {
      cs.delete();
      continue;
    }
    if (!acc) {
      acc = cs;
    } else {
      const sum: CrossSectionType = acc.add(cs);
      acc.delete();
      cs.delete();
      acc = sum;
    }
  }
  if (!acc) throw new Error('The SVG file has no filled shapes to extrude.');
  let solid: Manifold;
  try {
    solid = acc.extrude(depth);
  } finally {
    acc.delete();
  }
  if (solid.isEmpty()) {
    solid.delete();
    throw new Error('The SVG shapes could not be extruded. Check the logo outline.');
  }
  return solid;
}
