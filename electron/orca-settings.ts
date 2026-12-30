// Reads the names and values of all OrcaSlicer settings from OrcaSlicer itself: it slices a tiny block and
// writes every setting it used at the end of the G-code.
import { runExternalSlicer, buildOrcaProfiles } from './external-slicer';
import { isExtraKey, readConfigBlock } from '../src/core/orcaExtra';
import { ENUM_SETTINGS } from '../src/core/project';
import { DEFAULT_SETTINGS, type PrintSettings } from '../src/core/types';

/** Main values that a MeshSlice setting sets together with others, such as Line width. */
const MAIN = [
  'layer_height',
  'brim_type',
  'fan_max_speed',
  'nozzle_temperature',
  'line_width',
  'default_acceleration',
  'support_type',
  'enable_prime_tower',
  'enable_pressure_advance',
];

/**
 * OrcaSlicer settings that already have a control in MeshSlice. Found by changing each MeshSlice setting and
 * looking at what is sent, so this list cannot get out of date.
 */
export function ownOrcaKeys(): Set<string> {
  const sent = (s: PrintSettings): Record<string, unknown> => {
    const p = buildOrcaProfiles(s);
    return { ...p.machine, ...p.process, ...p.filament };
  };
  const own = new Set(MAIN);
  const allOn = Object.fromEntries(Object.entries(DEFAULT_SETTINGS).map(([k, v]) => [k, typeof v === 'boolean' ? true : v]));
  const bases = [DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, ...allOn }, { ...DEFAULT_SETTINGS, adhesion: 'brim' }] as PrintSettings[];
  for (const base of bases) {
    const before = sent(base);
    for (const [k, v] of Object.entries(base) as [keyof PrintSettings, unknown][]) {
      const tries =
        typeof v === 'number' ? [v * 1.3 + 1] : typeof v === 'boolean' ? [!v] : typeof v === 'string' ? (ENUM_SETTINGS[k] ?? ['x']) : [];
      for (const t of tries) {
        const after = sent({ ...base, [k]: t });
        const changed = Object.keys(after).filter((key) => JSON.stringify(after[key]) !== JSON.stringify(before[key]));
        if (changed.length === 1) own.add(changed[0]);
      }
    }
  }
  return own;
}

/** A 10 mm block, 2 mm high, in the middle of the bed. */
function smallBlock(s: PrintSettings): { positions: Float32Array; indices: Uint32Array } {
  const [x, y] = [s.bedX / 2 - 5, s.bedY / 2 - 5];
  const corners = [0, 1].flatMap((z) => [
    [x, y, z * 2],
    [x + 10, y, z * 2],
    [x + 10, y + 10, z * 2],
    [x, y + 10, z * 2],
  ]);
  const faces = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
  return { positions: new Float32Array(corners.flat()), indices: new Uint32Array(faces) };
}

export async function readOrcaSettings(settings: PrintSettings, userDataDir: string): Promise<Record<string, string>> {
  const res = await runExternalSlicer(
    {
      engine: 'orca',
      blockers: [],
      path: settings.externalPath,
      objects: [{ name: 'block', stl: smallBlock(settings) }],
      settings: { ...settings, orcaExtra: {} },
    },
    userDataDir,
  );
  if (!res.ok || !res.gcode) throw new Error(res.error ?? 'OrcaSlicer gave no settings.');
  const own = ownOrcaKeys();
  return Object.fromEntries(Object.entries(readConfigBlock(res.gcode)).filter(([k]) => isExtraKey(k) && !own.has(k)));
}
