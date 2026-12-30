// Build a 3MF plate file for OrcaSlicer / PrusaSlicer with per-object settings and support blockers.
// PrusaSlicer reads Metadata/Slic3r_PE_model.config; OrcaSlicer reads Metadata/model_settings.config.
// Object and paint colors are written as 3MF base materials (one material per triangle color).
import type { ExternalEngine, HeightRange, InfillPattern, ObjectSettings, PrintSettings } from '../src/core/types';
import { objectSettingsFrom } from '../src/core/types';
import { joinEqualCorners } from '../src/core/meshIndex';
import { stlToPositions } from '../src/core/stl';
import type { MeshBytes } from '../src/shared/api';
import { normalizeHex, triangleKey, type PaintTriangles, type SupportPaintGroup, type SupportPaintMode } from '../src/core/paint';
import { GrowingText } from './growing-text';
import { buildZip } from './zip';

export interface MfObject {
  name: string;
  stl: MeshBytes;
  settings?: Partial<ObjectSettings>;
  /** Object base color (#rrggbb). */
  color?: string;
  /** Painted world-space triangles, each group with its own color (same space as the STL). */
  paint?: PaintTriangles[];
  /** Support enforcer and blocker paint in the same space as the STL. */
  supportPaint?: SupportPaintGroup[];
  /** Painted seam and fuzzy skin triangles in the same space as the STL (OrcaSlicer only). */
  seamPaint?: Float32Array;
  fuzzyPaint?: Float32Array;
  /** Parts cut away from this object, or that change its settings where they overlap (OrcaSlicer only). */
  parts?: MfPart[];
  heightRanges?: HeightRange[];
  /** Layer heights along Z as z, height, z, height, ... (OrcaSlicer only). */
  layerProfile?: number[];
}

export interface MfPart {
  kind: 'negative' | 'modifier';
  name: string;
  stl: MeshBytes;
  settings?: Partial<ObjectSettings>;
}

export interface MfInput {
  /** Bed corner of the printer profile; objects move by it (OrcaSlicer only). */
  origin?: [number, number];
  engine: ExternalEngine;
  objects: MfObject[];
  blockers: MeshBytes[];
  settings: PrintSettings;
}

const PATTERN: Record<InfillPattern, string> = {
  lines: 'line',
  grid: 'grid',
  concentric: 'concentric',
  gyroid: 'gyroid',
  cubic: 'cubic',
  adaptivecubic: 'adaptivecubic',
  honeycomb: 'honeycomb',
  triangles: 'triangles',
  trihexagon: 'tri-hexagon',
  lightning: 'lightning',
};

/** Settings that differ from the plate settings, as option key -> text value for the given engine. */
export function objectOverride(
  engine: ExternalEngine,
  obj: Partial<ObjectSettings> | undefined,
  plate: PrintSettings,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!obj) return out;
  const base = objectSettingsFrom(plate);
  const keys =
    engine === 'orca'
      ? {
          perimeters: 'wall_loops',
          topLayers: 'top_shell_layers',
          bottomLayers: 'bottom_shell_layers',
          infillDensity: 'sparse_infill_density',
          infillPattern: 'sparse_infill_pattern',
        }
      : {
          perimeters: 'perimeters',
          topLayers: 'top_solid_layers',
          bottomLayers: 'bottom_solid_layers',
          infillDensity: 'fill_density',
          infillPattern: 'fill_pattern',
        };
  for (const field of ['perimeters', 'topLayers', 'bottomLayers'] as const) {
    const v = obj[field];
    if (v !== undefined && Math.round(v) !== Math.round(base[field])) out[keys[field]] = String(Math.round(v));
  }
  if (obj.infillDensity !== undefined && Math.round(obj.infillDensity) !== Math.round(base.infillDensity)) {
    out[keys.infillDensity] = `${Math.round(obj.infillDensity)}%`;
  }
  if (obj.infillPattern !== undefined && obj.infillPattern !== base.infillPattern) {
    out[keys.infillPattern] = PATTERN[obj.infillPattern];
  }
  return out;
}

/** Colors of the plate in tool order: each object base color, then its paint colors. */
export function plateColors(objects: MfObject[]): string[] {
  return planColors(objects).colors;
}

/** True when the plate needs a 3MF to carry settings, blockers or colors to the external slicer. */
export function needsPlate3mf(objects: MfObject[], blockers: MeshBytes[], settings: PrintSettings): boolean {
  if (blockers.length > 0) return true;
  if (
    objects.some((o) => o.seamPaint?.length || o.fuzzyPaint?.length || o.parts?.length || o.heightRanges?.length || o.layerProfile?.length)
  )
    return true;
  if (planColors(objects).colors.length > 1) return true;
  // Support paint only reaches the external slicer in a 3MF plate file.
  if (objects.some((o) => o.supportPaint?.some((g) => g.positions.length >= 9))) return true;
  return objects.some((o) => Object.keys(objectOverride('prusaslicer', o.settings, settings)).length > 0);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const num = (n: number) => {
  const v = Math.round(n * 10000) / 10000;
  return Object.is(v, -0) ? '0' : String(v);
};
const IDENTITY = '1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1';
const IDENTITY12 = '1 0 0 0 1 0 0 0 1 0 0 0';

/** Shortest text that reads back as the same 32-bit number, so equal corners stay equal. */
const coord = (n: number) => String(Number(n.toPrecision(9)) || 0);

interface Corners {
  /** Different corners in the order the triangles use them, 3 numbers each. */
  verts: Float32Array;
  /** Three corner numbers per triangle. */
  index: Uint32Array;
}

/**
 * Corners and triangles of a mesh. Triangles must share corners: the slicers do not join them, and a mesh of
 * loose triangles loses layers.
 */
export function sharedCorners(mesh: MeshBytes): Corners {
  if (mesh instanceof Uint8Array) {
    const { verts, ids } = joinEqualCorners(stlToPositions(mesh));
    return { verts, index: ids };
  }
  const { verts: places, ids } = joinEqualCorners(mesh.positions);
  const numbers = new Int32Array(places.length / 3).fill(-1);
  const verts = new Float32Array(places.length);
  const index = new Uint32Array(mesh.indices.length);
  let used = 0;
  for (let i = 0; i < index.length; i++) {
    const at = ids[mesh.indices[i]];
    if (numbers[at] < 0) {
      numbers[at] = used;
      for (let k = 0; k < 3; k++) verts[used * 3 + k] = places[at * 3 + k];
      used++;
    }
    index[i] = numbers[at];
  }
  return { verts: verts.subarray(0, used * 3), index };
}

/** One mesh after the other. */
function joinMeshes(meshes: Corners[]): Corners {
  if (meshes.length === 1) return meshes[0];
  const count = meshes.reduce((n, m) => n + m.index.length, 0);
  const soup = new Float32Array(count * 3);
  let o = 0;
  for (const { verts, index } of meshes) for (const v of index) for (let k = 0; k < 3; k++) soup[o++] = verts[v * 3 + k];
  const { verts, ids } = joinEqualCorners(soup);
  return { verts, index: ids };
}

/** The nine numbers of triangle t. */
function triangleAt({ verts, index }: Corners, t: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) out.push(verts[index[t * 3 + k] * 3 + c]);
  return out;
}

function addVertices(M: GrowingText, verts: Float32Array): void {
  M.line('    <vertices>');
  for (let i = 0; i < verts.length; i += 3) {
    M.ascii(`     <vertex x="${coord(verts[i])}" y="${coord(verts[i + 1])}" z="${coord(verts[i + 2])}"/>\n`);
  }
  M.line('    </vertices>');
}

interface ObjectColor {
  base: string | null;
  /** Material index of the base color in the plate color table. */
  baseIndex: number;
  /** Painted triangles: triangleKey -> material index. */
  paint: Map<string, number>;
}

interface ColorPlan {
  /** Material colors in first-seen order (lower-case #rrggbb). Index i is tool i + 1. */
  colors: string[];
  objects: ObjectColor[];
}

/**
 * Paint tree leaf for one extruder state (1-based: 1 = first filament, 2 = second, ...),
 * in the Bambu/Orca/Prusa `paint_color` hex format. Nibbles are stored low first
 * (the slicers read the string from right to left).
 */
export function encodePaintState(state: number): string {
  const s = Math.max(1, Math.round(state));
  let digits: number[];
  if (s <= 2) digits = [s << 2];
  else if (s <= 16) digits = [0xc, s - 3];
  else {
    const v = s - 17;
    digits = [0xc, 0xe, v & 0xf, (v >> 4) & 0xf];
  }
  return digits
    .map((d) => d.toString(16))
    .reverse()
    .join('');
}

/** Collect the base and paint colors of all objects, matched to mesh triangles by coordinates. */
function planColors(objects: MfObject[]): ColorPlan {
  const colors: string[] = [];
  const indexOf = (hex: string): number => {
    const i = colors.indexOf(hex);
    if (i >= 0) return i;
    colors.push(hex);
    return colors.length - 1;
  };
  const plans = objects.map((o): ObjectColor => {
    const base = normalizeHex(o.color);
    const paint = new Map<string, number>();
    if (!base) return { base: null, baseIndex: -1, paint };
    const baseIndex = indexOf(base);
    for (const g of o.paint ?? []) {
      const hex = normalizeHex(g.color);
      if (!hex || hex === base) continue;
      const idx = indexOf(hex);
      for (let i = 0; i + 8 < g.positions.length; i += 9) paint.set(triangleKey(g.positions, i), idx);
    }
    return { base, baseIndex, paint };
  });
  return { colors, objects: plans };
}

/** Support paint mode of each mesh triangle, matched to STL triangles by coordinates. */
function planSupport(objects: MfObject[]): Map<string, SupportPaintMode>[] {
  return objects.map((o) => {
    const map = new Map<string, SupportPaintMode>();
    for (const g of o.supportPaint ?? []) {
      if (g.mode !== 'enforce' && g.mode !== 'block') continue;
      for (let i = 0; i + 8 < g.positions.length; i += 9) map.set(triangleKey(g.positions, i), g.mode);
    }
    return map;
  });
}

/** Keys of painted triangles. */
function triangleSet(positions: Float32Array | undefined): Set<string> {
  const out = new Set<string>();
  if (positions) for (let i = 0; i + 8 < positions.length; i += 9) out.add(triangleKey(positions, i));
  return out;
}

/** Attribute name and value for one triangle's support paint, per slicer engine. */
function supportAttr(engine: 'orca' | 'prusaslicer', mode: SupportPaintMode): string {
  const value = encodePaintState(mode === 'enforce' ? 1 : 2);
  return engine === 'orca' ? ` paint_supports="${value}"` : ` slic3rpe:custom_supports="${value}"`;
}

/** 3MF base materials group with one entry per plate color. */
function materialsXml(plan: ColorPlan, id: number, indent: string): string[] {
  if (plan.colors.length === 0) return [];
  const L: string[] = [];
  L.push(`${indent}<basematerials id="${id}">`);
  plan.colors.forEach((hex, i) => {
    L.push(`${indent} <base name="Color ${i + 1}" displaycolor="#${hex.slice(1).toUpperCase()}"/>`);
  });
  L.push(`${indent}</basematerials>`);
  return L;
}

function addTriangles(
  M: GrowingText,
  mesh: Corners,
  color?: ObjectColor,
  materialId?: number,
  support?: Map<string, SupportPaintMode>,
  engine: 'orca' | 'prusaslicer' = 'orca',
  marks: { attr: string; keys: Set<string> }[] = [],
): void {
  M.line('    <triangles>');
  const { index } = mesh;
  const painted = (color?.paint.size ?? 0) > 0 || (support?.size ?? 0) > 0 || marks.some((m) => m.keys.size > 0);
  const extraOf = (key: string): string => {
    let extra = '';
    if (color && materialId !== undefined && color.baseIndex >= 0) {
      const own = color.paint.get(key);
      // Base material color, and the extruder for the triangle (tool index + 1).
      if (own !== undefined) extra += ` pid="${materialId}" pindex="${own}"`;
      const tool = (own ?? color.baseIndex) + 1;
      if (tool > 1) extra += ` paint_color="${encodePaintState(tool)}"`;
    }
    const mode = support?.get(key);
    if (mode) extra += supportAttr(engine, mode);
    for (const m of marks) if (m.keys.has(key)) extra += ` ${m.attr}="${encodePaintState(1)}"`;
    return extra;
  };
  const plain = extraOf('');
  for (let t = 0; t < index.length / 3; t++) {
    const extra = painted ? extraOf(triangleKey(triangleAt(mesh, t))) : plain;
    M.ascii('     <triangle v1="')
      .count(index[t * 3])
      .ascii('" v2="')
      .count(index[t * 3 + 1])
      .ascii('" v3="')
      .count(index[t * 3 + 2]);
    M.ascii(`"${extra}/>\n`);
  }
  M.line('    </triangles>');
}

const contentTypes = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
  ' <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
  ' <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>',
  ' <Default Extension="config" ContentType="text/xml"/>',
  '</Types>',
  '',
].join('\n');

const rels = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
  ' <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>',
  '</Relationships>',
  '',
].join('\n');

/** PrusaSlicer 3MF: one mesh per plate object (model part then blocker parts); volumes split by triangle range. */
function prusaFiles(input: MfInput): { model: Buffer; config: string } {
  const { objects, blockers, settings } = input;
  const meshes = objects.map((o) => sharedCorners(o.stl));
  const blockMeshes = blockers.map(sharedCorners);
  const colorPlan = planColors(objects);
  const supportPlan = planSupport(objects);
  const materialId = objects.length + 1;
  const M = new GrowingText();
  M.line('<?xml version="1.0" encoding="UTF-8"?>');
  M.line(
    '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06">',
  );
  M.line(' <metadata name="Application">MeshSlice</metadata>');
  M.line(' <resources>');
  for (const line of materialsXml(colorPlan, materialId, '  ')) M.line(line);
  const config: string[] = [];
  config.push('<?xml version="1.0" encoding="UTF-8"?>');
  config.push('<config>');
  objects.forEach((o, i) => {
    const parts = [meshes[i], ...blockMeshes];
    let triOffset = 0;
    const color = colorPlan.objects[i];
    const colorAttrs = color.base ? ` pid="${materialId}" pindex="${color.baseIndex}"` : '';
    M.line(`  <object id="${i + 1}" name="${esc(o.name)}" type="model"${colorAttrs}>`);
    M.line('   <mesh>');
    const mesh = joinMeshes(parts);
    addVertices(M, mesh.verts);
    addTriangles(M, mesh, color, materialId, supportPlan[i], 'prusaslicer');
    M.line('   </mesh>');
    M.line('  </object>');

    config.push(` <object id="${i + 1}">`);
    config.push(`  <metadata type="object" key="name" value="${esc(o.name)}"/>`);
    for (const [k, v] of Object.entries(objectOverride('prusaslicer', o.settings, settings))) {
      config.push(`  <metadata type="object" key="${k}" value="${esc(v)}"/>`);
    }
    const addVolume = (mesh: Corners, type: 'ModelPart' | 'SupportBlocker', name: string) => {
      const count = mesh.index.length / 3;
      config.push(`  <volume firstid="${triOffset}" lastid="${triOffset + count - 1}">`);
      config.push(`   <metadata type="volume" key="volume_type" value="${type}"/>`);
      config.push(`   <metadata type="volume" key="name" value="${esc(name)}"/>`);
      config.push(`   <metadata type="volume" key="matrix" value="${IDENTITY}"/>`);
      config.push('  </volume>');
      triOffset += count;
    };
    addVolume(parts[0], 'ModelPart', o.name);
    blockMeshes.forEach((b, k) => addVolume(b, 'SupportBlocker', `Support blocker ${k + 1}`));
    config.push(' </object>');
  });
  M.line(' </resources>');
  M.line(' <build>');
  objects.forEach((_, i) => M.line(`  <item objectid="${i + 1}"/>`));
  M.line(' </build>');
  M.line('</model>');
  config.push('</config>');
  return { model: M.done(), config: `${config.join('\n')}\n` };
}

/** OrcaSlicer 3MF: each part is its own mesh object; placed objects use components; parts carry the subtype. */
function orcaFiles(input: MfInput): { model: Buffer; config: string; ranges: string; layers: string } {
  const { objects, blockers, settings } = input;
  const colorPlan = planColors(objects);
  const supportPlan = planSupport(objects);
  const parts: {
    meshId: number;
    name: string;
    subtype: 'normal_part' | 'support_blocker' | 'negative_part' | 'modifier_part';
    settings?: Partial<ObjectSettings>;
    mesh: Corners;
    /** Index of the plate object that owns this part; the model part carries its colors. */
    owner: number | null;
  }[] = [];
  const blockMeshes = blockers.map(sharedCorners);
  const placed: { topId: number; name: string; objSettings: Partial<ObjectSettings> | undefined; meshIds: number[] }[] = [];
  let nextId = 1;
  objects.forEach((o, oi) => {
    const ids: number[] = [];
    parts.push({ meshId: nextId, name: o.name, subtype: 'normal_part', mesh: sharedCorners(o.stl), owner: oi });
    ids.push(nextId++);
    for (const p of o.parts ?? []) {
      parts.push({
        meshId: nextId,
        name: p.name,
        subtype: p.kind === 'negative' ? 'negative_part' : 'modifier_part',
        ...(p.kind === 'modifier' && p.settings ? { settings: p.settings } : {}),
        mesh: sharedCorners(p.stl),
        owner: null,
      });
      ids.push(nextId++);
    }
    blockMeshes.forEach((mesh, k) => {
      parts.push({ meshId: nextId, name: `Support blocker ${k + 1}`, subtype: 'support_blocker', mesh, owner: null });
      ids.push(nextId++);
    });
    placed.push({ topId: 0, name: o.name, objSettings: o.settings, meshIds: ids });
  });
  for (const p of placed) p.topId = nextId++;
  const materialId = nextId++;

  const M = new GrowingText();
  M.line('<?xml version="1.0" encoding="UTF-8"?>');
  M.line(
    '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">',
  );
  M.line(' <metadata name="Application">MeshSlice</metadata>');
  M.line(' <resources>');
  for (const line of materialsXml(colorPlan, materialId, '  ')) M.line(line);
  for (const part of parts) {
    const color = part.owner !== null ? colorPlan.objects[part.owner] : undefined;
    const colorAttrs = color?.base ? ` pid="${materialId}" pindex="${color.baseIndex}"` : '';
    M.line(`  <object id="${part.meshId}" type="model"${colorAttrs}>`);
    M.line('   <mesh>');
    const owner = part.owner !== null ? objects[part.owner] : null;
    addVertices(M, part.mesh.verts);
    addTriangles(M, part.mesh, color, materialId, part.owner !== null ? supportPlan[part.owner] : undefined, 'orca', [
      { attr: 'paint_seam', keys: triangleSet(owner?.seamPaint) },
      { attr: 'paint_fuzzy_skin', keys: triangleSet(owner?.fuzzyPaint) },
    ]);
    M.line('   </mesh>');
    M.line('  </object>');
  }
  for (const p of placed) {
    M.line(`  <object id="${p.topId}" type="model">`);
    M.line('   <components>');
    for (const id of p.meshIds) M.line(`    <component objectid="${id}" transform="${IDENTITY12}"/>`);
    M.line('   </components>');
    M.line('  </object>');
  }
  M.line(' </resources>');
  M.line(' <build>');
  const [ox, oy] = input.origin ?? [0, 0];
  const place = `1 0 0 0 1 0 0 0 1 ${num(ox)} ${num(oy)} 0`;
  for (const p of placed) M.line(`  <item objectid="${p.topId}" transform="${place}"/>`);
  M.line(' </build>');
  M.line('</model>');

  const C: string[] = [];
  C.push('<?xml version="1.0" encoding="UTF-8"?>');
  C.push('<config>');
  for (const p of placed) {
    C.push(` <object id="${p.topId}">`);
    C.push(`  <metadata key="name" value="${esc(p.name)}"/>`);
    for (const [k, v] of Object.entries(objectOverride('orca', p.objSettings, settings))) {
      C.push(`  <metadata key="${k}" value="${esc(v)}"/>`);
    }
    for (const id of p.meshIds) {
      const part = parts.find((x) => x.meshId === id)!;
      C.push(`  <part id="${id}" subtype="${part.subtype}">`);
      C.push(`   <metadata key="name" value="${esc(part.name)}"/>`);
      C.push(`   <metadata key="matrix" value="${IDENTITY}"/>`);
      for (const [k, v] of Object.entries(objectOverride('orca', part.settings, settings))) {
        C.push(`   <metadata key="${k}" value="${esc(v)}"/>`);
      }
      C.push('  </part>');
    }
    C.push(' </object>');
  }
  C.push(' <plate>');
  C.push('  <metadata key="plater_id" value="1"/>');
  C.push('  <metadata key="plater_name" value=""/>');
  for (const p of placed) {
    C.push('  <model_instance>');
    C.push(`   <metadata key="object_id" value="${p.topId}"/>`);
    C.push('   <metadata key="instance_id" value="0"/>');
    C.push(`   <metadata key="identify_id" value="${p.topId}"/>`);
    C.push('  </model_instance>');
  }
  C.push(' </plate>');
  C.push(' <assemble>');
  for (const p of placed) {
    C.push(`  <assemble_item object_id="${p.topId}" instance_id="0" transform="${place}" offset="0 0 0"/>`);
  }
  C.push(' </assemble>');
  C.push('</config>');

  // Object numbers in these two files count from 1 in plate order.
  const R: string[] = [];
  const layerLines: string[] = [];
  objects.forEach((o, i) => {
    if (o.heightRanges?.length) {
      R.push(` <object id="${i + 1}">`);
      for (const r of o.heightRanges) {
        R.push(`  <range min_z="${num(r.fromZ)}" max_z="${num(r.toZ)}">`);
        R.push(`   <option opt_key="layer_height">${num(r.layerHeight)}</option>`);
        R.push(`   <option opt_key="wall_loops">${Math.round(r.perimeters)}</option>`);
        R.push(`   <option opt_key="sparse_infill_density">${Math.round(r.infillDensity)}%</option>`);
        R.push(`   <option opt_key="sparse_infill_pattern">${PATTERN[r.infillPattern]}</option>`);
        R.push('  </range>');
      }
      R.push(' </object>');
    }
    if (o.layerProfile?.length) layerLines.push(`object_id=${i + 1}|${o.layerProfile.map((v) => v.toFixed(6)).join(';')}`);
  });
  return {
    model: M.done(),
    config: `${C.join('\n')}\n`,
    ranges: R.length ? ['<?xml version="1.0" encoding="utf-8"?>', '<objects>', ...R, '</objects>', ''].join('\n') : '',
    layers: layerLines.length ? `${layerLines.join('\n')}\n` : '',
  };
}

/** Build the 3MF file bytes for the plate. A fast file is larger; use it when a slicer reads it once. */
export function buildPlate3mf(input: MfInput, fast = false): Buffer {
  const files: { model: Buffer; config: string; ranges?: string; layers?: string } =
    input.engine === 'orca' ? orcaFiles(input) : prusaFiles(input);
  const configPath = input.engine === 'orca' ? 'Metadata/model_settings.config' : 'Metadata/Slic3r_PE_model.config';
  return buildZip(
    [
      { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
      { name: '_rels/.rels', data: Buffer.from(rels, 'utf8') },
      { name: '3D/3dmodel.model', data: files.model },
      { name: configPath, data: Buffer.from(files.config, 'utf8') },
      ...(files.ranges ? [{ name: 'Metadata/layer_config_ranges.xml', data: Buffer.from(files.ranges, 'utf8') }] : []),
      ...(files.layers ? [{ name: 'Metadata/layer_heights_profile.txt', data: Buffer.from(files.layers, 'utf8') }] : []),
    ],
    fast,
  );
}
