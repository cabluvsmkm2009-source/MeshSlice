// Read 3MF files: plain 3MF models and slicer project files (OrcaSlicer, Bambu Studio, PrusaSlicer).
// A project file keeps its plates, object colors, painted triangles and slicer settings.
// The model XML reader is in threemf-model.ts and the slicer metadata reader is in threemf-project.ts.
import { unzipSync } from 'fflate';
import { DEFAULT_SETTINGS, type ObjectSettings, type PrintSettings } from './types';
import { flattenItem, IDENTITY, parseAttrs, parseModelXml, type Affine, type FlatTriangles, type RawModel } from './threemf-model';
import {
  parseOrcaModelSettings,
  parsePrusaModelSettings,
  readOrcaSettings,
  readPrusaSettings,
  settingsFromMeta,
  type MetaMap,
} from './threemf-project';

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

/** Support paint state from a triangle paint string: 1 or 4 = enforcer, 2 or 8 = blocker. */
export function decodeSupportState(value: string): 'enforce' | 'block' | null {
  const state = decodePaintState(value);
  if (state === 1) return 'enforce';
  if (state === 2) return 'block';
  return null;
}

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
/** What a slicer project says about the part that a triangle belongs to. */
interface PartInfo {
  /** Part of the printed model, not a negative volume, modifier or support part. */
  printed: boolean;
  /** Kind of part in lower case. */
  type: string;
  meta?: MetaMap;
}

interface ProjectParts {
  meta: MetaMap;
  partAt: (k: number) => PartInfo;
  /** Extruder of negative volumes and modifiers that name none themselves. */
  roleExtruder?: string;
}

function orcaParts(orca: ReturnType<typeof parseOrcaModelSettings>, objectId: string, flat: FlatTriangles): ProjectParts {
  const object = orca.objects.get(objectId);
  return {
    meta: object?.meta ?? {},
    partAt: (k) => {
      const part = object?.parts.get(flat.part[k]);
      const type = part?.subtype ?? 'normal_part';
      return { printed: type === 'normal_part', type: type.toLowerCase(), meta: part?.meta };
    },
  };
}

function prusaParts(prusa: ReturnType<typeof parsePrusaModelSettings>, objectId: string, flat: FlatTriangles): ProjectParts {
  const object = prusa.objects.get(objectId);
  const meta = object?.meta ?? {};
  const volumes = object?.volumes ?? [];
  return {
    meta,
    partAt: (k) => {
      const volume = volumes.find((v) => flat.srcTri[k] >= v.firstid && flat.srcTri[k] <= v.lastid);
      const type = volume?.type ?? 'ModelPart';
      return { printed: type === 'ModelPart', type: type.toLowerCase(), meta: volume?.meta };
    },
    roleExtruder: meta.extruder,
  };
}

/** The color that most of the given triangles have, or '' when they have none. */
function commonColor(colors: Iterable<string | null | undefined>): string {
  const counts = new Map<string, number>();
  for (const c of colors) if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
  let best = '';
  let bestCount = 0;
  for (const [c, n] of counts) {
    if (n > bestCount) {
      best = c;
      bestCount = n;
    }
  }
  return best;
}

/** Triangles of the printed model with their colors, the object color, and the object settings. */
function readParts(flat: FlatTriangles, meta: MetaMap, partAt: ProjectParts['partAt'], colorOf: ColorOfExtruder, paletteBase: string) {
  const keep: number[] = [];
  const parts: PartInfo[] = [];
  for (let k = 0; k < flat.srcTri.length; k++) {
    const part = partAt(k);
    if (!part.printed) continue;
    keep.push(k);
    parts.push(part);
  }
  // A slicer project names the extruder; an exported 3MF carries the color as a mesh material.
  const firstExtruder = parts.length ? (parts[0].meta?.extruder ?? meta.extruder) : undefined;
  let base = firstExtruder !== undefined ? colorOf(firstExtruder, paletteBase) : '';
  // No extruder metadata: the most common triangle color is the object color.
  if (!base) base = commonColor(keep.map((k) => flat.color[k])) || colorOf(meta.extruder, paletteBase);
  const colors = keep.map((k, i) => {
    const ext = parts[i].meta?.extruder ?? meta.extruder;
    const partColor = ext !== undefined ? colorOf(ext, base) : (flat.color[k] ?? base);
    const state = decodePaintState(flat.paint[k] ?? '');
    // A mesh material color is exact; the paint extruder state is the fallback.
    return flat.color[k] ?? (state > 0 ? colorOf(state, base) : partColor);
  });
  if (colors.length > 0 && colors.every((c) => c === colors[0])) base = colors[0];
  const settings = { ...(parts[0]?.meta ? settingsFromMeta(parts[0].meta) : {}), ...settingsFromMeta(meta) };
  return { keep, colors, base, settings };
}

/** Negative volumes and modifiers of an object, one group for each kind. */
function readRoles(
  flat: FlatTriangles,
  partAt: ProjectParts['partAt'],
  roleExtruder: string | undefined,
  colorOf: ColorOfExtruder,
  base: string,
) {
  const groups = new Map<string, { role: 'negative' | 'modifier'; keep: number[]; colors: string[]; settings: Partial<ObjectSettings> }>();
  for (let k = 0; k < flat.srcTri.length; k++) {
    const { printed, type, meta } = partAt(k);
    if (printed) continue;
    const role = type.includes('neg') ? 'negative' : type.includes('modif') ? 'modifier' : null;
    if (!role) continue;
    let g = groups.get(type);
    if (!g) {
      g = { role, keep: [], colors: [], settings: {} };
      groups.set(type, g);
    }
    const ext = meta?.extruder ?? roleExtruder;
    const c = ext !== undefined ? colorOf(ext, base) : (flat.color[k] ?? base);
    const state = decodePaintState(flat.paint[k] ?? '');
    g.keep.push(k);
    g.colors.push(flat.color[k] ?? (state > 0 ? colorOf(state, base) : c));
    if (role === 'modifier') g.settings = { ...g.settings, ...settingsFromMeta(meta ?? {}) };
  }
  return [...groups.values()];
}

/** The longest text the app can hold, so no single file can be larger. */
const MAX_ENTRY_BYTES = 2 ** 29;
const MAX_ARCHIVE_BYTES = 2 ** 30;

export function parse3mf(data: Uint8Array, fileName = 'model.3mf'): ThreeMfImport {
  if (!data || data.length < 4) throw new Error('This file is not a valid 3MF archive.');
  let files: Record<string, Uint8Array>;
  let total = 0;
  let tooLarge = false;
  try {
    // The unpacker takes the memory that the archive names for each file, and no more.
    files = unzipSync(data, {
      filter: ({ originalSize }) => {
        total += originalSize;
        tooLarge ||= originalSize > MAX_ENTRY_BYTES || total > MAX_ARCHIVE_BYTES;
        return !tooLarge;
      },
    });
  } catch {
    throw new Error('This file is not a valid 3MF archive.');
  }
  if (tooLarge) throw new Error('The 3MF file is too large to open.');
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
        if (list?.length) plate = list[Math.min(instanceIndex, list.length - 1)];
      }
    }

    const keep: number[] = [];
    const colors: string[] = [];
    let name = top.name.trim() || stem;
    let objSettings: Partial<ObjectSettings> = {};
    let base: string;
    let hostKey: string | undefined;

    if (orca || prusa) {
      hostKey = `${orca ? 'orca' : 'prusa'}:${item.objectid}:${plate}`;
      const { meta, partAt, roleExtruder } = orca ? orcaParts(orca, item.objectid, flat) : prusaParts(prusa!, item.objectid, flat);
      name = (meta.name ?? '').trim() || name;
      const read = readParts(flat, meta, partAt, colorForExtruder, paletteBase());
      base = read.base;
      objSettings = read.settings;
      keep.push(...read.keep);
      colors.push(...read.colors);
      for (const g of readRoles(flat, partAt, roleExtruder, colorForExtruder, base)) {
        buildObject(flat, g.keep, g.colors, base, plate, {
          name: `${name} (${g.role})`,
          settings: g.role === 'modifier' ? { ...objSettings, ...g.settings } : {},
          role: g.role,
          hostKey,
        });
      }
    } else {
      // Plain 3MF: use the material colors in the file.
      base = commonColor(flat.color) || (top.mesh?.color ?? '');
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
