// Names and merging rules for OrcaSlicer's own printer, filament and process profiles.
// The profile files themselves stay in the OrcaSlicer project (AGPL-3.0): MeshSlice downloads the ones
// the user picks and never ships them.
export type OrcaProfile = Record<string, unknown>;

export interface OrcaPrinterEntry {
  vendor: string;
  /** Full profile name, for example "Creality Ender-3 V2 0.4 nozzle". */
  name: string;
}

/** Profiles that fit one printer, with the ones OrcaSlicer itself starts with. */
export interface OrcaPrinterOptions {
  processes: string[];
  filaments: string[];
  defaultProcess: string;
  defaultFilament: string;
}

/** The three picked profiles, complete (no parent profile left to look up). */
export interface OrcaProfileSet {
  machine: OrcaProfile;
  process: OrcaProfile;
  filament: OrcaProfile;
}

/** Printer profiles a user can pick from a vendor index: no shared parents, no G-code templates. */
export function pickablePrinters(vendor: string, index: unknown): OrcaPrinterEntry[] {
  const idx = (index ?? {}) as { machine_list?: { name?: unknown }[]; machine_model_list?: { name?: unknown }[] };
  const models = (idx.machine_model_list ?? []).map((m) => String(m.name ?? '')).filter(Boolean);
  const out: OrcaPrinterEntry[] = [];
  for (const m of idx.machine_list ?? []) {
    const name = String(m.name ?? '');
    if (!name || /^fdm_/i.test(name) || / template /i.test(name)) continue;
    if (/\d\s*nozzle/i.test(name) || models.some((x) => name.startsWith(x))) out.push({ vendor, name });
  }
  return out;
}

/** Search words in any order. A number must match a whole number: "ender 3" does not find Ender-5. */
export function searchPrinters(list: OrcaPrinterEntry[], query: string, limit = 60): OrcaPrinterEntry[] {
  const words = query
    .toLowerCase()
    .split(/[\s\-_/]+/)
    .filter(Boolean);
  if (words.length === 0) return [];
  const hits = list.filter((p) => {
    const text = `${p.vendor} ${p.name}`.toLowerCase();
    const tokens = new Set(text.split(/[^a-z0-9.]+/));
    return words.every((w) => (/^\d+(\.\d+)?$/.test(w) ? tokens.has(w) : text.includes(w)));
  });
  // The usual 0.4 mm nozzle first, then the shortest name.
  const rank = (p: OrcaPrinterEntry) => (/\b0\.4\b/.test(p.name) ? 0 : 1000) + p.name.length;
  return hits.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).slice(0, limit);
}

const FILE_KEYS = new Set(['inherits', 'include', 'instantiation', 'from', 'type']);

/** One complete profile from its parents, oldest first. */
export function mergeProfiles(chain: OrcaProfile[]): OrcaProfile {
  const out: OrcaProfile = {};
  for (const p of chain) for (const [k, v] of Object.entries(p)) if (!FILE_KEYS.has(k)) out[k] = v;
  return out;
}

/** First text value of a profile field that can be a list or a single value. */
export function firstText(v: unknown): string {
  const x = Array.isArray(v) ? v[0] : v;
  return x === undefined || x === null ? '' : String(x);
}

/** True when a complete process or filament profile fits the printer. An empty list fits every printer. */
export function fitsPrinter(profile: OrcaProfile, printer: string): boolean {
  const list = profile.compatible_printers;
  const names = Array.isArray(list) ? list.map(String).filter(Boolean) : [];
  return names.length === 0 || names.includes(printer);
}

/** Lowest corner of the bed. Printers with a centered origin have negative corners. */
export function bedOrigin(machine: OrcaProfile): [number, number] {
  const area = Array.isArray(machine.printable_area) ? machine.printable_area.map(String) : firstText(machine.printable_area).split(',');
  let x = Infinity;
  let y = Infinity;
  for (const p of area) {
    const m = /^\s*(-?[\d.]+)x(-?[\d.]+)/.exec(p);
    if (!m) continue;
    x = Math.min(x, Number(m[1]));
    y = Math.min(y, Number(m[2]));
  }
  return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : [0, 0];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Limits and names that stay as the printer maker set them. */
const PROFILE_OWNED =
  /^(name|from|type|instantiation|printer_model|printer_settings_id|emit_machine_limits_to_gcode|min_layer_height|max_layer_height|machine_max_.*)$/;

/** A value with as many entries as the official one (one entry for each nozzle or filament). */
function fitLength(value: unknown, official: unknown, key: string): unknown {
  if (!Array.isArray(official) || official.length === 0 || key === 'printable_area') return value;
  const list = Array.isArray(value) ? value : [value];
  return official.map((_, i) => list[Math.min(i, list.length - 1)]);
}

/**
 * Put the user's own changes on top of an official profile. `before` is what MeshSlice would send for the
 * settings as they were when the profile was picked and `now` is what it would send today, so only fields
 * the user really changed replace a value of the official profile.
 */
export function applyChanges(official: OrcaProfile, before: OrcaProfile, now: OrcaProfile): OrcaProfile {
  const out: OrcaProfile = { ...official };
  for (const [k, v] of Object.entries(now)) {
    if (PROFILE_OWNED.test(k) || same(before[k], v)) continue;
    out[k] = fitLength(v, official[k], k);
  }
  return out;
}

/** What `orcaBase` holds. */
export interface OrcaBase {
  settings: Record<string, unknown>;
  /** Lowest bed corner of the printer. */
  origin: [number, number];
}

export function readOrcaBase(text: string): OrcaBase | null {
  try {
    const raw = JSON.parse(text) as OrcaBase;
    if (!raw || typeof raw.settings !== 'object' || !raw.settings) return null;
    const o = Array.isArray(raw.origin) ? raw.origin.map(Number) : [];
    return { settings: raw.settings, origin: Number.isFinite(o[0]) && Number.isFinite(o[1]) ? [o[0], o[1]] : [0, 0] };
  } catch {
    return null;
  }
}
