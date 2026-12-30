// Slice 20 different models with OrcaSlicer directly and through MeshSlice Studio, and compare the G-code.
// Run: bun run orca-compare [path of the OrcaSlicer program]
// Both sides use the same official printer, process and filament profile. Every second model also changes a few
// settings: by hand in the profile files for OrcaSlicer, and through the settings panel fields for MeshSlice.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Module, { type Manifold } from 'manifold-3d';
import { runExternalSlicer } from '../electron/external-slicer';
import { OrcaProfiles } from '../electron/orca-profiles';
import { buildCalibration } from '../src/core/calibration';
import { threadedPart } from '../src/core/cad';
import { externalStats } from '../src/core/gcodeFile';
import { getKernel, setKernel } from '../src/core/kernel';
import { bedOrigin, type OrcaProfile } from '../src/core/orcaCatalog';
import { parseGcode } from '../src/core/parseGcode';
import { buildPart, PART_LIBRARY } from '../src/core/parts';
import { settingsFromOrca } from '../src/core/profile';
import { hollowManifold } from '../src/core/shapeOps';
import { manifoldFromTriangles, manifoldsToBinarySTL, stlToPositions } from '../src/core/stl';
import { textToManifold } from '../src/core/text';
import { DEFAULT_SETTINGS, type PrintSettings } from '../src/core/types';

const DATA = path.join(os.homedir(), 'Library', 'Application Support', 'meshslice');
const exe = process.argv[2] ?? path.join(DATA, 'slicers', 'orca', 'OrcaSlicer.app', 'Contents', 'MacOS', 'OrcaSlicer');

const PRINTERS: [vendor: string, name: string][] = [
  ['Creality', 'Creality Ender-3 V2 0.4 nozzle'],
  ['Voron', 'Voron 2.4 350 0.4 nozzle'],
  ['BBL', 'Bambu Lab X1 Carbon 0.4 nozzle'],
  ['FLSun', 'FLSun V400 0.4 nozzle'],
  ['Prusa', 'Prusa MK4 0.4 nozzle'],
];

/** The same change, as MeshSlice settings and as OrcaSlicer process fields. */
const CHANGES: { label: string; mesh: Partial<PrintSettings>; orca: OrcaProfile }[] = [
  { label: '0.28 mm layers', mesh: { layerHeight: 0.28 }, orca: { layer_height: '0.28' } },
  {
    label: '40% gyroid',
    mesh: { infillDensity: 40, infillPattern: 'gyroid' },
    orca: { sparse_infill_density: '40%', sparse_infill_pattern: 'gyroid' },
  },
  { label: 'supports on', mesh: { support: true }, orca: { enable_support: '1' } },
  {
    label: '5 walls, outer first',
    mesh: { perimeters: 5, wallOrder: 'outer-first' },
    orca: { wall_loops: '5', wall_sequence: 'outer wall/inner wall' },
  },
  { label: 'fuzzy skin', mesh: { fuzzySkin: true }, orca: { fuzzy_skin: 'external' } },
];

function models(): [string, () => Manifold][] {
  const { Manifold: M, CrossSection } = getKernel();
  const calibration = [
    'flow-block',
    'retraction-test',
    'overhang-test',
    'bridge-test',
    'temperature-tower',
    'first-layer-pads',
    'tolerance-gauge',
    'pressure-advance',
  ];
  const wave = (p: readonly number[]) =>
    Math.sin(p[0] / 4) * Math.cos(p[1] / 4) + Math.sin(p[1] / 4) * Math.cos(p[2] / 4) + Math.sin(p[2] / 4) * Math.cos(p[0] / 4);
  return [
    ...calibration.map((id): [string, () => Manifold] => [id, () => buildCalibration(id)]),
    ...PART_LIBRARY.slice(0, 4).map((p): [string, () => Manifold] => [p.id, () => buildPart(p.id)]),
    ['sphere', () => M.sphere(18, 96)],
    ['cone', () => M.cylinder(40, 20, 0.5, 96)],
    ['ring', () => CrossSection.circle(6, 48).translate([18, 0]).revolve(96)],
    ['screw', () => threadedPart({ diameter: 16, pitch: 2, length: 25, internal: false })],
    ['vase', () => hollowManifold(M.extrude(CrossSection.square([30, 30], true), 50, 40, 60, [1.3, 1.3]), 1.6)],
    ['text', () => textToManifold('MESH 42', { height: 14, depth: 4 })],
    ['gyroid cube', () => M.levelSet((p) => 0.45 - Math.abs(wave(p)), { min: [-15, -15, -15], max: [15, 15, 15] }, 0.9)],
    ['two towers', () => M.cube([8, 8, 45]).add(M.cylinder(45, 5, 5, 48).translate([30, 4, 0]))],
  ];
}

function run(args: string[]): Promise<number | null> {
  return new Promise((resolve) => {
    const child = spawn(exe, args, { stdio: 'ignore' });
    child.on('error', () => resolve(-1));
    child.on('close', resolve);
  });
}

const motion = (gcode: string) =>
  gcode
    .split('\n')
    .map((l) => l.replace(/\s*;.*$/, '').trim())
    .filter((l) => /^G[0-3] /.test(l));

/** Share of movement lines that both files have, in percent. */
function shared(a: string[], b: string[]): number {
  const count = new Map<string, number>();
  for (const l of a) count.set(l, (count.get(l) ?? 0) + 1);
  let hit = 0;
  for (const l of b) {
    const n = count.get(l) ?? 0;
    if (n > 0) {
      hit++;
      count.set(l, n - 1);
    }
  }
  return (100 * hit) / Math.max(1, a.length, b.length);
}

const wasm = await Module();
wasm.setup();
setKernel(wasm);
if (!existsSync(exe)) throw new Error(`OrcaSlicer not found: ${exe}`);
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-compare-'));
const profiles = new OrcaProfiles(tmp);
let bad = 0;
try {
  const list = models();
  console.log(
    `${'model'.padEnd(19)}${'printer'.padEnd(17)}${'change'.padEnd(22)}${'layers'.padStart(10)}${'time s'.padStart(14)}${'filament mm'.padStart(20)}${'same moves'.padStart(12)}`,
  );
  const lines = new Array<string>(list.length);
  const compare = async (i: number) => {
    const [name, build] = list[i];
    const [vendor, printer] = PRINTERS[i % PRINTERS.length];
    const change = i % 2 === 1 ? CHANGES[(i >> 1) % CHANGES.length] : null;
    const options = await profiles.options(vendor, printer);
    const set = await profiles.set(vendor, printer, options.defaultProcess, options.defaultFilament);
    const origin = bedOrigin(set.machine);
    const fresh = {
      ...DEFAULT_SETTINGS,
      ...settingsFromOrca(set.machine),
      ...settingsFromOrca(set.process),
      ...settingsFromOrca(set.filament),
    };
    const raw = build();
    const bb = raw.boundingBox();
    const solid = raw.translate([fresh.bedX / 2 - (bb.min[0] + bb.max[0]) / 2, fresh.bedY / 2 - (bb.min[1] + bb.max[1]) / 2, -bb.min[2]]);

    // OrcaSlicer on its own: the STL and the three profile files.
    const dir = path.join(tmp, `m${i}`);
    await fs.mkdir(path.join(dir, 'data'), { recursive: true });
    const file = async (kind: string, p: OrcaProfile) => {
      const f = path.join(dir, `${kind}.json`);
      await fs.writeFile(f, JSON.stringify({ ...p, type: kind, from: 'system', instantiation: 'true' }));
      return f;
    };
    const machine = await file('machine', set.machine);
    const proc = await file('process', { ...set.process, ...change?.orca });
    const filament = await file('filament', set.filament);
    const direct = async (stl: Uint8Array, out: string): Promise<{ code: number | null; gcode: string }> => {
      const model = path.join(dir, `${out}.stl`);
      await fs.mkdir(path.join(dir, out), { recursive: true });
      await fs.writeFile(model, stl);
      const code = await run([
        '--slice',
        '0',
        '--arrange',
        '0',
        '--outputdir',
        path.join(dir, out),
        '--datadir',
        path.join(dir, 'data'),
        '--load-settings',
        `${machine};${proc}`,
        '--load-filaments',
        filament,
        model,
      ]);
      return { code, gcode: await fs.readFile(path.join(dir, out, 'plate_1.gcode'), 'utf8').catch(() => '') };
    };
    const { code, gcode: own } = await direct(manifoldsToBinarySTL([solid.translate([origin[0], origin[1], 0])]), 'out');

    // The same model through MeshSlice: read the STL the way an import does, then slice.
    const imported = manifoldFromTriangles(stlToPositions(manifoldsToBinarySTL([solid])));
    if (!imported) throw new Error(`${name} did not import.`);
    const settings: PrintSettings = {
      ...fresh,
      orcaVendor: vendor,
      orcaMachine: printer,
      orcaProcess: options.defaultProcess,
      orcaFilament: options.defaultFilament,
      orcaBase: JSON.stringify({ settings: fresh, origin }),
      ...change?.mesh,
    };
    const ours = await runExternalSlicer(
      { engine: 'orca', path: exe, objects: [{ name: 'model', stl: manifoldsToBinarySTL([imported]) }], blockers: [], settings },
      tmp,
    );
    const label = `${name.padEnd(19)}${printer.replace(/ 0\.4 nozzle|Creality |Bambu Lab |Prusa /g, '').padEnd(17)}${(change?.label ?? '').padEnd(22)}`;
    if (!own || !ours.gcode) {
      bad++;
      lines[i] = `${label} FAILED: OrcaSlicer exit ${code}${own ? '' : ' (no G-code)'}; MeshSlice ${ours.gcode ? 'ok' : ours.error}`;
      return;
    }
    const a = externalStats(own, parseGcode(own), settings.filamentDiameter);
    const b = externalStats(ours.gcode, parseGcode(ours.gcode), settings.filamentDiameter);
    const same = shared(motion(own), motion(ours.gcode));
    const off = (x: number, y: number) => Math.abs(x - y) / Math.max(1, x);
    const near = (x: typeof a, y: typeof a) =>
      x.layers === y.layers && off(x.timeSec, y.timeSec) < 0.01 && off(x.filamentMm, y.filamentMm) < 0.01;
    let ok = near(a, b);
    let why = '';
    if (!ok) {
      // OrcaSlicer places seams by the order of the triangles in the file, and importing can change that order.
      // Give OrcaSlicer the mesh MeshSlice sends: if it then agrees, the difference is OrcaSlicer's own.
      const again = await direct(manifoldsToBinarySTL([imported.translate([origin[0], origin[1], 0])]), 'again');
      const c = externalStats(again.gcode, parseGcode(again.gcode), settings.filamentDiameter);
      ok = near(c, b);
      why = ok ? `  (OrcaSlicer alone: ${c.timeSec} s with the triangles in this order)` : '  DIFFERENT';
    }
    if (!ok) bad++;
    lines[i] =
      `${label}${`${a.layers}/${b.layers}`.padStart(10)}${`${a.timeSec}/${b.timeSec}`.padStart(14)}${`${a.filamentMm.toFixed(0)}/${b.filamentMm.toFixed(0)}`.padStart(20)}${`${same.toFixed(1)}%`.padStart(12)}${why}`;
  };
  // Four at a time: each run starts OrcaSlicer twice.
  let next = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (next < list.length) await compare(next++);
    }),
  );
  console.log(lines.join('\n'));
  console.log(
    bad === 0
      ? `\nAll ${list.length} models match OrcaSlicer (layers equal, time and filament within 1%).`
      : `\n${bad} of ${list.length} models differ.`,
  );
} finally {
  await fs.rm(tmp, { recursive: true, force: true });
}
process.exit(bad === 0 ? 0 : 1);
