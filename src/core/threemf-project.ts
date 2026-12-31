// Read slicer project metadata and settings from a 3MF project file (OrcaSlicer, Bambu Studio, PrusaSlicer).
import { XMLParser } from 'fast-xml-parser';
import { parseProfileFile } from './profile';
import type { ObjectSettings, PrintSettings } from './types';
import { localName, normalizeColor } from './threemf-model';

const metaXml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseAttributeValue: false,
  parseTagValue: false,
  trimValues: true,
  ignoreDeclaration: true,
  isArray: (name) => ['object', 'part', 'plate', 'model_instance', 'metadata', 'volume', 'assemble_item'].includes(localName(name)),
});

export type MetaMap = Record<string, string>;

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

export interface OrcaObjectMeta {
  meta: MetaMap;
  parts: Map<string, { subtype: string; meta: MetaMap }>;
}

export interface OrcaModelSettings {
  objects: Map<string, OrcaObjectMeta>;
  plates: { name: string; instances: { objectId: string; instanceId?: string }[] }[];
}

export function parseOrcaModelSettings(text: string): OrcaModelSettings {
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

export interface PrusaVolumeMeta {
  firstid: number;
  lastid: number;
  type: string;
  meta: MetaMap;
}

export interface PrusaModelSettings {
  objects: Map<string, { meta: MetaMap; volumes: PrusaVolumeMeta[] }>;
}

export function parsePrusaModelSettings(text: string): PrusaModelSettings {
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
export function readOrcaSettings(text: string): { patch: Partial<PrintSettings>; palette: string[] } {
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
export function readPrusaSettings(text: string): { patch: Partial<PrintSettings>; palette: string[] } {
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

export function settingsFromMeta(meta: MetaMap): Partial<ObjectSettings> {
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
