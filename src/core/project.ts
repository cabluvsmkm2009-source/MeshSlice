import type { Manifold } from 'manifold-3d';
import { manifoldFromTriangles, manifoldsToBinarySTL, stlToPositions, trianglesToBinarySTL } from './stl';
import { isCadOp, isSketch, readCadPart } from './cadPart';
import {
  DEFAULT_SETTINGS,
  INFILL_PATTERN_IDS,
  OBJECT_SETTING_KEYS,
  isInfillPattern,
  objectSettingsFrom,
  type HeightRange,
  type LayerHeightBand,
  type ObjectSettings,
  type PrintSettings,
  type Vec3,
} from './types';

export interface ProjectObjectRecord {
  id: string;
  name: string;
  color: string;
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
  visible: boolean;
  /** Per-object settings; absent means the object uses the plate settings. */
  settings?: ObjectSettings;
  /** Height range modifiers of this object (heights above the bed). */
  heightRanges?: HeightRange[];
  /** True for a support blocker (not printed as a model). */
  blocker?: boolean;
  /** Negative volume: cuts material away from the models. */
  negative?: boolean;
  /** Modifier part: applies its settings to the part of a model it overlaps. */
  modifier?: boolean;
  /** Printed model that owns this negative or modifier part. */
  hostId?: string;
  /** Painted areas that use another color than the object (local geometry, base64 STL). */
  paint?: { color: string; stl: string }[];
  /** Support enforcer and blocker paint (local geometry, base64 STL). */
  supportPaint?: { mode: 'enforce' | 'block'; stl: string }[];
  /** Seam paint triangles (local geometry, base64 STL). */
  seamPaint?: string;
  /** Fuzzy skin paint triangles (local geometry, base64 STL). */
  fuzzyPaint?: string;
  /** Binary STL of the local geometry, base64 encoded. */
  stl: string;
  /** Box UV flag for OBJ export. */
  uv?: 'box';
  /** Base solid before the first direct edit (local frame), base64 STL. */
  baseStl?: string;
  /** Direct feature list (local frame). */
  features?: unknown[];
  /** Plate position when the features were last rebuilt. */
  featureOrigin?: Vec3;
  /** CAD history of this object. */
  cad?: unknown;
  /** True when the mesh is the shape that the CAD history makes. */
  cadCurrent?: true;
}

export interface ProjectPlateRecord {
  id: string;
  name: string;
  settings: PrintSettings;
  objects: ProjectObjectRecord[];
}

export interface ProjectFile {
  format: 'meshslice-project';
  version: 1 | 2 | 3;
  savedAt: string;
  settings: PrintSettings;
  objects: ProjectObjectRecord[];
  /** Name and id of the active plate. The active plate uses objects and settings above. */
  activePlate?: { id: string; name: string };
  /** Every plate other than the active one. */
  plates?: ProjectPlateRecord[];
  /** CAD sketch and operation of the panel. */
  sketch?: unknown;
  cadOp?: unknown;
  joints?: unknown[];
  configurations?: unknown[];
}

export interface ProjectObjectInput {
  id: string;
  name: string;
  color: string;
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
  visible: boolean;
  manifold: Manifold;
  settings?: ObjectSettings;
  heightRanges?: HeightRange[];
  blocker?: boolean;
  negative?: boolean;
  modifier?: boolean;
  /** Printed model that owns this negative or modifier part. */
  hostId?: string;
  /** Painted areas with their own color (local space triangles). */
  paint?: { color: string; positions: Float32Array }[];
  /** Support enforcer and blocker paint (local space triangles). */
  supportPaint?: { mode: 'enforce' | 'block'; positions: Float32Array }[];
  /** Seam paint (local space triangles). */
  seamPaint?: Float32Array;
  /** Fuzzy skin paint (local space triangles). */
  fuzzyPaint?: Float32Array;
  uv?: string;
  base?: Manifold;
  features?: unknown[];
  featureOrigin?: Vec3;
  cad?: unknown;
  /** The solid that the CAD history made. */
  cadSolid?: Manifold;
}

export type LoadedProjectObject = ProjectObjectInput;

export interface ProjectPlateInput {
  id: string;
  name: string;
  settings: PrintSettings;
  objects: ProjectObjectInput[];
}

export interface LoadedPlate {
  id: string;
  name: string;
  settings: PrintSettings;
  objects: LoadedProjectObject[];
}

export interface LoadedProject {
  objects: LoadedProjectObject[];
  settings: PrintSettings;
  activePlate?: { id: string; name: string };
  otherPlates: LoadedPlate[];
  sketch?: unknown;
  cadOp?: unknown;
  joints?: unknown[];
  configurations?: unknown[];
}

/** Optional data for a project with more than one plate. */
export interface ProjectExtra {
  activePlate?: { id: string; name: string };
  otherPlates?: ProjectPlateInput[];
  sketch?: unknown;
  cadOp?: unknown;
  joints?: unknown[];
  configurations?: unknown[];
}

const ENUM_SETTINGS: Partial<Record<keyof PrintSettings, readonly string[]>> = {
  infillPattern: INFILL_PATTERN_IDS,
  wallOrder: ['inner-first', 'outer-first'],
  seamPosition: ['aligned', 'nearest', 'random'],
  adhesion: ['skirt', 'brim', 'none'],
  supportStyle: ['organic', 'snug', 'normal', 'hybrid', 'grid', 'tree'],
  supportInterfacePattern: ['rectilinear', 'concentric', 'grid'],
  supportPlacement: ['everywhere', 'buildplate'],
  wallGenerator: ['classic', 'arachne'],
  printSequence: ['by-layer', 'by-object'],
  printerType: ['fdm', 'resin'],
  engine: ['builtin', 'orca', 'prusaslicer'],
  flavor: ['marlin', 'klipper', 'reprap'],
  bedMesh: ['off', 'load', 'probe'],
};

/** Take only known settings with the right type and allowed value; the rest use defaults. */
export function sanitizeSettings(raw: unknown): PrintSettings {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof PrintSettings)[]) {
    const def = DEFAULT_SETTINGS[key];
    const v = src[key];
    if (typeof v !== typeof def) continue;
    if (typeof v === 'number' && !Number.isFinite(v)) continue;
    const allowed = ENUM_SETTINGS[key];
    if (allowed && !allowed.includes(v as string)) continue;
    out[key] = v;
  }
  const s = out as unknown as PrintSettings;
  // Variable layer height bands are a list, so they are read field by field. A band cannot be
  // thicker than the layer height.
  const layerCap = Math.max(0.02, s.layerHeight);
  s.layerHeightBands = sanitizeBands(src.layerHeightBands).map((b) => ({
    ...b,
    layerHeight: Math.min(layerCap, b.layerHeight),
  }));
  // Adaptive layers cannot be thinner than the layer height.
  if (s.minLayerHeight > s.layerHeight) s.minLayerHeight = Math.max(0.02, s.layerHeight);
  s.fuzzySkinThickness = Math.max(0.01, Math.min(5, s.fuzzySkinThickness));
  s.fuzzySkinPointDist = Math.max(0.1, Math.min(10, s.fuzzySkinPointDist));
  s.printerName = String(s.printerName ?? '').trim().slice(0, 80);
  s.scarfLength = Math.max(0, Math.min(50, s.scarfLength));
  s.polyholeCompensation = Math.max(0, Math.min(1, s.polyholeCompensation));
  s.raftLayers = Math.max(2, Math.min(10, Math.round(s.raftLayers)));
  s.raftExpansion = Math.max(0, Math.min(20, s.raftExpansion));
  s.maxVolumetricSpeed = Math.max(0, Math.min(200, s.maxVolumetricSpeed));
  s.purgeLength = Math.max(0, Math.min(100, s.purgeLength));
  s.resinLayerHeight = Math.max(0.01, Math.min(0.5, s.resinLayerHeight));
  s.resinExposure = Math.max(0.1, Math.min(120, s.resinExposure));
  s.resinBaseLayers = Math.max(0, Math.min(50, Math.round(s.resinBaseLayers)));
  s.resinBaseExposure = Math.max(1, Math.min(300, s.resinBaseExposure));
  s.resinPixelSize = Math.max(0.005, Math.min(2, s.resinPixelSize));
  s.resinLiftDistance = Math.max(0, Math.min(50, s.resinLiftDistance));
  s.resinLiftSpeed = Math.max(1, Math.min(1000, s.resinLiftSpeed));
  s.resinRetractSpeed = Math.max(1, Math.min(1000, s.resinRetractSpeed));
  const toolList = (raw: unknown, lo: number, hi: number, fallback: number[]): number[] => {
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > 16) return fallback;
    const out: number[] = [];
    for (const v of raw) {
      if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
      out.push(Math.max(lo, Math.min(hi, v)));
    }
    return out;
  };
  s.extruderTemps = toolList(src.extruderTemps, 0, 450, []);
  s.extruderFlows = toolList(src.extruderFlows, 10, 300, []);
  s.extruderRetractions = toolList(src.extruderRetractions, 0, 20, []);
  return s;
}

/** Variable layer height bands from an untrusted value. Bad entries are skipped. */
function sanitizeBands(raw: unknown): LayerHeightBand[] {
  if (!Array.isArray(raw)) return [];
  const out: LayerHeightBand[] = [];
  for (const entry of raw.slice(0, 40)) {
    if (!entry || typeof entry !== 'object') continue;
    const b = entry as Record<string, unknown>;
    const fromZ = Number(b.fromZ);
    const toZ = Number(b.toZ);
    const layerHeight = Number(b.layerHeight);
    if (![fromZ, toZ, layerHeight].every(Number.isFinite)) continue;
    if (fromZ < 0 || toZ <= fromZ) continue;
    out.push({
      fromZ: Math.max(0, fromZ),
      toZ: Math.max(0.02, toZ),
      layerHeight: Math.max(0.02, layerHeight),
    });
  }
  return out;
}

/** Height range modifiers of one object from an untrusted value. Bad entries are skipped. */
export function sanitizeHeightRanges(raw: unknown): HeightRange[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: HeightRange[] = [];
  raw.slice(0, 40).forEach((entry, i) => {
    if (!entry || typeof entry !== 'object') return;
    const r = entry as Record<string, unknown>;
    const fromZ = Number(r.fromZ);
    const toZ = Number(r.toZ);
    const layerHeight = Number(r.layerHeight);
    const perimeters = Number(r.perimeters);
    const infillDensity = Number(r.infillDensity);
    if (![fromZ, toZ, layerHeight, perimeters, infillDensity].every(Number.isFinite)) return;
    if (fromZ < 0 || toZ <= fromZ) return;
    const pattern = isInfillPattern(r.infillPattern) ? r.infillPattern : ('grid' as const);
    out.push({
      id: typeof r.id === 'string' && r.id ? r.id : `hr_${i + 1}`,
      fromZ,
      toZ,
      layerHeight: Math.max(0.02, layerHeight),
      perimeters: Math.max(0, Math.round(perimeters)),
      infillDensity: Math.min(100, Math.max(0, infillDensity)),
      infillPattern: pattern,
    });
  });
  return out.length ? out : undefined;
}

/** Per-object settings from an untrusted value; missing or bad fields use the plate defaults. */
function sanitizeObjectSettings(raw: unknown): ObjectSettings | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const src = raw as Record<string, unknown>;
  const out: ObjectSettings = objectSettingsFrom(DEFAULT_SETTINGS);
  for (const key of OBJECT_SETTING_KEYS) {
    const v = src[key];
    if (key === 'infillPattern') {
      if (isInfillPattern(v)) out.infillPattern = v;
      continue;
    }
    if (typeof v === 'number' && Number.isFinite(v)) out[key] = Math.max(0, v);
  }
  return out;
}

/** A 3-number vector from an untrusted file value. Bad values use the fallback. */
function readVec3(value: unknown, fallback: Vec3): Vec3 {
  if (!Array.isArray(value) || value.length !== 3) return fallback;
  const v = value.map(Number);
  return v.every(Number.isFinite) ? (v as Vec3) : fallback;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  let binary: string;
  try {
    binary = atob(b64);
  } catch {
    throw new Error('The project file has damaged mesh data.');
  }
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function serializeObject(o: ProjectObjectInput): ProjectObjectRecord {
  return {
    id: o.id,
    name: o.name,
    color: o.color,
    position: o.position,
    rotation: o.rotation,
    scale: o.scale,
    visible: o.visible,
    ...(o.settings ? { settings: o.settings } : {}),
    ...(o.heightRanges && o.heightRanges.length ? { heightRanges: o.heightRanges } : {}),
    ...(o.blocker ? { blocker: true } : {}),
    ...(o.negative ? { negative: true } : {}),
    ...(o.modifier ? { modifier: true } : {}),
    ...(o.hostId ? { hostId: o.hostId } : {}),
    ...(o.seamPaint && o.seamPaint.length ? { seamPaint: bytesToBase64(trianglesToBinarySTL(o.seamPaint)) } : {}),
    ...(o.fuzzyPaint && o.fuzzyPaint.length ? { fuzzyPaint: bytesToBase64(trianglesToBinarySTL(o.fuzzyPaint)) } : {}),
    ...(o.paint && o.paint.length
      ? { paint: o.paint.map((g) => ({ color: g.color, stl: bytesToBase64(trianglesToBinarySTL(g.positions)) })) }
      : {}),
    ...(o.supportPaint && o.supportPaint.length
      ? {
          supportPaint: o.supportPaint.map((g) => ({
            mode: g.mode,
            stl: bytesToBase64(trianglesToBinarySTL(g.positions)),
          })),
        }
      : {}),
    ...(o.uv === 'box' ? { uv: 'box' as const } : {}),
    ...(o.base ? { baseStl: bytesToBase64(manifoldsToBinarySTL([o.base])) } : {}),
    ...(Array.isArray(o.features) && o.features.length ? { features: o.features.map(serializeFeature) } : {}),
    ...(o.featureOrigin ? { featureOrigin: o.featureOrigin } : {}),
    ...(o.cad !== undefined ? { cad: o.cad, ...(o.cadSolid === o.manifold ? { cadCurrent: true } : {}) } : {}),
    stl: bytesToBase64(manifoldsToBinarySTL([o.manifold])),
  };
}

/** Convert typed arrays in a feature to plain arrays so JSON keeps the values. */
function serializeFeature(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  const f = value as Record<string, unknown>;
  const out: Record<string, unknown> = { ...f };
  if (ArrayBuffer.isView(f.faceTriangles)) {
    out.faceTriangles = Array.from(f.faceTriangles as Float32Array);
  } else if (Array.isArray(f.faceTriangles)) {
    out.faceTriangles = f.faceTriangles;
  }
  return out;
}

/** Read one saved direct feature back, turning its face triangles into a Float32Array. */
function readFeature(value: unknown): unknown | null {
  if (!value || typeof value !== 'object') return null;
  const f = value as Record<string, unknown>;
  if (typeof f.id !== 'string' || typeof f.kind !== 'string' || typeof f.amount !== 'number') return null;
  const out: Record<string, unknown> = { ...f };
  if (Array.isArray(f.faceTriangles)) {
    const nums = (f.faceTriangles as unknown[]).map(Number);
    if (nums.length < 9 || !nums.every(Number.isFinite)) return null;
    out.faceTriangles = new Float32Array(nums);
  }
  return out;
}

/** Save the plate, the other plates and settings as a portable project file (JSON text). */
export function serializeProject(objects: ProjectObjectInput[], settings: PrintSettings, extra?: ProjectExtra): string {
  const file: ProjectFile = {
    format: 'meshslice-project',
    version: 2,
    savedAt: new Date().toISOString(),
    settings,
    objects: objects.map(serializeObject),
    ...(extra?.activePlate ? { activePlate: { id: extra.activePlate.id, name: extra.activePlate.name } } : {}),
    ...(extra?.otherPlates
      ? {
          plates: extra.otherPlates.map((p) => ({
            id: p.id,
            name: p.name,
            settings: p.settings,
            objects: p.objects.map(serializeObject),
          })),
        }
      : {}),
    ...(extra?.sketch !== undefined ? { sketch: extra.sketch } : {}),
    ...(extra?.cadOp !== undefined ? { cadOp: extra.cadOp } : {}),
    ...(extra?.joints ? { joints: extra.joints } : {}),
    ...(extra?.configurations ? { configurations: extra.configurations } : {}),
  };
  return JSON.stringify(file);
}

/** Painted areas from an untrusted project file value. Bad groups are skipped. */
function readPaint(raw: unknown): { color: string; positions: Float32Array }[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: { color: string; positions: Float32Array }[] = [];
  for (const g of raw) {
    if (!g || typeof g !== 'object') continue;
    const rec = g as Record<string, unknown>;
    if (typeof rec.stl !== 'string') continue;
    try {
      const positions = stlToPositions(base64ToBytes(rec.stl));
      if (positions.length < 9) continue;
      const rawColor = typeof rec.color === 'string' ? rec.color.trim() : '';
      const color = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor.toLowerCase() : '#ffffff';
      out.push({ color, positions });
    } catch {
      continue;
    }
  }
  return out.length ? out : undefined;
}

function readSupportPaint(raw: unknown): { mode: 'enforce' | 'block'; positions: Float32Array }[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: { mode: 'enforce' | 'block'; positions: Float32Array }[] = [];
  for (const g of raw) {
    if (!g || typeof g !== 'object') continue;
    const rec = g as Record<string, unknown>;
    if (typeof rec.stl !== 'string') continue;
    if (rec.mode !== 'enforce' && rec.mode !== 'block') continue;
    try {
      const positions = stlToPositions(base64ToBytes(rec.stl));
      if (positions.length < 9) continue;
      out.push({ mode: rec.mode, positions });
    } catch {
      continue;
    }
  }
  return out.length ? out : undefined;
}

/** Read one saved feature mask (seam or fuzzy paint) from base64 STL text. */
function readMaskPaint(raw: unknown): Float32Array | undefined {
  if (typeof raw !== 'string' || !raw) return undefined;
  try {
    const positions = stlToPositions(base64ToBytes(raw));
    return positions.length >= 9 ? positions : undefined;
  } catch {
    return undefined;
  }
}

/** Read the scene objects of one plate from an untrusted project file value. Throws clear errors. */
function readProjectObjects(raw: unknown): LoadedProjectObject[] {
  if (!Array.isArray(raw)) throw new Error('The project file has no object list.');
  const objects: LoadedProjectObject[] = [];
  const usedIds = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const po = raw[i];
    if (!po || typeof po.stl !== 'string') throw new Error('The project file has an object without mesh data.');
    const positions = stlToPositions(base64ToBytes(po.stl));
    const manifold = manifoldFromTriangles(positions);
    if (!manifold) throw new Error(`Object "${po.name ?? '?'}" in the project is not a closed solid.`);
    let id = typeof po.id === 'string' && po.id ? po.id : `obj_loaded_${i + 1}`;
    while (usedIds.has(id)) id = `${id}_${i + 1}`;
    usedIds.add(id);
    const objectSettings = sanitizeObjectSettings(po.settings);
    const heightRanges = sanitizeHeightRanges(po.heightRanges);
    const paint = readPaint(po.paint);
    const supportPaint = readSupportPaint(po.supportPaint);
    const seamPaint = readMaskPaint(po.seamPaint);
    const fuzzyPaint = readMaskPaint(po.fuzzyPaint);
    // CAD history, feature list and base solid are optional; drop them if damaged.
    const features = Array.isArray(po.features)
      ? (po.features.map(readFeature).filter((f: unknown) => f !== null) as unknown[])
      : [];
    let base: Manifold | undefined;
    if (typeof po.baseStl === 'string') {
      try {
        const basePositions = stlToPositions(base64ToBytes(po.baseStl));
        base = manifoldFromTriangles(basePositions) ?? undefined;
      } catch {
        base = undefined;
      }
    }
    const hasHistory = !!base && features.length > 0;
    const cad = readCadPart(po.cad);
    objects.push({
      id,
      name: String(po.name ?? 'Object'),
      color: String(po.color ?? '#6ea8fe'),
      position: readVec3(po.position, [0, 0, 0]),
      rotation: readVec3(po.rotation, [0, 0, 0]),
      scale: readVec3(po.scale, [1, 1, 1]),
      visible: po.visible !== false,
      manifold,
      ...(objectSettings ? { settings: objectSettings } : {}),
      ...(heightRanges ? { heightRanges } : {}),
      ...(paint ? { paint } : {}),
      ...(supportPaint ? { supportPaint } : {}),
      ...(seamPaint ? { seamPaint } : {}),
      ...(fuzzyPaint ? { fuzzyPaint } : {}),
      ...(po.blocker === true ? { blocker: true } : {}),
      ...(po.negative === true ? { negative: true } : {}),
      ...(po.modifier === true ? { modifier: true } : {}),
      ...(typeof po.hostId === 'string' && po.hostId ? { hostId: po.hostId } : {}),
      ...(po.uv === 'box' ? { uv: 'box' } : {}),
      ...(hasHistory ? { base, features, featureOrigin: readVec3(po.featureOrigin, [0, 0, 0]) } : {}),
      ...(cad ? { cad, ...(po.cadCurrent === true ? { cadSolid: manifold } : {}) } : {}),
    });
  }
  return objects;
}

/** A height range modifier cannot be thicker than the plate layer height. */
function capRangeLayerHeight(objects: LoadedProjectObject[], layerHeight: number): LoadedProjectObject[] {
  const cap = Math.max(0.02, layerHeight);
  for (const o of objects) {
    if (!o.heightRanges) continue;
    o.heightRanges = o.heightRanges.map((r) => ({ ...r, layerHeight: Math.min(cap, r.layerHeight) }));
  }
  return objects;
}

function readPlateName(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 60) : fallback;
}

/** Load a project file back into plates, objects and settings. Throws clear errors. */
export function deserializeProject(text: string): LoadedProject {
  let raw: Partial<ProjectFile>;
  try {
    raw = JSON.parse(text) as Partial<ProjectFile>;
  } catch {
    throw new Error('This file is not valid JSON and cannot be a MeshSlice Studio project.');
  }
  if (!raw || raw.format !== 'meshslice-project' || !Array.isArray(raw.objects)) {
    throw new Error('This file is not a MeshSlice Studio project.');
  }
  const settings = sanitizeSettings(raw.settings);
  const objects = capRangeLayerHeight(readProjectObjects(raw.objects), settings.layerHeight);

  let activePlate: { id: string; name: string } | undefined;
  if (raw.activePlate && typeof raw.activePlate === 'object') {
    const ap = raw.activePlate as Record<string, unknown>;
    if (typeof ap.id === 'string' && ap.id) {
      activePlate = { id: ap.id, name: readPlateName(ap.name, 'Plate 1') };
    }
  }

  const otherPlates: LoadedPlate[] = [];
  if (Array.isArray(raw.plates)) {
    const usedPlateIds = new Set<string>(activePlate ? [activePlate.id] : []);
    raw.plates.forEach((entry, index) => {
      if (!entry || typeof entry !== 'object') return;
      const plate = entry as Partial<ProjectPlateRecord>;
      if (!Array.isArray(plate.objects)) return;
      let id = typeof plate.id === 'string' && plate.id ? plate.id : `plate_loaded_${index + 1}`;
      while (usedPlateIds.has(id)) id = `${id}_${index + 1}`;
      usedPlateIds.add(id);
      const plateSettings = sanitizeSettings(plate.settings);
      otherPlates.push({
        id,
        name: readPlateName(plate.name, `Plate ${index + 2}`),
        settings: plateSettings,
        objects: capRangeLayerHeight(readProjectObjects(plate.objects), plateSettings.layerHeight),
      });
    });
  }

  return {
    objects,
    settings,
    ...(activePlate ? { activePlate } : {}),
    otherPlates,
    ...(isSketch(raw.sketch) ? { sketch: raw.sketch } : {}),
    ...(isCadOp(raw.cadOp) ? { cadOp: raw.cadOp } : {}),
    ...(Array.isArray(raw.joints) ? { joints: raw.joints } : {}),
    ...(Array.isArray(raw.configurations) ? { configurations: raw.configurations } : {}),
  };
}
