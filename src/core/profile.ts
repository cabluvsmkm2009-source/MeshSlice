// Import settings from PrusaSlicer .ini profiles, OrcaSlicer-style .json profiles
// and MeshSlice settings files. Export writes the MeshSlice settings file.
import { sanitizeSettings } from './project';
import type { GcodeFlavor, InfillPattern, PrintSettings } from './types';

export interface ImportedProfile {
  /** Settings found in the file. Keys that are not found stay unchanged. */
  patch: Partial<PrintSettings>;
  /** Number of settings found. */
  count: number;
  /** Where the settings came from, for the notice text. */
  source: string;
}

export const SETTINGS_FILE_FORMAT = 'meshslice-settings';

const NO_SETTINGS =
  'The file has no settings that MeshSlice Studio can read. Use a PrusaSlicer .ini, an OrcaSlicer .json or a MeshSlice Studio settings file.';

/** JSON text with all current settings; Import profile reads it back. */
export function exportSettingsText(settings: PrintSettings): string {
  return JSON.stringify(
    { format: SETTINGS_FILE_FORMAT, version: 1, savedAt: new Date().toISOString(), settings },
    null,
    2,
  );
}

/** Printer fields that an OrcaSlicer filament profile can replace with a filament_ field. */
export const ORCA_FILAMENT_OVERRIDES = ['retraction_length', 'retraction_speed', 'z_hop', 'retraction_minimum_travel', 'wipe', 'wipe_distance'];

type Out = Record<string, unknown>;

function num(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (Array.isArray(v)) return v.length > 0 ? num(v[0]) : null;
  if (typeof v === 'string') {
    const m = /-?\d+(?:\.\d+)?/.exec(v.trim());
    return m ? Number(m[0]) : null;
  }
  return null;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function setNum(out: Out, key: keyof PrintSettings, v: unknown, lo: number, hi: number, allowZero = false): void {
  const n = num(v);
  if (n === null) return;
  if (n <= 0 && !allowZero) return;
  out[key] = clamp(n, lo, hi);
}

/** Speeds given as a percent ("50%") depend on another speed; leave those out. */
function setSpeed(out: Out, key: keyof PrintSettings, v: unknown, lo: number, hi: number): void {
  if (typeof v === 'string' && v.trim().endsWith('%')) return;
  setNum(out, key, v, lo, hi);
}

function setBool(out: Out, key: keyof PrintSettings, v: unknown): void {
  if (typeof v === 'boolean') {
    out[key] = v;
    return;
  }
  if (typeof v === 'number') {
    out[key] = v !== 0;
    return;
  }
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (s === '1' || s === 'true' || s === 'yes' || s === 'on') out[key] = true;
    else if (s === '0' || s === 'false' || s === 'no' || s === 'off') out[key] = false;
  }
}

function pick(map: Map<string, unknown>, keys: string[]): unknown {
  for (const k of keys) {
    if (map.has(k)) return map.get(k);
  }
  return undefined;
}

function mapFlavor(v: unknown): GcodeFlavor | null {
  const f = String(v ?? '')
    .trim()
    .toLowerCase();
  if (f.startsWith('marlin')) return 'marlin';
  if (f === 'klipper') return 'klipper';
  if (f.startsWith('reprap')) return 'reprap';
  return null;
}

function mapPattern(v: unknown): InfillPattern | null {
  const p = String(v ?? '')
    .trim()
    .toLowerCase();
  if (p === 'grid') return 'grid';
  if (p === 'lines' || p === 'line' || p === 'rectilinear') return 'lines';
  if (p === 'concentric') return 'concentric';
  if (p === 'gyroid') return 'gyroid';
  if (p === 'cubic') return 'cubic';
  if (p === 'adaptivecubic' || p === 'adaptive cubic' || p === 'adaptive_cubic') return 'adaptivecubic';
  if (p === 'honeycomb') return 'honeycomb';
  if (p === 'triangles') return 'triangles';
  if (p === 'tri-hexagon' || p === 'trihexagon' || p === 'tri_hexagon') return 'trihexagon';
  if (p === 'lightning') return 'lightning';
  return null;
}

/** Map plain key/value pairs (from an .ini or a .json) to MeshSlice Studio settings. */
function mapSettings(map: Map<string, unknown>): Partial<PrintSettings> {
  const out: Out = {};

  // Bed size: PrusaSlicer bed_shape "0x0,250x0,250x210,0x210" or OrcaSlicer printable_area ["0x0","256x0",...].
  const shape = pick(map, ['bed_shape', 'printable_area']);
  if (shape !== undefined) {
    const text = Array.isArray(shape) ? shape.join(',') : String(shape);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const m of text.matchAll(/(-?\d+(?:\.\d+)?)x(-?\d+(?:\.\d+)?)/gi)) {
      minX = Math.min(minX, Number(m[1]));
      minY = Math.min(minY, Number(m[2]));
      maxX = Math.max(maxX, Number(m[1]));
      maxY = Math.max(maxY, Number(m[2]));
    }
    // Printers with the origin in the middle have negative corners, so the size is the distance between corners.
    if (maxX > minX && maxY > minY) {
      out.bedX = clamp(Math.round((maxX - minX) * 100) / 100, 20, 2000);
      out.bedY = clamp(Math.round((maxY - minY) * 100) / 100, 20, 2000);
    }
  }

  setNum(out, 'bedZ', pick(map, ['max_print_height', 'printable_height']), 10, 2000);
  setNum(out, 'nozzle', pick(map, ['nozzle_diameter']), 0.1, 2);
  setNum(out, 'filamentDiameter', pick(map, ['filament_diameter']), 0.5, 5);

  const flavor = mapFlavor(pick(map, ['gcode_flavor']));
  if (flavor) out.flavor = flavor;

  setNum(
    out,
    'nozzleTemp',
    pick(map, ['first_layer_temperature', 'nozzle_temperature_initial_layer', 'temperature', 'nozzle_temperature']),
    0,
    400,
    true,
  );
  setNum(
    out,
    'bedTemp',
    pick(map, [
      'first_layer_bed_temperature',
      'bed_temperature',
      'hot_plate_temp_initial_layer',
      'hot_plate_temp',
      'textured_plate_temp',
    ]),
    0,
    200,
    true,
  );

  const flow = num(pick(map, ['extrusion_multiplier', 'filament_flow_ratio', 'print_flow_ratio']));
  if (flow !== null && flow > 0) out.flow = clamp(flow * 100, 10, 300);

  setNum(out, 'layerHeight', pick(map, ['layer_height']), 0.02, 2);
  setNum(out, 'firstLayerHeight', pick(map, ['first_layer_height', 'initial_layer_print_height']), 0.02, 2);
  setNum(out, 'lineWidth', pick(map, ['line_width', 'extrusion_width']), 0.1, 2);
  setNum(out, 'perimeters', pick(map, ['perimeters', 'wall_loops']), 0, 20, true);
  setNum(out, 'topLayers', pick(map, ['top_solid_layers', 'top_shell_layers']), 0, 50, true);
  setNum(out, 'bottomLayers', pick(map, ['bottom_solid_layers', 'bottom_shell_layers']), 0, 50, true);
  setNum(out, 'infillDensity', pick(map, ['fill_density', 'sparse_infill_density']), 0, 100, true);

  const pattern = mapPattern(pick(map, ['fill_pattern', 'sparse_infill_pattern']));
  if (pattern) out.infillPattern = pattern;

  const ironing = pick(map, ['ironing', 'ironing_type']);
  if (typeof ironing === 'string' && ironing.trim().toLowerCase() === 'no ironing') out.ironing = false;
  else setBool(out, 'ironing', ironing);
  const topPattern = pick(map, ['top_infill_pattern', 'top_surface_pattern']);
  if (typeof topPattern === 'string' && topPattern.toLowerCase().includes('monotonic')) out.monotonicTop = true;
  setNum(out, 'ironingFlow', pick(map, ['ironing_flow']), 0, 100);
  setNum(out, 'ironingSpeed', pick(map, ['ironing_speed']), 5, 600);
  setNum(out, 'ironingSpacing', pick(map, ['ironing_spacing']), 0.02, 5);
  // Fuzzy skin from an OrcaSlicer or PrusaSlicer profile. Orca uses "all" or "external";
  // the built-in engine fuzzes all outer walls, so "external" also turns it on.
  const fz = pick(map, ['fuzzy_skin']);
  if (fz === 'all' || fz === 'external' || fz === 'all_surfaces' || fz === 'external_perimeters') out.fuzzySkin = true;
  else if (fz === 'disabled' || fz === 'none' || fz === '0' || fz === 'false') out.fuzzySkin = false;
  else setBool(out, 'fuzzySkin', fz);
  setNum(out, 'fuzzySkinThickness', pick(map, ['fuzzy_skin_thickness']), 0.01, 5);
  setNum(out, 'fuzzySkinPointDist', pick(map, ['fuzzy_skin_point_dist', 'fuzzy_skin_point_distance']), 0.1, 10);

  setBool(out, 'support', pick(map, ['support_material', 'enable_support']));
  setNum(out, 'brimWidth', pick(map, ['brim_width']), 0, 50, true);
  setNum(out, 'skirtLoops', pick(map, ['skirts', 'skirt_loops']), 0, 10, true);
  setNum(out, 'skirtDistance', pick(map, ['skirt_distance']), 0.5, 40);
  // Adhesion only follows the profile when the profile states a brim or skirt.
  const brim = num(pick(map, ['brim_width']));
  const skirts = num(pick(map, ['skirts', 'skirt_loops']));
  // OrcaSlicer keeps a brim width even when its brim type is off or automatic.
  const brimType = String(pick(map, ['brim_type']) ?? '');
  const noBrim = brimType === 'no_brim' || brimType === 'auto_brim';
  if (brim !== null && brim > 0 && !noBrim) out.adhesion = 'brim';
  else if (skirts !== null && skirts > 0) out.adhesion = 'skirt';
  else if (noBrim && skirts === 0) out.adhesion = 'none';

  setSpeed(out, 'wallSpeed', pick(map, ['perimeter_speed', 'inner_wall_speed', 'outer_wall_speed']), 5, 600);
  setSpeed(out, 'infillSpeed', pick(map, ['infill_speed', 'sparse_infill_speed']), 5, 600);
  setSpeed(out, 'solidSpeed', pick(map, ['solid_infill_speed', 'internal_solid_infill_speed']), 5, 600);
  setSpeed(out, 'gapFillSpeed', pick(map, ['gap_fill_speed', 'gap_infill_speed']), 5, 600);
  setSpeed(out, 'skirtSpeed', pick(map, ['skirt_speed']), 5, 300);
  setSpeed(out, 'brimSpeed', pick(map, ['brim_speed']), 5, 300);
  setSpeed(out, 'supportInterfaceSpeed', pick(map, ['support_interface_speed']), 5, 600);
  setSpeed(out, 'overhangSpeed', pick(map, ['overhang_speed', 'overhang_wall_speed', 'overhang_4_4_speed']), 5, 600);
  setSpeed(out, 'bridgeSpeed', pick(map, ['bridge_speed']), 5, 600);
  setSpeed(out, 'supportSpeed', pick(map, ['support_material_speed', 'support_speed']), 5, 600);
  setSpeed(out, 'firstLayerSpeed', pick(map, ['first_layer_speed', 'initial_layer_speed']), 5, 300);
  setSpeed(out, 'travelSpeed', pick(map, ['travel_speed']), 20, 1000);
  setNum(out, 'acceleration', pick(map, ['default_acceleration']), 100, 20000);
  setNum(out, 'maxVolumetricSpeed', pick(map, ['filament_max_volumetric_speed']), 0, 200, true);
  setNum(out, 'pressureAdvance', pick(map, ['pressure_advance', 'linear_advance']), 0, 2, true);

  setNum(out, 'retractLength', pick(map, ['retract_length', 'retraction_length']), 0, 20, true);
  setNum(out, 'retractSpeed', pick(map, ['retract_speed', 'retraction_speed']), 5, 200);
  setNum(out, 'zHop', pick(map, ['retract_lift', 'z_hop']), 0, 10, true);
  setNum(out, 'retractMinTravel', pick(map, ['retract_before_travel', 'retraction_minimum_travel']), 0, 50, true);
  setBool(out, 'wipeOnRetract', pick(map, ['wipe', 'wipe_on_retract']));
  setBool(out, 'wipeBeforeTravel', pick(map, ['wipe_before_travel']));
  setNum(out, 'wipeDistance', pick(map, ['wipe_distance', 'wipe_length']), 0, 20, true);

  // Fields with the same words in both programs.
  const walls = String(pick(map, ['wall_sequence']) ?? '');
  if (walls === 'outer wall/inner wall') out.wallOrder = 'outer-first';
  else if (walls === 'inner wall/outer wall') out.wallOrder = 'inner-first';
  const seam = pick(map, ['seam_position']);
  if (seam === 'nearest' || seam === 'aligned' || seam === 'random') out.seamPosition = seam;
  const gen = pick(map, ['wall_generator', 'perimeter_generator']);
  if (gen === 'classic' || gen === 'arachne') out.wallGenerator = gen;
  setBool(out, 'preciseWalls', pick(map, ['precise_outer_wall']));
  const supportType = String(pick(map, ['support_type']) ?? '');
  if (supportType.startsWith('tree')) out.supportStyle = 'tree';
  else if (supportType.startsWith('normal')) out.supportStyle = 'grid';
  setNum(out, 'supportOverhangAngle', pick(map, ['support_material_threshold', 'support_threshold_angle']), 5, 89);
  setNum(out, 'fanPercent', pick(map, ['max_fan_speed', 'fan_max_speed']), 0, 100, true);
  setNum(out, 'fanFromLayer', pick(map, ['disable_fan_first_layers', 'close_fan_the_first_x_layers']), 0, 100, true);

  return out as Partial<PrintSettings>;
}

/** MeshSlice settings that say the same as an OrcaSlicer profile. A filament's own retraction beats the printer's. */
export function settingsFromOrca(profile: Record<string, unknown>): Partial<PrintSettings> {
  const map = new Map<string, unknown>(Object.entries(profile));
  for (const k of ORCA_FILAMENT_OVERRIDES) {
    const v = profile[`filament_${k}`];
    if (num(v) !== null) map.set(k, v);
  }
  for (const k of ['wipe']) if (Array.isArray(map.get(k))) map.set(k, (map.get(k) as unknown[])[0]);
  return mapSettings(map);
}

/** Read a settings file. Accepts MeshSlice Studio settings JSON, OrcaSlicer-style JSON, and PrusaSlicer-style .ini text. */
export function parseProfileFile(text: string, _fileName = ''): ImportedProfile {
  const src = String(text ?? '').trim();
  if (!src) throw new Error('The file is empty.');

  if (src.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(src);
    } catch {
      throw new Error('The file is not valid JSON.');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(NO_SETTINGS);
    const rec = parsed as Record<string, unknown>;
    if (rec.format === SETTINGS_FILE_FORMAT) {
      const settings = sanitizeSettings(rec.settings);
      const patch: Partial<PrintSettings> = { ...settings };
      // The engine and the slicer program path belong to the machine, not to the settings file.
      delete patch.engine;
      delete patch.externalPath;
      return { patch, count: Object.keys(patch).length, source: 'MeshSlice Studio settings' };
    }
    const map = new Map<string, unknown>();
    for (const [k, v] of Object.entries(rec)) {
      if (v !== null && typeof v === 'object' && !Array.isArray(v)) continue;
      map.set(k.toLowerCase(), v);
    }
    const patch = mapSettings(map);
    const count = Object.keys(patch).length;
    if (count === 0) throw new Error(NO_SETTINGS);
    return { patch, count, source: 'OrcaSlicer profile' };
  }

  const map = new Map<string, unknown>();
  for (const raw of src.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';') || line.startsWith('[')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const value = line.slice(eq + 1).trim();
    if (key && !map.has(key)) map.set(key, value);
  }
  const patch = mapSettings(map);
  const count = Object.keys(patch).length;
  if (count === 0) throw new Error(NO_SETTINGS);
  return { patch, count, source: 'PrusaSlicer profile' };
}
