// Read 3MF files: plain 3MF models and slicer project files (OrcaSlicer, Bambu Studio, PrusaSlicer).
// A project file keeps its plates, object colors, painted triangles and slicer settings.
import { unzipSync } from 'fflate';
import { XMLParser } from 'fast-xml-parser';
import { parseProfileFile } from './profile';
import { DEFAULT_SETTINGS, type ObjectSettings, type PrintSettings } from './types';

export interface ThreeMfPaintGroup {
  color: string;
  /** World-space triangles with this paint color (9 floats per triangle). */
  positions: Float32Array;
}

export interface ThreeMfSupportGroup {
  mode: 'enforce' | 'block';
  /** World-space triangles with this support paint (9 floats per triangle). */
  positions: Float32Array;
}

export interface ThreeMfObject {
  name: string;
  color: string;
  /** World-space triangles (9 floats per triangle) in mm. In a project: coordinates on the object's plate. */
  positions: Float32Array;
  /** Painted areas with a color other than the object color. */
  paint: ThreeMfPaintGroup[];
  /** Support enforcer (add support) and blocker (stop support) painted areas. */
  supportPaint: ThreeMfSupportGroup[];
  /** Object settings from the file (only the fields the file sets). */
  settings?: Partial<ObjectSettings>;
  /** 0-based plate index. */
  plate: number;
  /** Negative volumes cut material away; modifier parts give their region new settings. */
  role?: 'negative' | 'modifier';
  /** Group key that ties a role part to the printed model it belongs to. */
  hostKey?: string;
}

export interface ThreeMfPlate {
  name: string;
}

export interface ThreeMfImport {
  /** 'project' for a slicer project 3MF (plates, settings or object metadata), else 'model'. */
  kind: 'project' | 'model';
  source: 'orca' | 'bambu' | 'prusaslicer' | '3mf';
  application: string;
  plates: ThreeMfPlate[];
  objects: ThreeMfObject[];
  /** Print settings found in a project file. Empty for a plain 3MF. */
  settings: Partial<PrintSettings>;
}

const FALLBACK_COLORS = ['#6ea8fe', '#f4a261', '#2dd4bf', '#c084fc', '#fb7185', '#93c5fd', '#facc15'];
const UNIT_MM: Record<string, number> = {
  micron: 0.001,
  millimeter: 1,
  centimeter: 10,
  inch: 25.4,
  foot: 304.8,
  meter: 1000,
};

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

type AttrMap = Record<string, string>;
/** 3MF affine transform: 12 numbers, m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32. */
type Affine = [number, number, number, number, number, number, number, number, number, number, number, number];

const IDENTITY: Affine = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

function decodeXml(s: string): string {
  if (!s.includes('&')) return s;
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseAttrs(text: string): AttrMap {
  const out: AttrMap = {};
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out[m[1]] = decodeXml(m[2] ?? m[3] ?? '');
  return out;
}

/** Attribute lookup by plain name or by a namespaced name (for example p:path). */
function attr(a: AttrMap, name: string): string | undefined {
  if (a[name] !== undefined) return a[name];
  for (const k of Object.keys(a)) {
    const i = k.indexOf(':');
    if (i >= 0 && k.slice(i + 1) === name) return a[k];
  }
  return undefined;
}

function localName(name: string): string {
  const i = name.indexOf(':');
  return i >= 0 ? name.slice(i + 1) : name;
}

function parseTransform(str: string | undefined): Affine {
  if (!str) return IDENTITY;
  const nums = str
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (nums.length < 12 || !nums.slice(0, 12).every(Number.isFinite)) return IDENTITY;
  return nums.slice(0, 12) as Affine;
}

/** Build the transform "a then b" (apply b first, then a). */
function compose(a: Affine, b: Affine): Affine {
  const A = [
    [a[0], a[3], a[6], a[9]],
    [a[1], a[4], a[7], a[10]],
    [a[2], a[5], a[8], a[11]],
    [0, 0, 0, 1],
  ];
  const B = [
    [b[0], b[3], b[6], b[9]],
    [b[1], b[4], b[7], b[10]],
    [b[2], b[5], b[8], b[11]],
    [0, 0, 0, 1],
  ];
  const R = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 1],
  ];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += A[r][k] * B[k][c];
      R[r][c] = s;
    }
  }
  return [R[0][0], R[1][0], R[2][0], R[0][1], R[1][1], R[2][1], R[0][2], R[1][2], R[2][2], R[0][3], R[1][3], R[2][3]];
}

function applyPoint(a: Affine, x: number, y: number, z: number, out: [number, number, number]): void {
  out[0] = a[0] * x + a[3] * y + a[6] * z + a[9];
  out[1] = a[1] * x + a[4] * y + a[7] * z + a[10];
  out[2] = a[2] * x + a[5] * y + a[8] * z + a[11];
}

/** "#RRGGBBAA", "#RRGGBB" or "RRGGBB" to "#rrggbb". Alpha is dropped. */
function normalizeColor(raw: string | undefined | null): string | null {
  if (!raw) return null;
  let s = raw.trim();
  if (!s) return null;
  if (!s.startsWith('#')) s = `#${s}`;
  const hex = s.slice(1);
  if (/^[0-9a-fA-F]{8}$/.test(hex)) return `#${hex.slice(0, 6).toLowerCase()}`;
  if (/^[0-9a-fA-F]{6}$/.test(hex)) return `#${hex.toLowerCase()}`;
  if (/^[0-9a-fA-F]{3}$/.test(hex)) {
    return `#${hex
      .split('')
      .map((c) => c + c)
      .join('')
      .toLowerCase()}`;
  }
  return null;
}

/**
 * Decode the paint string of one triangle (Bambu/Orca `paint_color` or PrusaSlicer `mmu_segmentation`)
 * into an extruder state. 0 = no paint (use the object color). 1 = Extruder1, 2 = Extruder2, ...
 * A triangle split into more than one color uses its most common color.
 */
export function decodePaintState(value: string): number {
  if (!value) return 0;
  const text = value.trim();
  if (!text || text.length > 4096 || !/^[0-9a-fA-F]+$/.test(text)) return 0;
  // The hex string holds nibbles in reverse order (read right to left).
  const digits: number[] = [];
  for (let i = text.length - 1; i >= 0; i--) digits.push(parseInt(text[i], 16));
  let pos = 0;
  let nodes = 0;
  let broken = false;
  const leaves: number[] = [];
  const readNode = (depth: number): void => {
    if (broken || pos >= digits.length || depth > 48 || ++nodes > 2048) {
      broken = true;
      return;
    }
    const code = digits[pos++];
    const split = code & 3;
    if (split === 0) {
      let state = code >> 2;
      if (state === 3) {
        const z = digits[pos++];
        if (z === undefined) {
          broken = true;
          return;
        }
        if (z <= 13) state = 3 + z;
        else if (z === 14) {
          const lo = digits[pos++];
          const hi = digits[pos++];
          if (lo === undefined || hi === undefined) {
            broken = true;
            return;
          }
          state = 17 + (lo | (hi << 4));
        } else {
          const y = digits[pos++];
          if (y === undefined) {
            broken = true;
            return;
          }
          state = 18 + y;
        }
      }
      leaves.push(state);
      return;
    }
    // Split triangle: the low bits give the number of split sides; (split + 1) child nodes follow.
    for (let c = 0; c <= split; c++) readNode(depth + 1);
  };
  readNode(0);
  if (leaves.length === 0) return 0;
  if (leaves.length === 1) return leaves[0];
  const counts = new Map<number, number>();
  let best = leaves[0];
  let bestCount = 0;
  for (const s of leaves) {
    const n = (counts.get(s) ?? 0) + 1;
    counts.set(s, n);
    if (n > bestCount) {
      best = s;
      bestCount = n;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Model XML (the large file: scan with regular expressions, not a DOM)
// ---------------------------------------------------------------------------

interface RawMeshDef {
  vertices: Float32Array;
  tris: Uint32Array;
  /** Original file triangle index of each kept triangle (invalid triangles are left out). */
  triIds: Uint32Array;
  /** Raw paint strings, by original triangle index. */
  paint?: Map<number, string>;
  /** Raw support paint strings, by original triangle index. */
  support?: Map<number, string>;
  /** Material color by original triangle index (null = object color). */
  colors?: (string | null)[];
  color: string | null;
}

interface RawObjectDef {
  id: string;
  name: string;
  type: string;
  mesh?: RawMeshDef;
  components?: { objectid: string; path?: string; transform?: Affine }[];
}

interface RawModel {
  filePath: string;
  unitScale: number;
  objects: Map<string, RawObjectDef>;
  items: { objectid: string; path?: string; transform?: Affine }[];
  application: string;
}

const TAG_ATTRS = `((?:[^>"']|"[^"]*"|'[^']*')*?)`;

/** Every block with the given tag name (namespace prefix allowed). Self-closing tags give an empty inner text. */
function blocks(xml: string, tag: string): { attrs: AttrMap; inner: string }[] {
  const re = new RegExp(`<((?:[A-Za-z0-9_]+:)?${tag})\\b${TAG_ATTRS}(?:\\/>|>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_]+:)?${tag}\\s*>)`, 'g');
  const out: { attrs: AttrMap; inner: string }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) out.push({ attrs: parseAttrs(m[2]), inner: m[3] ?? '' });
  return out;
}

function firstBlock(xml: string, tag: string): { attrs: AttrMap; inner: string } | null {
  return blocks(xml, tag)[0] ?? null;
}

function parseModelXml(filePath: string, xml: string): RawModel {
  const modelHead = new RegExp(`<(?:[A-Za-z0-9_]+:)?model\\b${TAG_ATTRS}>`).exec(xml);
  const modelAttrs = modelHead ? parseAttrs(modelHead[1]) : {};
  const unitScale = UNIT_MM[(modelAttrs.unit ?? 'millimeter').trim().toLowerCase()] ?? 1;
  const appMatch = /<metadata\s+name="Application"\s*>([^<]*)<\/metadata>/i.exec(xml);
  const application = appMatch ? decodeXml(appMatch[1].trim()) : '';

  const res = firstBlock(xml, 'resources')?.inner ?? '';
  const colorGroups = new Map<string, string[]>();
  for (const b of blocks(res, 'basematerials')) {
    const id = b.attrs.id;
    if (!id) continue;
    const colors = blocks(b.inner, 'base')
      .map((x) => normalizeColor(x.attrs.displaycolor))
      .filter((c): c is string => !!c);
    if (colors.length) colorGroups.set(id, colors);
  }
  for (const b of blocks(res, 'colorgroup')) {
    const id = b.attrs.id;
    if (!id) continue;
    const colors = blocks(b.inner, 'color')
      .map((x) => normalizeColor(x.attrs.color))
      .filter((c): c is string => !!c);
    if (colors.length) colorGroups.set(id, colors);
  }
  const resolveColor = (pid: string | undefined, pindex: string | undefined): string | null => {
    if (!pid || pindex === undefined) return null;
    const group = colorGroups.get(pid);
    const idx = Number(pindex);
    if (!group || !Number.isInteger(idx) || idx < 0 || idx >= group.length) return null;
    return group[idx];
  };

  const objects = new Map<string, RawObjectDef>();
  for (const b of blocks(res, 'object')) {
    const id = b.attrs.id;
    if (!id) continue;
    const def: RawObjectDef = { id, name: b.attrs.name ?? '', type: b.attrs.type ?? 'model' };
    const objColor = resolveColor(b.attrs.pid, b.attrs.pindex);

    const meshBlock = firstBlock(b.inner, 'mesh');
    if (meshBlock) {
      const vSec = firstBlock(meshBlock.inner, 'vertices')?.inner ?? '';
      const verts: number[] = [];
      for (const vm of vSec.matchAll(new RegExp(`<vertex\\b${TAG_ATTRS}\\/?>`, 'g'))) {
        const a = parseAttrs(vm[1]);
        const x = Number(a.x);
        const y = Number(a.y);
        const z = Number(a.z);
        verts.push(Number.isFinite(x) ? x : 0, Number.isFinite(y) ? y : 0, Number.isFinite(z) ? z : 0);
      }
      const vertices = Float32Array.from(verts);
      const vcount = vertices.length / 3;
      const tSec = firstBlock(meshBlock.inner, 'triangles')?.inner ?? '';
      const tris: number[] = [];
      const triIds: number[] = [];
      let paint: Map<number, string> | undefined;
      let support: Map<number, string> | undefined;
      let colors: (string | null)[] | undefined;
      let triIndex = 0;
      for (const tm of tSec.matchAll(new RegExp(`<triangle\\b${TAG_ATTRS}\\/?>`, 'g'))) {
        const a = parseAttrs(tm[1]);
        const v1 = Number(a.v1);
        const v2 = Number(a.v2);
        const v3 = Number(a.v3);
        const valid = [v1, v2, v3].every((v) => Number.isInteger(v) && v >= 0 && v < vcount);
        if (valid) {
          tris.push(v1, v2, v3);
          triIds.push(triIndex);
          const p = attr(a, 'paint_color') ?? attr(a, 'mmu_segmentation');
          if (p) {
            if (!paint) paint = new Map();
            paint.set(triIndex, p);
          }
          // Support paint: Bambu/Orca `paint_supports`, PrusaSlicer `slic3rpe:custom_supports`.
          const s = attr(a, 'paint_supports') ?? attr(a, 'custom_supports');
          if (s) {
            if (!support) support = new Map();
            support.set(triIndex, s);
          }
          if (objColor || a.pid !== undefined) {
            if (!colors) colors = [];
            colors[triIndex] = resolveColor(a.pid ?? b.attrs.pid, a.pindex ?? b.attrs.pindex) ?? objColor;
          }
        }
        triIndex++;
      }
      def.mesh = {
        vertices,
        tris: Uint32Array.from(tris),
        triIds: Uint32Array.from(triIds),
        ...(paint ? { paint } : {}),
        ...(support ? { support } : {}),
        ...(colors ? { colors } : {}),
        color: objColor,
      };
    }

    const comps = firstBlock(b.inner, 'components');
    if (comps) {
      const list: { objectid: string; path?: string; transform?: Affine }[] = [];
      for (const c of blocks(comps.inner, 'component')) {
        const objectid = c.attrs.objectid;
        if (!objectid) continue;
        const path = attr(c.attrs, 'path');
        list.push({
          objectid,
          ...(path ? { path } : {}),
          ...(c.attrs.transform ? { transform: parseTransform(c.attrs.transform) } : {}),
        });
      }
      if (list.length) def.components = list;
    }
    objects.set(id, def);
  }

  const buildBlock = firstBlock(xml, 'build');
  const items: RawModel['items'] = [];
  if (buildBlock) {
    for (const b of blocks(buildBlock.inner, 'item')) {
      const objectid = b.attrs.objectid;
      if (!objectid) continue;
      if (b.attrs.printable === '0') continue;
      const path = attr(b.attrs, 'path');
      items.push({
        objectid,
        ...(path ? { path } : {}),
        ...(b.attrs.transform ? { transform: parseTransform(b.attrs.transform) } : {}),
      });
    }
  }
  return { filePath, unitScale, objects, items, application };
}

// ---------------------------------------------------------------------------
// Slicer metadata files
// ---------------------------------------------------------------------------

const metaXml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseAttributeValue: false,
  parseTagValue: false,
  trimValues: true,
  ignoreDeclaration: true,
  isArray: (name) => ['object', 'part', 'plate', 'model_instance', 'metadata', 'volume', 'assemble_item'].includes(localName(name)),
});

type MetaMap = Record<string, string>;

function arr(x: unknown): unknown[] {
  if (Array.isArray(x)) return x;
  return x === undefined || x === null ? [] : [x];
}

function str(x: unknown): string {
  return typeof x === 'string' ? x : typeof x === 'number' ? String(x) : '';
}

function metaMap(meta: unknown): MetaMap {
  const out: MetaMap = {};
  for (const m of arr(meta)) {
    if (!m || typeof m !== 'object') continue;
    const rec = m as Record<string, unknown>;
    const key = str(rec['@_key']);
    const value = rec['@_value'];
    if (key && value !== undefined) out[key.toLowerCase()] = str(value);
  }
  return out;
}

function rootConfig(text: string): Record<string, unknown> {
  try {
    const doc = metaXml.parse(text) as Record<string, unknown> | null;
    const cfg = doc ? doc.config : undefined;
    return cfg && typeof cfg === 'object' ? (cfg as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

interface OrcaObjectMeta {
  meta: MetaMap;
  parts: Map<string, { subtype: string; meta: MetaMap }>;
}

interface OrcaModelSettings {
  objects: Map<string, OrcaObjectMeta>;
  plates: { name: string; instances: { objectId: string; instanceId?: string }[] }[];
}

function parseOrcaModelSettings(text: string): OrcaModelSettings {
  const cfg = rootConfig(text);
  const objects = new Map<string, OrcaObjectMeta>();
  for (const o of arr(cfg.object)) {
    if (!o || typeof o !== 'object') continue;
    const rec = o as Record<string, unknown>;
    const id = str(rec['@_id']);
    if (!id) continue;
    const meta = metaMap(rec.metadata);
    const parts = new Map<string, { subtype: string; meta: MetaMap }>();
    for (const p of arr(rec.part)) {
      if (!p || typeof p !== 'object') continue;
      const pr = p as Record<string, unknown>;
      const pid = str(pr['@_id']);
      if (!pid) continue;
      parts.set(pid, { subtype: str(pr['@_subtype']) || 'normal_part', meta: metaMap(pr.metadata) });
    }
    objects.set(id, { meta, parts });
  }
  const plates = arr(cfg.plate)
    .map((p, i) => {
      const rec = p && typeof p === 'object' ? (p as Record<string, unknown>) : {};
      const meta = metaMap(rec.metadata);
      const order = Number(meta.plater_id ?? i + 1);
      const instances: { objectId: string; instanceId?: string }[] = [];
      for (const mi of arr(rec.model_instance)) {
        if (!mi || typeof mi !== 'object') continue;
        const m = metaMap((mi as Record<string, unknown>).metadata);
        if (m.object_id) {
          instances.push({ objectId: m.object_id, ...(m.instance_id !== undefined ? { instanceId: m.instance_id } : {}) });
        }
      }
      return {
        order: Number.isFinite(order) ? order : i + 1,
        name: (meta.plater_name ?? '').trim() || `Plate ${meta.plater_id ?? i + 1}`,
        instances,
      };
    })
    .sort((a, b) => a.order - b.order)
    .map(({ name, instances }) => ({ name, instances }));
  return { objects, plates };
}

interface PrusaVolumeMeta {
  firstid: number;
  lastid: number;
  type: string;
  meta: MetaMap;
}

interface PrusaModelSettings {
  objects: Map<string, { meta: MetaMap; volumes: PrusaVolumeMeta[] }>;
}

function parsePrusaModelSettings(text: string): PrusaModelSettings {
  const cfg = rootConfig(text);
  const objects = new Map<string, { meta: MetaMap; volumes: PrusaVolumeMeta[] }>();
  for (const o of arr(cfg.object)) {
    if (!o || typeof o !== 'object') continue;
    const rec = o as Record<string, unknown>;
    const id = str(rec['@_id']);
    if (!id) continue;
    const volumes: PrusaVolumeMeta[] = [];
    for (const v of arr(rec.volume)) {
      if (!v || typeof v !== 'object') continue;
      const vr = v as Record<string, unknown>;
      const meta = metaMap(vr.metadata);
      const firstid = Number(vr['@_firstid'] ?? 0);
      const lastid = Number(vr['@_lastid'] ?? -1);
      if (!Number.isFinite(firstid) || !Number.isFinite(lastid)) continue;
      volumes.push({ firstid, lastid, type: meta.volume_type ?? 'ModelPart', meta });
    }
    objects.set(id, { meta: metaMap(rec.metadata), volumes });
  }
  return { objects };
}

// ---------------------------------------------------------------------------
// Settings and color palette from slicer project settings
// ---------------------------------------------------------------------------

function paletteFromValue(v: unknown): string[] {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[;,]/) : [];
  return list.map((x) => normalizeColor(str(x))).filter((c): c is string => !!c);
}

function cleanProfilePatch(text: string): Partial<PrintSettings> {
  try {
    const patch = parseProfileFile(text).patch as Record<string, unknown>;
    delete patch.engine;
    delete patch.externalPath;
    return patch as Partial<PrintSettings>;
  } catch {
    return {};
  }
}

/** OrcaSlicer / Bambu Studio `project_settings.config` (JSON). */
function readOrcaSettings(text: string): { patch: Partial<PrintSettings>; palette: string[] } {
  const patch = cleanProfilePatch(text);
  let palette: string[] = [];
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const lower = new Map<string, unknown>();
      for (const [k, v] of Object.entries(raw)) lower.set(k.toLowerCase(), v);
      palette = paletteFromValue(lower.get('filament_colour') ?? lower.get('filament_color'));
      if (palette.length === 0) palette = paletteFromValue(lower.get('extruder_colour') ?? lower.get('extruder_color'));
    }
  } catch {
    palette = [];
  }
  return { patch, palette };
}

/** PrusaSlicer `Slic3r_PE.config`: commented INI lines like "; key = value". */
function readPrusaSettings(text: string): { patch: Partial<PrintSettings>; palette: string[] } {
  const lines = text.split(/\r?\n/).map((line) => line.trim().replace(/^;\s*/, ''));
  const patch = cleanProfilePatch(lines.join('\n'));
  const map = new Map<string, string>();
  for (const line of lines) {
    if (!line || line.startsWith('[')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    if (key && !map.has(key)) map.set(key, line.slice(eq + 1).trim());
  }
  let palette = paletteFromValue(map.get('extruder_colour') ?? map.get('extruder_color') ?? '');
  if (palette.length === 0) palette = paletteFromValue(map.get('filament_colour') ?? map.get('filament_color') ?? '');
  return { patch, palette };
}

function settingsFromMeta(meta: MetaMap): Partial<ObjectSettings> {
  const out: Partial<ObjectSettings> = {};
  const intOf = (v: string | undefined): number | null => {
    if (v === undefined) return null;
    const m = /-?\d+(?:\.\d+)?/.exec(v);
    if (!m) return null;
    const n = Number(m[0]);
    return Number.isFinite(n) ? Math.round(n) : null;
  };
  const per = intOf(meta.perimeters ?? meta.wall_loops);
  if (per !== null) out.perimeters = Math.min(20, Math.max(0, per));
  const top = intOf(meta.top_solid_layers ?? meta.top_shell_layers);
  if (top !== null) out.topLayers = Math.min(50, Math.max(0, top));
  const bottom = intOf(meta.bottom_solid_layers ?? meta.bottom_shell_layers);
  if (bottom !== null) out.bottomLayers = Math.min(50, Math.max(0, bottom));
  const density = intOf(meta.fill_density ?? meta.sparse_infill_density);
  if (density !== null) out.infillDensity = Math.min(100, Math.max(0, density));
  const pattern = (meta.fill_pattern ?? meta.sparse_infill_pattern ?? '').trim().toLowerCase();
  if (pattern === 'grid') out.infillPattern = 'grid';
  else if (pattern === 'line' || pattern === 'lines' || pattern === 'rectilinear') out.infillPattern = 'lines';
  else if (pattern === 'concentric') out.infillPattern = 'concentric';
  else if (pattern === 'gyroid') out.infillPattern = 'gyroid';
  else if (pattern === 'cubic') out.infillPattern = 'cubic';
  else if (pattern === 'adaptivecubic' || pattern === 'adaptive cubic' || pattern === 'adaptive_cubic') out.infillPattern = 'adaptivecubic';
  else if (pattern === 'honeycomb') out.infillPattern = 'honeycomb';
  else if (pattern === 'triangles') out.infillPattern = 'triangles';
  else if (pattern === 'tri-hexagon' || pattern === 'trihexagon' || pattern === 'tri_hexagon') out.infillPattern = 'trihexagon';
  else if (pattern === 'lightning') out.infillPattern = 'lightning';
  return out;
}

// ---------------------------------------------------------------------------
// Flatten placed objects into triangles
// ---------------------------------------------------------------------------

interface FlatTriangles {
  coords: number[];
  srcTri: number[];
  part: string[];
  paint: (string | undefined)[];
  support: (string | undefined)[];
  color: (string | null)[];
}

/** Support paint state from a triangle paint string: 1 or 4 = enforcer, 2 or 8 = blocker. */
export function decodeSupportState(value: string): 'enforce' | 'block' | null {
  const state = decodePaintState(value);
  if (state === 1) return 'enforce';
  if (state === 2) return 'block';
  return null;
}

function addMesh(file: RawModel, object: RawObjectDef, xf: Affine, out: FlatTriangles): void {
  const mesh = object.mesh;
  if (!mesh) return;
  const v = mesh.vertices;
  // Coordinates and transform translations are both in the model unit.
  const scale = file.unitScale;
  const p: [number, number, number] = [0, 0, 0];
  for (let t = 0; t + 2 < mesh.tris.length; t += 3) {
    // Paint, material colors and PrusaSlicer volume ranges use the triangle index in the file.
    const origTri = mesh.triIds[t / 3] ?? t / 3;
    for (let k = 0; k < 3; k++) {
      const vi = mesh.tris[t + k] * 3;
      applyPoint(xf, v[vi], v[vi + 1], v[vi + 2], p);
      out.coords.push(p[0] * scale, p[1] * scale, p[2] * scale);
    }
    out.srcTri.push(origTri);
    out.part.push(object.id);
    out.paint.push(mesh.paint?.get(origTri));
    out.support.push(mesh.support?.get(origTri));
    out.color.push(mesh.colors ? (mesh.colors[origTri] ?? mesh.color) : mesh.color);
  }
}

function flattenItem(
  main: RawModel,
  item: { objectid: string; path?: string; transform?: Affine },
  load: (path: string) => RawModel | null,
  out: FlatTriangles,
): RawObjectDef | null {
  const file = item.path ? (load(item.path) ?? main) : main;
  const top = file.objects.get(item.objectid);
  if (!top) return null;
  const base = item.transform ?? IDENTITY;
  const visit = (f: RawModel, object: RawObjectDef, xf: Affine, depth: number): void => {
    if (depth > 8) return;
    if (object.mesh) {
      addMesh(f, object, xf, out);
      return;
    }
    for (const c of object.components ?? []) {
      const childFile = c.path ? load(c.path) : f;
      if (!childFile) continue;
      const child = childFile.objects.get(c.objectid);
      if (!child) continue;
      visit(childFile, child, compose(xf, c.transform ?? IDENTITY), depth + 1);
    }
  };
  visit(file, top, base, 0);
  return top;
}

// ---------------------------------------------------------------------------
// Main parser
// ---------------------------------------------------------------------------

function resolveEntryPath(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
}

/** Find the main model file from the package relationships, or use the default name. */
function findMainModel(files: Record<string, Uint8Array>, readText: (p: string) => string | null): string {
  const rels = readText('_rels/.rels');
  if (rels) {
    for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
      const a = parseAttrs(m[0]);
      if ((a.Type ?? '').includes('3dmodel') && a.Target) {
        const target = resolveEntryPath(a.Target);
        if (Object.keys(files).some((k) => resolveEntryPath(k).toLowerCase() === target.toLowerCase())) return target;
      }
    }
  }
  return '3D/3dmodel.model';
}

type ColorOfExtruder = (raw: string | number | undefined, base: string) => string;

/**
 * Read a 3MF file. Throws a clear error when the file is not a usable 3MF archive.
 * `fileName` gives the fallback object and plate names.
 */
export function parse3mf(data: Uint8Array, fileName = 'model.3mf'): ThreeMfImport {
  if (!data || data.length < 4) throw new Error('This file is not a valid 3MF archive.');
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(data);
  } catch {
    throw new Error('This file is not a valid 3MF archive.');
  }
  const keyByLower = new Map<string, string>();
  for (const name of Object.keys(files)) keyByLower.set(resolveEntryPath(name).toLowerCase(), name);
  const readText = (path: string): string | null => {
    const key = keyByLower.get(resolveEntryPath(path).toLowerCase());
    if (!key) return null;
    try {
      return new TextDecoder().decode(files[key]);
    } catch {
      return null;
    }
  };

  const mainPath = findMainModel(files, readText);
  const mainText = readText(mainPath);
  if (!mainText) throw new Error('The 3MF file has no 3D model.');
  const main = parseModelXml(mainPath, mainText);

  const modelCache = new Map<string, RawModel>([[resolveEntryPath(mainPath).toLowerCase(), main]]);
  const loadModel = (rawPath: string): RawModel | null => {
    const path = resolveEntryPath(rawPath);
    const key = keyByLower.get(path.toLowerCase());
    if (!key) return null;
    const cacheKey = resolveEntryPath(key).toLowerCase();
    const cached = modelCache.get(cacheKey);
    if (cached) return cached;
    let text: string;
    try {
      text = new TextDecoder().decode(files[key]);
    } catch {
      return null;
    }
    const parsed = parseModelXml(key, text);
    modelCache.set(cacheKey, parsed);
    return parsed;
  };

  const orcaText = readText('Metadata/model_settings.config');
  const prusaText = readText('Metadata/Slic3r_PE_model.config');
  const prusaConfigText = readText('Metadata/Slic3r_PE.config');
  const projectText = readText('Metadata/project_settings.config');
  const orca = orcaText ? parseOrcaModelSettings(orcaText) : null;
  const prusa = prusaText ? parsePrusaModelSettings(prusaText) : null;

  let settings: Partial<PrintSettings> = {};
  let palette: string[] = [];
  if (projectText) {
    const r = readOrcaSettings(projectText);
    settings = r.patch;
    palette = r.palette;
  } else if (prusaConfigText) {
    const r = readPrusaSettings(prusaConfigText);
    settings = r.patch;
    palette = r.palette;
  }
  const isProject = !!(orca || prusa || prusaConfigText || projectText);
  const appLower = main.application.toLowerCase();
  const source: ThreeMfImport['source'] = prusa
    ? 'prusaslicer'
    : orca
      ? appLower.includes('bambu')
        ? 'bambu'
        : 'orca'
      : isProject && appLower.includes('prusa')
        ? 'prusaslicer'
        : isProject
          ? 'orca'
          : '3mf';

  // Plates (OrcaSlicer / Bambu Studio). Objects not on a plate go to the first plate.
  let plates: ThreeMfPlate[] = [{ name: 'Plate 1' }];
  const platesOfObject = new Map<string, number[]>();
  const plateByInstance = new Map<string, number>();
  if (orca && orca.plates.length > 0) {
    plates = orca.plates.map((p, i) => ({ name: p.name.trim() || `Plate ${i + 1}` }));
    orca.plates.forEach((p, index) => {
      for (const inst of p.instances) {
        // Keep duplicates: one object can sit on the same plate more than once.
        const list = platesOfObject.get(inst.objectId) ?? [];
        list.push(index);
        platesOfObject.set(inst.objectId, list);
        if (inst.instanceId !== undefined) plateByInstance.set(`${inst.objectId}#${inst.instanceId}`, index);
      }
    });
  }
  // In the shared 3MF scene, plates sit on a grid with a gap of 1/5 of the bed size.
  const plateCount = Math.max(1, plates.length);
  const bedX = settings.bedX ?? DEFAULT_SETTINGS.bedX;
  const bedY = settings.bedY ?? DEFAULT_SETTINGS.bedY;
  const cols = Math.max(1, Math.ceil(Math.sqrt(plateCount)));
  const plateOrigin = (plate: number): [number, number] => {
    if (plate <= 0) return [0, 0];
    return [(plate % cols) * bedX * 1.2, -Math.floor(plate / cols) * bedY * 1.2];
  };

  const colorForExtruder: ColorOfExtruder = (raw, base) => {
    if (raw === undefined) return base;
    const n = Math.round(Number(raw));
    if (!Number.isFinite(n) || n < 1) return base;
    if (palette.length) return palette[n - 1] ?? palette[palette.length - 1] ?? base;
    return FALLBACK_COLORS[(n - 1) % FALLBACK_COLORS.length];
  };
  const paletteBase = (): string => palette[0] ?? FALLBACK_COLORS[0];

  const items = main.items.length
    ? main.items
    : [...main.objects.values()]
        .filter((o) => o.mesh || (o.components && o.components.length > 0))
        .map((o) => ({ objectid: o.id, transform: IDENTITY as Affine }));

  const stem = fileName.replace(/^.*[\\/]/, '').replace(/\.3mf$/i, '') || 'Object';
  const instances = new Map<string, number>();
  const objects: ThreeMfObject[] = [];

  /** Keep only the triangles in `keep`, take the plate offset out, and split painted triangles by color. */
  const buildObject = (
    flat: FlatTriangles,
    keep: number[],
    colors: string[],
    base: string,
    plate: number,
    meta: { name: string; settings: Partial<ObjectSettings>; role?: 'negative' | 'modifier'; hostKey?: string },
  ): void => {
    const [ox, oy] = plateOrigin(plate);
    const positions = new Float32Array(keep.length * 9);
    const paintGroups = new Map<string, number[]>();
    const supportGroups = new Map<'enforce' | 'block', number[]>();
    for (let j = 0; j < keep.length; j++) {
      const k = keep[j];
      const src = k * 9;
      const dst = j * 9;
      for (let n = 0; n < 9; n += 3) {
        positions[dst + n] = flat.coords[src + n] - ox;
        positions[dst + n + 1] = flat.coords[src + n + 1] - oy;
        positions[dst + n + 2] = flat.coords[src + n + 2];
      }
      const triColor = colors[j] ?? base;
      if (triColor !== base) {
        let list = paintGroups.get(triColor);
        if (!list) {
          list = [];
          paintGroups.set(triColor, list);
        }
        for (let n = 0; n < 9; n++) list.push(positions[dst + n]);
      }
      const supportMode = decodeSupportState(flat.support[k] ?? '');
      if (supportMode) {
        let list = supportGroups.get(supportMode);
        if (!list) {
          list = [];
          supportGroups.set(supportMode, list);
        }
        for (let n = 0; n < 9; n++) list.push(positions[dst + n]);
      }
    }
    objects.push({
      name: meta.name,
      color: base,
      positions,
      paint: [...paintGroups].map(([color, list]) => ({ color, positions: Float32Array.from(list) })),
      supportPaint: [...supportGroups].map(([mode, list]) => ({ mode, positions: Float32Array.from(list) })),
      ...(Object.keys(meta.settings).length ? { settings: meta.settings } : {}),
      plate,
      ...(meta.role ? { role: meta.role } : {}),
      ...(meta.hostKey ? { hostKey: meta.hostKey } : {}),
    });
  };

  for (const item of items) {
    instances.set(item.objectid, (instances.get(item.objectid) ?? 0) + 1);
    const instanceIndex = (instances.get(item.objectid) ?? 1) - 1;
    const flat: FlatTriangles = { coords: [], srcTri: [], part: [], paint: [], support: [], color: [] };
    const top = flattenItem(main, item, (p) => loadModel(p), flat);
    if (!top) continue;
    const count = flat.srcTri.length;
    if (count === 0) continue;

    // Which plate this instance sits on. Match the instance id first, then fall back to build order.
    let plate = 0;
    if (orca && plates.length > 1) {
      const byInstance = plateByInstance.get(`${item.objectid}#${instanceIndex}`);
      if (byInstance !== undefined) plate = byInstance;
      else {
        const list = platesOfObject.get(item.objectid);
        if (list && list.length) plate = list[Math.min(instanceIndex, list.length - 1)];
      }
    }

    const keep: number[] = [];
    const colors: string[] = [];
    let name = top.name.trim() || stem;
    let objSettings: Partial<ObjectSettings> = {};
    let base: string;
    let hostKey: string | undefined;

    if (orca) {
      hostKey = `orca:${item.objectid}:${plate}`;
      const objMeta = orca.objects.get(item.objectid);
      const meta = objMeta?.meta ?? {};
      name = (meta.name ?? '').trim() || name;
      objSettings = settingsFromMeta(meta);
      base = '';
      let firstPartSettings: Partial<ObjectSettings> | null = null;
      for (let k = 0; k < count; k++) {
        const part = objMeta?.parts.get(flat.part[k]);
        if ((part?.subtype ?? 'normal_part') !== 'normal_part') continue;
        const ext = part?.meta.extruder ?? meta.extruder;
        // A slicer project names the extruder; an exported 3MF carries the color as a mesh material.
        if (ext !== undefined) base = colorForExtruder(ext, paletteBase());
        firstPartSettings = part ? settingsFromMeta(part.meta) : null;
        break;
      }
      if (!base) {
        // No extruder metadata: the most common triangle color is the object color.
        const counts = new Map<string, number>();
        for (let k = 0; k < count; k++) {
          const part = objMeta?.parts.get(flat.part[k]);
          if ((part?.subtype ?? 'normal_part') !== 'normal_part') continue;
          const c = flat.color[k];
          if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
        }
        let bestCount = 0;
        for (const [c, n] of counts) {
          if (n > bestCount) {
            base = c;
            bestCount = n;
          }
        }
        if (!base) base = colorForExtruder(meta.extruder, paletteBase());
      }
      if (firstPartSettings) objSettings = { ...firstPartSettings, ...objSettings };
      for (let k = 0; k < count; k++) {
        const part = objMeta?.parts.get(flat.part[k]);
        if ((part?.subtype ?? 'normal_part') !== 'normal_part') continue;
        const ext = part?.meta.extruder ?? meta.extruder;
        const partColor = ext !== undefined ? colorForExtruder(ext, base) : (flat.color[k] ?? base);
        const state = decodePaintState(flat.paint[k] ?? '');
        keep.push(k);
        // A mesh material color is exact; the paint extruder state is the fallback.
        colors.push(flat.color[k] ?? (state > 0 ? colorForExtruder(state, base) : partColor));
      }
      if (keep.length > 0) {
        const first = colors[0];
        if (!colors.some((c) => c === base) && colors.every((c) => c === first)) base = first;
      }
      if (objMeta) {
        const byRole = new Map<
          string,
          { role: 'negative' | 'modifier'; keep: number[]; colors: string[]; settings: Partial<ObjectSettings> }
        >();
        for (let k = 0; k < count; k++) {
          const part = objMeta.parts.get(flat.part[k]);
          const sub = (part?.subtype ?? 'normal_part').toLowerCase();
          if (sub === 'normal_part') continue;
          const role = sub.includes('neg') ? 'negative' : sub.includes('modif') ? 'modifier' : null;
          if (!role) continue;
          const key = `${role}:${sub}`;
          let g = byRole.get(key);
          if (!g) {
            g = { role, keep: [], colors: [], settings: {} };
            byRole.set(key, g);
          }
          const ext = part?.meta.extruder;
          const c = ext !== undefined ? colorForExtruder(ext, base) : (flat.color[k] ?? base);
          const state = decodePaintState(flat.paint[k] ?? '');
          g.keep.push(k);
          g.colors.push(flat.color[k] ?? (state > 0 ? colorForExtruder(state, base) : c));
          if (role === 'modifier') g.settings = { ...g.settings, ...settingsFromMeta(part?.meta ?? {}) };
        }
        for (const g of byRole.values()) {
          buildObject(flat, g.keep, g.colors, base, plate, {
            name: `${name} (${g.role})`,
            settings: g.role === 'modifier' ? { ...objSettings, ...g.settings } : {},
            role: g.role,
            hostKey,
          });
        }
      }
    } else if (prusa) {
      hostKey = `prusa:${item.objectid}:${plate}`;
      const prusaMeta = prusa.objects.get(item.objectid);
      const meta = prusaMeta?.meta ?? {};
      name = (meta.name ?? '').trim() || name;
      const volumes = prusaMeta?.volumes ?? [];
      const volumeAt = (srcIndex: number): PrusaVolumeMeta | null => {
        for (const v of volumes) if (srcIndex >= v.firstid && srcIndex <= v.lastid) return v;
        return null;
      };
      objSettings = settingsFromMeta(meta);
      base = '';
      let firstVolumeSettings: Partial<ObjectSettings> | null = null;
      for (let k = 0; k < count; k++) {
        const vol = volumeAt(flat.srcTri[k]);
        if (vol && vol.type !== 'ModelPart') continue;
        const ext = vol?.meta.extruder ?? meta.extruder;
        // A slicer project names the extruder; an exported 3MF carries the color as a mesh material.
        if (ext !== undefined) base = colorForExtruder(ext, paletteBase());
        firstVolumeSettings = vol ? settingsFromMeta(vol.meta) : null;
        break;
      }
      if (!base) {
        // No extruder metadata: the most common triangle color is the object color.
        const counts = new Map<string, number>();
        for (let k = 0; k < count; k++) {
          const vol = volumeAt(flat.srcTri[k]);
          if (vol && vol.type !== 'ModelPart') continue;
          const c = flat.color[k];
          if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
        }
        let bestCount = 0;
        for (const [c, n] of counts) {
          if (n > bestCount) {
            base = c;
            bestCount = n;
          }
        }
        if (!base) base = colorForExtruder(meta.extruder, paletteBase());
      }
      if (firstVolumeSettings) objSettings = { ...firstVolumeSettings, ...objSettings };
      for (let k = 0; k < count; k++) {
        const vol = volumeAt(flat.srcTri[k]);
        if (vol && vol.type !== 'ModelPart') continue;
        const ext = vol?.meta.extruder ?? meta.extruder;
        const volColor = ext !== undefined ? colorForExtruder(ext, base) : (flat.color[k] ?? base);
        const state = decodePaintState(flat.paint[k] ?? '');
        keep.push(k);
        // A mesh material color is exact; the paint extruder state is the fallback.
        colors.push(flat.color[k] ?? (state > 0 ? colorForExtruder(state, base) : volColor));
      }
      if (keep.length > 0) {
        const first = colors[0];
        if (!colors.some((c) => c === base) && colors.every((c) => c === first)) base = first;
      }
      const byRole = new Map<
        string,
        { role: 'negative' | 'modifier'; keep: number[]; colors: string[]; settings: Partial<ObjectSettings> }
      >();
      for (let k = 0; k < count; k++) {
        const vol = volumeAt(flat.srcTri[k]);
        if (!vol || vol.type === 'ModelPart') continue;
        const low = vol.type.toLowerCase();
        const role = low.includes('neg') ? 'negative' : low.includes('modif') ? 'modifier' : null;
        if (!role) continue;
        const key = `${role}:${low}`;
        let g = byRole.get(key);
        if (!g) {
          g = { role, keep: [], colors: [], settings: {} };
          byRole.set(key, g);
        }
        const ext = vol.meta.extruder ?? meta.extruder;
        const c = ext !== undefined ? colorForExtruder(ext, base) : (flat.color[k] ?? base);
        const state = decodePaintState(flat.paint[k] ?? '');
        g.keep.push(k);
        g.colors.push(flat.color[k] ?? (state > 0 ? colorForExtruder(state, base) : c));
        if (role === 'modifier') g.settings = { ...g.settings, ...settingsFromMeta(vol.meta) };
      }
      for (const g of byRole.values()) {
        buildObject(flat, g.keep, g.colors, base, plate, {
          name: `${name} (${g.role})`,
          settings: g.role === 'modifier' ? { ...objSettings, ...g.settings } : {},
          role: g.role,
          hostKey,
        });
      }
    } else {
      // Plain 3MF: use the material colors in the file.
      const counts = new Map<string, number>();
      for (let k = 0; k < count; k++) {
        const c = flat.color[k];
        if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
      }
      base = top.mesh?.color ?? '';
      let bestCount = 0;
      for (const [c, n] of counts) {
        if (n > bestCount) {
          base = c;
          bestCount = n;
        }
      }
      if (!base) base = FALLBACK_COLORS[objects.length % FALLBACK_COLORS.length];
      for (let k = 0; k < count; k++) {
        const state = decodePaintState(flat.paint[k] ?? '');
        keep.push(k);
        colors.push(state > 0 ? colorForExtruder(state, base) : (flat.color[k] ?? base));
      }
    }

    if (keep.length > 0) buildObject(flat, keep, colors, base, plate, { name, settings: objSettings, ...(hostKey ? { hostKey } : {}) });
  }

  if (objects.length === 0) throw new Error('The 3MF file has no models to import.');
  return {
    kind: isProject ? 'project' : 'model',
    source,
    application: main.application,
    plates: isProject ? plates : [{ name: 'Plate 1' }],
    objects,
    settings,
  };
}
