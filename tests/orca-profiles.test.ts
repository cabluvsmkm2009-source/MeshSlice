// OrcaSlicer's own profiles: finding, merging, keeping the user's changes, and reading results back.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Module from 'manifold-3d';
import { buildOfficialProfiles, buildOrcaProfiles, readOrcaLog } from '../electron/external-slicer';
import { OrcaProfiles } from '../electron/orca-profiles';
import { buildPlate3mf } from '../electron/three-mf';
import { externalStats } from '../src/core/gcodeFile';
import { getKernel, setKernel } from '../src/core/kernel';
import { bedOrigin, pickablePrinters, searchPrinters, type OrcaProfileSet } from '../src/core/orcaCatalog';
import { parseGcode, shiftPreview } from '../src/core/parseGcode';
import { settingsFromOrca } from '../src/core/profile';
import { sanitizeSettings } from '../src/core/project';
import { filamentColors } from '../src/core/plate';
import { orcaLayerProfile, planLayers } from '../src/core/slicer';
import { manifoldsToBinarySTL } from '../src/core/stl';
import { postProcessGcode } from '../src/core/gcode-post';
import { DEFAULT_SETTINGS, FEATURES, type PrintSettings } from '../src/core/types';
import { useStore } from '../src/renderer/store';

let tmp = '';
beforeAll(async () => {
  const wasm = await Module();
  wasm.setup();
  setKernel(wasm);
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-orca-test-'));
});
afterAll(async () => fs.rm(tmp, { recursive: true, force: true }));

const PRINTER = 'Acme One 0.4 nozzle';
/** A made-up vendor in the layout of the OrcaSlicer profile folder. */
const FILES: Record<string, unknown> = {
  'Acme.json': {
    machine_model_list: [{ name: 'Acme One', sub_path: 'machine/one.json' }],
    machine_list: [
      { name: 'fdm_machine_common', sub_path: 'machine/common.json' },
      { name: PRINTER, sub_path: 'machine/one04.json' },
    ],
    process_list: [
      { name: '0.20mm Standard @Acme One', sub_path: 'process/020.json' },
      { name: '0.12mm Fine @Acme One', sub_path: 'process/012.json' },
      { name: '0.30mm Big @Acme One 0.8 nozzle', sub_path: 'process/030.json' },
    ],
    filament_list: [{ name: 'Acme PLA', sub_path: 'filament/pla.json' }],
  },
  'Acme/machine/one.json': { name: 'Acme One', default_materials: 'Acme PLA;Missing PLA' },
  'Acme/machine/common.json': { name: 'fdm_machine_common', gcode_flavor: 'klipper', retraction_length: ['0.8'], z_hop: ['0.4'] },
  'Acme/machine/one04.json': {
    name: PRINTER,
    inherits: 'fdm_machine_common',
    printer_model: 'Acme One',
    printable_area: ['-100x-90', '100x-90', '100x90', '-100x90'],
    printable_height: '240',
    nozzle_diameter: ['0.4'],
    default_print_profile: '0.20mm Standard @Acme One',
    default_filament_profile: ['Acme PLA'],
  },
  'Acme/process/020.json': {
    name: '0.20mm Standard @Acme One',
    layer_height: '0.2',
    wall_loops: '3',
    line_width: '0.42',
    outer_wall_speed: '120',
    inner_wall_speed: '200',
    brim_type: 'auto_brim',
    brim_width: '5',
    skirt_loops: '0',
    compatible_printers: [PRINTER],
  },
  'Acme/process/012.json': { name: '0.12mm Fine @Acme One', inherits: '0.20mm Standard @Acme One', layer_height: '0.12' },
  'Acme/process/030.json': { name: '0.30mm Big @Acme One 0.8 nozzle', layer_height: '0.3', compatible_printers: ['Acme One 0.8 nozzle'] },
  'Acme/filament/pla.json': {
    name: 'Acme PLA',
    inherits: 'fdm_filament_pla',
    nozzle_temperature: ['215'],
    nozzle_temperature_initial_layer: ['220'],
    filament_retraction_length: ['0.5'],
  },
  'OrcaFilamentLibrary.json': { filament_list: [{ name: 'fdm_filament_pla', sub_path: 'filament/base.json' }] },
  'OrcaFilamentLibrary/filament/base.json': {
    name: 'fdm_filament_pla',
    filament_type: ['PLA'],
    hot_plate_temp: ['60'],
    filament_diameter: ['1.75'],
  },
};

let downloads: string[] = [];
const load = async (url: string) => {
  const rel = decodeURIComponent(url.split('/resources/profiles/')[1]);
  downloads.push(rel);
  if (!(rel in FILES)) throw new Error(`missing ${rel}`);
  return JSON.stringify(FILES[rel]);
};
const profiles = () => new OrcaProfiles(tmp, load);
const acme = async (process = '0.20mm Standard @Acme One'): Promise<OrcaProfileSet> => profiles().set('Acme', PRINTER, process, 'Acme PLA');

/** Settings as they are right after the profiles were picked. */
function picked(set: OrcaProfileSet): PrintSettings {
  const s: PrintSettings = {
    ...DEFAULT_SETTINGS,
    ...settingsFromOrca(set.machine),
    ...settingsFromOrca(set.process),
    ...settingsFromOrca(set.filament),
    orcaVendor: 'Acme',
    orcaMachine: PRINTER,
  };
  return { ...s, orcaBase: JSON.stringify({ settings: s, origin: [-100, -90] }) };
}

describe('OrcaSlicer profile files', () => {
  test('the printer list leaves out shared parents, and the search matches whole numbers', () => {
    expect(pickablePrinters('Acme', FILES['Acme.json'])).toEqual([{ vendor: 'Acme', name: PRINTER }]);
    const list = ['Creality Ender-3 V2 0.4 nozzle', 'Creality Ender-3 V2 0.6 nozzle', 'Creality Ender-5 0.4 nozzle'].map((name) => ({
      vendor: 'Creality',
      name,
    }));
    expect(searchPrinters(list, 'ender 3').map((p) => p.name)).toEqual([list[0].name, list[1].name]);
    expect(searchPrinters(list, '  ')).toEqual([]);
  });

  test('parents are merged, also from the shared filament library, and files are kept on disk', async () => {
    const set = await acme();
    expect(set.machine.gcode_flavor).toBe('klipper');
    expect(set.machine.name).toBe(PRINTER);
    expect(set.machine.inherits).toBeUndefined();
    expect(set.filament.hot_plate_temp).toEqual(['60']);
    expect(set.filament.nozzle_temperature).toEqual(['215']);
    // Without a plate type Orca would heat for a cool plate.
    expect(set.process.curr_bed_type).toBe('High Temp Plate');
    downloads = [];
    await acme();
    expect(downloads).toEqual([]);
  });

  test('only profiles made for the printer are offered', async () => {
    const o = await profiles().options('Acme', PRINTER);
    expect(o.processes).toEqual(['0.12mm Fine @Acme One', '0.20mm Standard @Acme One']);
    expect(o.defaultProcess).toBe('0.20mm Standard @Acme One');
    expect(o.filaments).toEqual(['Acme PLA']);
    await expect(profiles().set('Acme', PRINTER, '0.30mm Big @Acme One 0.8 nozzle', 'Acme PLA')).rejects.toThrow('not made for');
  });

  test('a name cannot lead outside the profile folder', async () => {
    await expect(profiles().resolve('../../secret', 'machine', 'x')).rejects.toThrow('Bad OrcaSlicer profile path');
    await expect(profiles().resolve('..', 'machine', 'x')).rejects.toThrow();
  });
});

describe('settings from and on top of OrcaSlicer profiles', () => {
  test('a picked profile fills the MeshSlice settings', async () => {
    const s = picked(await acme());
    expect([s.bedX, s.bedY, s.bedZ]).toEqual([200, 180, 240]);
    expect(s.flavor).toBe('klipper');
    expect(s.perimeters).toBe(3);
    // The filament's own retraction beats the printer's.
    expect(s.retractLength).toBe(0.5);
    // An automatic brim is Orca's choice for each part, not a fixed 5 mm brim.
    expect(s.adhesion).toBe('none');
    expect(sanitizeSettings(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });

  test('without changes the official profile goes out untouched', async () => {
    const set = await acme();
    const out = buildOfficialProfiles(set, picked(set));
    expect(out.process).toEqual({ ...set.process, type: 'process', from: 'system', instantiation: 'true' });
    expect(out.machine).toEqual({ ...set.machine, type: 'machine', from: 'system', instantiation: 'true' });
    expect(out.filaments).toEqual([{ ...set.filament, type: 'filament', from: 'system', instantiation: 'true' }]);
  });

  test('only what the user changed replaces official values', async () => {
    const set = await acme();
    const out = buildOfficialProfiles(set, { ...picked(set), layerHeight: 0.24, nozzleTemp: 205, retractLength: 1.1, acceleration: 9000 });
    expect(out.process.layer_height).toBe('0.24');
    expect(out.process.outer_wall_speed).toBe('120');
    expect(out.process.brim_type).toBe('auto_brim');
    expect(out.filaments[0].nozzle_temperature).toEqual(['205']);
    expect(out.filaments[0].filament_retraction_length).toEqual(['1.1']);
    // The printer's own limits stay.
    expect(Object.keys(out.machine).some((k) => k.startsWith('machine_max_'))).toBe(false);
    expect(out.machine.printable_area).toEqual(set.machine.printable_area);
  });

  test('two colors give two filaments of the picked profile', async () => {
    const set = await acme();
    const out = buildOfficialProfiles(set, picked(set), ['#ff0000', '#00ff00']);
    expect(out.filaments.map((f) => f.filament_colour)).toEqual([['#ff0000'], ['#00ff00']]);
    expect(out.filaments.map((f) => f.nozzle_temperature)).toEqual([['215'], ['215']]);
  });

  test('the generic profile sends the fields OrcaSlicer reads', () => {
    const p = buildOrcaProfiles({
      ...DEFAULT_SETTINGS,
      flavor: 'klipper',
      bedZ: 310,
      ironing: true,
      fuzzySkin: true,
      monotonicTop: true,
      bedTemp: 72,
    });
    expect(p.machine.gcode_flavor).toBe('klipper');
    expect(p.machine.printable_height).toBe('310');
    expect(p.process.ironing_type).toBe('top');
    expect(p.process.fuzzy_skin).toBe('external');
    expect(p.process.top_surface_pattern).toBe('monotonic');
    expect(p.process.curr_bed_type).toBe('High Temp Plate');
    expect(p.filament.cool_plate_temp).toEqual(['72']);
    // Names OrcaSlicer does not know must not come back.
    for (const dead of ['max_print_height', 'wall_infill_order', 'top_solid_infill_speed']) {
      expect(dead in p.machine || dead in p.process).toBe(false);
    }
  });
});

describe('the plate file for OrcaSlicer', () => {
  const box = () => getKernel().Manifold.cube([20, 20, 10]).translate([100, 100, 0]);
  /** The file stores its entries as they are or deflated; the model text is found by unpacking. */
  const text = (zip: Buffer, name: string): string => {
    const at = zip.indexOf(Buffer.from(name));
    if (at < 0) return '';
    const head = at - 30;
    const size = zip.readUInt32LE(head + 18);
    const from = at + name.length + zip.readUInt16LE(head + 28);
    const raw = zip.subarray(from, from + size);
    return zip.readUInt16LE(head + 8) === 8 ? Buffer.from(Bun.inflateSync(new Uint8Array(raw))).toString('utf8') : raw.toString('utf8');
  };
  const plate = (extra: object, engine: 'orca' | 'prusaslicer' = 'orca') =>
    buildPlate3mf({
      engine,
      objects: [{ name: 'Box', stl: manifoldsToBinarySTL([box()]), ...extra }],
      blockers: [],
      settings: DEFAULT_SETTINGS,
    });

  test('triangles share their corners, so curved parts keep all their layers', () => {
    for (const engine of ['orca', 'prusaslicer'] as const) {
      const model = text(plate({}, engine), '3D/3dmodel.model');
      expect(model.match(/<vertex /g)?.length).toBe(8);
      expect(model.match(/<triangle /g)?.length).toBe(12);
    }
  });

  test('parts, height ranges and layer heights are written', () => {
    const stl = manifoldsToBinarySTL([box()]);
    const zip = plate({
      parts: [
        { kind: 'negative', name: 'Hole', stl },
        { kind: 'modifier', name: 'Dense', stl, settings: { infillDensity: 90 } },
      ],
      heightRanges: [{ id: 'r', fromZ: 2, toZ: 4, layerHeight: 0.1, perimeters: 4, infillDensity: 50, infillPattern: 'grid' }],
      layerProfile: [0, 0.2, 10, 0.2],
    });
    const config = text(zip, 'Metadata/model_settings.config');
    expect(config).toContain('subtype="negative_part"');
    expect(config).toContain('subtype="modifier_part"');
    expect(config).toContain('key="sparse_infill_density" value="90%"');
    expect(text(zip, 'Metadata/layer_config_ranges.xml')).toContain('<range min_z="2" max_z="4">');
    expect(text(zip, 'Metadata/layer_heights_profile.txt')).toContain('object_id=1|0.000000;0.200000;10.000000;0.200000');
  });

  test('the layer plan becomes steps that end at the top of the object', () => {
    const plan = planLayers(
      10,
      {
        ...DEFAULT_SETTINGS,
        layerHeight: 0.2,
        firstLayerHeight: 0.3,
        variableLayerHeight: true,
        layerHeightBands: [{ id: 'b', fromZ: 4, toZ: 6, layerHeight: 0.1 }],
      },
      [{ manifold: box() }],
    );
    const p = orcaLayerProfile(plan, 10);
    expect(p.slice(0, 4)).toEqual([0, 0.3, 0.3, 0.3]);
    expect(p[p.length - 2]).toBe(10);
    expect(p.filter((_, i) => i % 2 === 1).some((h) => Math.abs(h - 0.1) < 1e-9)).toBe(true);
    for (let i = 2; i < p.length; i += 2) expect(p[i]).toBeGreaterThanOrEqual(p[i - 2]);
  });
});

test('the generic profile uses relative extrusion, which the prime tower needs', () => {
  const p = buildOrcaProfiles({ ...DEFAULT_SETTINGS, primeTower: true }, ['#aaaaaa', '#bbbbbb']);
  expect(p.process.enable_prime_tower).toBe('1');
  expect(p.machine.use_relative_e_distances).toBe('1');
  expect(p.machine.before_layer_change_gcode).toContain('G92 E0');
});

test('painted models keep their colors and the others share one filament', () => {
  const paint = [{ color: '#111111', positions: new Float32Array(9) }];
  const list = [{ color: '#aaaaaa' }, { color: '#bbbbbb', paint }, { color: '#cccccc', paint: [] }];
  expect(filamentColors(list, false)).toEqual(['#bbbbbb', '#bbbbbb', '#bbbbbb']);
  expect(filamentColors(list, true)).toEqual(['#aaaaaa', '#bbbbbb', '#cccccc']);
});

test('a floating model goes to OrcaSlicer with the layer plan of its place on the bed', async () => {
  const sent: { layerProfile?: number[] }[][] = [];
  const st = useStore.getState();
  // Test files can share one store: start with an empty plate.
  useStore.setState({ objects: [], selectedId: null, selectedIds: [], notice: null });
  (globalThis as { window?: unknown }).window = {
    api: {
      runSlicer: async (req: { objects: { layerProfile?: number[] }[] }) => (
        sent.push(req.objects), { ok: true, gcode: 'G92 E0\n;LAYER_CHANGE\n;Z:0.2\nG1 X0 Y0 Z0.2\nG1 X10 Y0 E1\n' }
      ),
    },
  };
  try {
    st.addShape('sphere');
    const id = useStore.getState().objects.at(-1)!.id;
    const z = useStore.getState().objects.at(-1)!.position[2];
    st.setSettings({ engine: 'orca', externalPath: '/x/orca-slicer', orcaMachine: '', adaptiveLayers: true });
    await useStore.getState().sliceNow();
    st.updateTransform(id, { position: [110, 110, z + 15] });
    await useStore.getState().sliceNow();
  } finally {
    delete (globalThis as { window?: unknown }).window;
    useStore.getState().setSettings({ adaptiveLayers: false });
  }
  expect(useStore.getState().notice?.text ?? '').toContain('above the bed');
  expect(sent[1][0].layerProfile!.map((v) => v.toFixed(3))).toEqual(sent[0][0].layerProfile!.map((v) => v.toFixed(3)));
});

describe('results from OrcaSlicer', () => {
  const GCODE = [
    ';LAYER_CHANGE',
    ';Z:0.2',
    'M83',
    'G1 X0 Y0',
    ';TYPE:Outer wall',
    'G1 X10 Y0 E1',
    'G1 X10 Y10 E1',
    'G1 X0 Y0',
    ';TYPE:Inner wall',
    'G1 X5 Y5 E1',
    ';LAYER_CHANGE',
    ';Z:0.4',
    'G1 X3 Y4',
    ';TYPE:Outer wall',
    'G1 X10 Y0 E1',
    '; filament used [mm] = 1000.00, 500.00',
    '; estimated printing time (normal mode) = 1d 2h 3m 4s',
    '',
  ].join('\n');

  test('its own time and filament numbers are shown', () => {
    const st = externalStats(GCODE, parseGcode(GCODE), 1.75);
    expect(st.timeSec).toBe(86400 + 2 * 3600 + 3 * 60 + 4);
    expect(st.filamentMm).toBe(1500);
    expect(st.layers).toBe(2);
  });

  test('a seam is where an outer wall starts, and a centered printer is moved onto the plate', () => {
    const p = parseGcode(GCODE);
    expect([...p.seams!].map((v) => Math.round(v * 10) / 10)).toEqual([0, 0, 0.2, 3, 4, 0.4]);
    expect(p.layers.map((l) => l.seamStart)).toEqual([0, 1]);
    shiftPreview(p, 100, 90);
    expect([p.segments[0], p.segments[1]]).toEqual([100, 90]);
    expect(p.seams![2]).toBeCloseTo(0.2, 5);
    expect(bedOrigin({ printable_area: ['-100x-90', '100x90'] })).toEqual([-100, -90]);
  });

  test('Bambu markers give layers, line types, heights, the total time and the pause', () => {
    const g = [
      '; model printing time: 17m 56s; total estimated time: 25m 12s',
      'M83',
      '; CHANGE_LAYER',
      '; Z_HEIGHT: 0.2',
      'G1 X0 Y0 Z0.2',
      '; FEATURE: Outer wall',
      'G1 X10 Y0 E1',
      '; CHANGE_LAYER',
      '; Z_HEIGHT: 0.4',
      'G1 X1 Y1 Z0.4',
      '; FEATURE: Support interface',
      'G1 X10 Y1 E1',
      '',
    ].join('\n');
    const p = parseGcode(g);
    expect(p.layers.map((l) => l.z)).toEqual([0.2, 0.4]);
    expect([...p.segFeatures!].map((f) => FEATURES[f])).toEqual(['Wall-Outer', 'Support']);
    expect(externalStats(g, p, 1.75).timeSec).toBe(25 * 60 + 12);
    const paused = postProcessGcode(g, { ...DEFAULT_SETTINGS, pauseAtZ: 0.4 }).split('\n');
    const pause = paused.findIndex((l) => /^(M600|M0|M25|M601|PAUSE)/.test(l));
    expect(pause).toBeGreaterThan(paused.indexOf('; Z_HEIGHT: 0.4'));
    expect(pause).toBeLessThan(paused.indexOf('G1 X10 Y1 E1'));
  });

  test('warnings and the reason of a failure come from the log', () => {
    const line =
      'default_status_callback: percent=-1, warning_step=7, message=It seems object Bridge has a floating cantilever. Please re-orient the object., message_type=2';
    const log = `[2026-12-29] [0x1] [debug]   ${line}\n[2026-12-29] [0x1] [debug]   ${line}\n[2026-12-29] [0x1] [error]   plate 1: Nothing to be sliced\n`;
    expect(readOrcaLog(log)).toEqual({
      warnings: ['It seems object Bridge has a floating cantilever. Please re-orient the object.'],
      error: 'plate 1: Nothing to be sliced',
    });
  });
});

describe('picking profiles in the app', () => {
  const g = globalThis as { window?: unknown };
  const withApi = async (api: object, job: () => Promise<void>) => {
    const old = g.window;
    g.window = { api };
    try {
      await job();
    } finally {
      if (old === undefined) delete g.window;
      else g.window = old;
    }
  };
  const api = {
    orcaOptions: async (v: string, p: string) => ({ ok: true, data: await profiles().options(v, p) }),
    orcaProfileSet: async (v: string, p: string, q: string, f: string) => ({ ok: true, data: await profiles().set(v, p, q, f) }),
  };
  const st = () => useStore.getState();
  const reset = () =>
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS },
      orcaOptions: null,
      busy: false,
      setupOpen: false,
      setupSeen: false,
      dirty: false,
      objects: [],
      past: [],
      future: [],
    });

  test('a printer fills the settings; another quality keeps the changed temperature', async () => {
    reset();
    await withApi(api, async () => {
      await st().pickOrcaPrinter({ vendor: 'Acme', name: PRINTER });
      expect(st().orcaError).toBe('');
      expect(st().settings.orcaMachine).toBe(PRINTER);
      expect(st().settings.bedX).toBe(200);
      st().setSettings({ nozzleTemp: 201 });
      await st().pickOrcaProcess('0.12mm Fine @Acme One');
    });
    const s = st().settings;
    expect(s.layerHeight).toBe(0.12);
    expect(s.nozzleTemp).toBe(201);
    const out = buildOfficialProfiles(await acme('0.12mm Fine @Acme One'), s);
    expect(out.process.layer_height).toBe('0.12');
    expect(out.filaments[0].nozzle_temperature).toEqual(['201']);
    // One of MeshSlice's own printers takes over again.
    st().applyPrinterPreset('prusa-xl');
    expect(st().settings.orcaMachine).toBe('');
    reset();
  });

  test('a failed download is shown and changes nothing', async () => {
    reset();
    await withApi({ orcaOptions: async () => ({ ok: false, error: 'No internet.' }) }, () =>
      st().pickOrcaPrinter({ vendor: 'Acme', name: PRINTER }),
    );
    expect(st().orcaError).toBe('No internet.');
    expect(st().orcaBusy).toBe(false);
    expect(st().settings.orcaMachine).toBe('');
    reset();
  });

  test('the first setup does not mark the project as changed', async () => {
    reset();
    useStore.setState({ setupOpen: true, settings: { ...DEFAULT_SETTINGS, engine: 'builtin' } });
    await withApi(api, async () => {
      await st().pickOrcaPrinter({ vendor: 'Acme', name: PRINTER });
      expect(st().settings.orcaMachine).toBe(PRINTER);
      expect(st().dirty).toBe(false);
    });
    st().finishSetup('orca');
    expect(st().settings.engine).toBe('orca');
    expect(st().setupSeen).toBe(true);
    expect(st().dirty).toBe(false);
    // A later profile change in a project still marks it as changed.
    await withApi(api, () => st().pickOrcaProcess('0.12mm Fine @Acme One'));
    expect(st().dirty).toBe(true);
    reset();
  });

  test('OrcaSlicer is the default, and Slice opens the setup when it is not installed', async () => {
    reset();
    expect(DEFAULT_SETTINGS.engine).toBe('orca');
    await withApi({ slicerDownloads: async () => [], detectSlicers: async () => [] }, async () => {
      await st().sliceNow();
    });
    expect(st().setupOpen).toBe(true);
    expect(st().busy).toBe(false);
    st().finishSetup('builtin');
    expect(st().setupOpen).toBe(false);
    expect(st().setupSeen).toBe(true);
    expect(st().settings.engine).toBe('builtin');
    reset();
  });

  test('Quick preview uses the built-in slicer once and keeps the chosen engine', async () => {
    reset();
    st().addShape('box');
    await st().sliceNow('builtin');
    expect(st().sliceSource).toBe('Built-in');
    expect(st().settings.engine).toBe('orca');
    reset();
  });
});
