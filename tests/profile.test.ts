import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { setKernel } from '../src/core/kernel';
import { exportSettingsText, parseProfileFile } from '../src/core/profile';
import { DEFAULT_SETTINGS, FLAVOR_END_GCODE, FLAVOR_START_GCODE, type PrintSettings } from '../src/core/types';
import { useStore } from '../src/renderer/store';

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

const PRUSA_INI = `
# PrusaSlicer config export
bed_shape = 0x0,250x0,250x210,0x210
max_print_height = 220
nozzle_diameter = 0.6
gcode_flavor = klipper

[filament:PLA]
filament_diameter = 1.75
temperature = 215
first_layer_temperature = 220
bed_temperature = 60
first_layer_bed_temperature = 65

[print:0.20mm]
layer_height = 0.2
first_layer_height = 0.3
perimeters = 3
top_solid_layers = 5
bottom_solid_layers = 4
fill_density = 25%
fill_pattern = grid
brim_width = 5
skirts = 2
skirt_distance = 8
support_material = 1
perimeter_speed = 45
infill_speed = 80
solid_infill_speed = 70
first_layer_speed = 20
travel_speed = 150
retract_length = 0.8
retract_speed = 35
retract_lift = 0.2
`;

const ORCA_JSON = JSON.stringify({
  type: 'process',
  name: '0.20mm Standard',
  layer_height: '0.2',
  initial_layer_print_height: '0.3',
  wall_loops: '2',
  top_shell_layers: '5',
  bottom_shell_layers: '3',
  sparse_infill_density: '15%',
  sparse_infill_pattern: 'gyroid',
  enable_support: '1',
  line_width: '0.42',
  inner_wall_speed: '150',
  sparse_infill_speed: '200',
  internal_solid_infill_speed: '150',
  initial_layer_speed: '30',
  travel_speed: '400',
  default_acceleration: '5000',
  retraction_length: ['0.8'],
  nozzle_temperature: ['220'],
  hot_plate_temp: ['60'],
  printable_area: ['0x0', '256x0', '256x256', '0x256'],
  printable_height: '256',
  nozzle_diameter: ['0.4'],
  print_flow_ratio: '1.05',
});

describe('profile import parsing', () => {
  test('PrusaSlicer .ini fields map to MeshSlice settings', () => {
    const res = parseProfileFile(PRUSA_INI, 'prusa.ini');
    expect(res.source).toBe('PrusaSlicer profile');
    expect(res.patch).toMatchObject({
      bedX: 250,
      bedY: 210,
      bedZ: 220,
      nozzle: 0.6,
      flavor: 'klipper',
      filamentDiameter: 1.75,
      nozzleTemp: 220,
      bedTemp: 65,
      layerHeight: 0.2,
      firstLayerHeight: 0.3,
      perimeters: 3,
      topLayers: 5,
      bottomLayers: 4,
      infillDensity: 25,
      infillPattern: 'grid',
      brimWidth: 5,
      adhesion: 'brim',
      skirtLoops: 2,
      skirtDistance: 8,
      support: true,
      wallSpeed: 45,
      infillSpeed: 80,
      solidSpeed: 70,
      firstLayerSpeed: 20,
      travelSpeed: 150,
      retractLength: 0.8,
      retractSpeed: 35,
      zHop: 0.2,
    });
    expect(res.count).toBe(Object.keys(res.patch).length);
    expect(res.count).toBe(28);
  });

  test('OrcaSlicer .json fields map to MeshSlice settings', () => {
    const res = parseProfileFile(ORCA_JSON, 'orca.json');
    expect(res.source).toBe('OrcaSlicer profile');
    expect(res.patch).toMatchObject({
      layerHeight: 0.2,
      firstLayerHeight: 0.3,
      perimeters: 2,
      topLayers: 5,
      bottomLayers: 3,
      infillDensity: 15,
      infillPattern: 'gyroid',
      support: true,
      lineWidth: 0.42,
      wallSpeed: 150,
      infillSpeed: 200,
      solidSpeed: 150,
      firstLayerSpeed: 30,
      travelSpeed: 400,
      acceleration: 5000,
      retractLength: 0.8,
      nozzleTemp: 220,
      bedTemp: 60,
      bedX: 256,
      bedY: 256,
      bedZ: 256,
      nozzle: 0.4,
      flow: 105,
    });
  });

  test('all infill pattern names map to MeshSlice patterns', () => {
    const cases: [string, string][] = [
      ['gyroid', 'gyroid'],
      ['cubic', 'cubic'],
      ['adaptivecubic', 'adaptivecubic'],
      ['adaptive cubic', 'adaptivecubic'],
      ['honeycomb', 'honeycomb'],
      ['triangles', 'triangles'],
      ['tri-hexagon', 'trihexagon'],
      ['lightning', 'lightning'],
      ['grid', 'grid'],
      ['rectilinear', 'lines'],
      ['concentric', 'concentric'],
    ];
    for (const [name, id] of cases) {
      expect(parseProfileFile(`fill_pattern = ${name}\n`).patch.infillPattern).toBe(id);
      expect(parseProfileFile(JSON.stringify({ sparse_infill_pattern: name }), 'p.json').patch.infillPattern).toBe(id);
    }
  });

  test('patterns, flavors and percent speeds are handled', () => {
    expect(parseProfileFile('fill_pattern = rectilinear\ngcode_flavor = reprapfirmware\n').patch).toEqual({
      infillPattern: 'lines',
      flavor: 'reprap',
    });
    expect(parseProfileFile('fill_pattern = concentric\n').patch.infillPattern).toBe('concentric');
    expect(parseProfileFile('gcode_flavor = klipper\n').patch.flavor).toBe('klipper');
    expect(parseProfileFile('first_layer_speed = 50%\nlayer_height = 0.25\n').patch).toEqual({
      layerHeight: 0.25,
    });
  });

  test('adhesion follows brim or skirt values only when the profile states them', () => {
    expect(parseProfileFile('skirts = 2\nbrim_width = 0\n').patch).toMatchObject({ adhesion: 'skirt', skirtLoops: 2 });
    expect(parseProfileFile('brim_width = 5\nskirts = 1\n').patch).toMatchObject({
      adhesion: 'brim',
      brimWidth: 5,
      skirtLoops: 1,
    });
    expect(parseProfileFile('layer_height = 0.2\n').patch.adhesion).toBeUndefined();
  });

  test('values out of range are clamped and zero stays off where allowed', () => {
    const res = parseProfileFile('bed_shape = 0x0,9000x0,9000x9000,0x9000\nnozzle_diameter = 9\nperimeters = 0\nbrim_width = 0\n');
    expect(res.patch.bedX).toBe(2000);
    expect(res.patch.bedY).toBe(2000);
    expect(res.patch.nozzle).toBe(2);
    expect(res.patch.perimeters).toBe(0);
    expect(res.patch.brimWidth).toBe(0);
  });

  test('MeshSlice settings export reads back without the engine and program path', () => {
    const custom: PrintSettings = {
      ...DEFAULT_SETTINGS,
      bedX: 300,
      layerHeight: 0.28,
      pauseAtZ: 12,
      layerChangeGcode: 'M117 hi',
      engine: 'orca',
      externalPath: '/other/machine/OrcaSlicer',
    };
    const text = exportSettingsText(custom);
    const json = JSON.parse(text) as { format: string; settings: PrintSettings };
    expect(json.format).toBe('meshslice-settings');
    // The file keeps all settings, but import leaves the machine's engine and path alone.
    expect(json.settings.engine).toBe('orca');
    const res = parseProfileFile(text);
    expect(res.source).toBe('MeshSlice Studio settings');
    expect(res.patch).toMatchObject({ bedX: 300, layerHeight: 0.28, pauseAtZ: 12, layerChangeGcode: 'M117 hi' });
    expect(res.patch.engine).toBeUndefined();
    expect(res.patch.externalPath).toBeUndefined();
    expect(res.count).toBe(Object.keys(DEFAULT_SETTINGS).length - 2);
  });

  test('empty, broken and unknown files give clear errors', () => {
    expect(() => parseProfileFile('', 'x.ini')).toThrow('The file is empty.');
    expect(() => parseProfileFile('{ not json', 'x.json')).toThrow('not valid JSON');
    expect(() => parseProfileFile('{ "name": "my profile" }', 'x.json')).toThrow('no settings that MeshSlice Studio can read');
    expect(() => parseProfileFile('hello world\n', 'x.ini')).toThrow('no settings that MeshSlice Studio can read');
  });
});

describe('settings profile store actions', () => {
  let importFile: { name: string; path: string; content: string } | null;
  let exportResult: string | null;
  let exportError: string | null;
  let importThrows: boolean;
  const exportCalls: { defaultName: string; content: string }[] = [];

  const reset = (): void => {
    useStore.setState({
      objects: [],
      selectedIds: [],
      settings: { ...DEFAULT_SETTINGS },
      preview: null,
      gcode: null,
      sliceStats: null,
      sliceSource: null,
      mode: 'model',
      busy: false,
      busyText: '',
      notice: null,
      past: [],
      future: [],
      projectName: 'desk',
    });
  };

  beforeEach(() => {
    importFile = null;
    exportResult = null;
    exportError = null;
    importThrows = false;
    exportCalls.length = 0;
    Object.defineProperty(globalThis, 'window', {
      value: {
        api: {
          importSettings: async () => {
            if (importThrows) throw new Error('The file could not be read.');
            return importFile;
          },
          exportSettings: async (defaultName: string, content: string) => {
            if (exportError) throw new Error(exportError);
            exportCalls.push({ defaultName, content });
            return exportResult;
          },
        },
      },
      configurable: true,
      writable: true,
    });
    reset();
  });

  afterAll(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  test('import applies the profile, keeps stock templates in step with a new flavor, and can be undone', async () => {
    importFile = { name: 'prusa.ini', path: '/tmp/prusa.ini', content: PRUSA_INI };
    await useStore.getState().importSettingsProfile();
    const st = useStore.getState();
    expect(st.settings.bedX).toBe(250);
    expect(st.settings.nozzleTemp).toBe(220);
    expect(st.settings.flavor).toBe('klipper');
    expect(st.settings.startGcode).toBe(FLAVOR_START_GCODE.klipper);
    expect(st.settings.endGcode).toBe(FLAVOR_END_GCODE.klipper);
    expect(st.notice?.kind).toBe('info');
    expect(st.notice?.text).toContain('Imported');
    expect(st.notice?.text).toContain('PrusaSlicer profile');
    expect(st.notice?.text).toContain('prusa.ini');
    expect(st.past.length).toBe(1);
    st.undo();
    expect(useStore.getState().settings.bedX).toBe(DEFAULT_SETTINGS.bedX);
    expect(useStore.getState().settings.flavor).toBe(DEFAULT_SETTINGS.flavor);
  });

  test('a MeshSlice settings file does not change the engine or the slicer program path', async () => {
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, engine: 'builtin', externalPath: '' } });
    const file = exportSettingsText({ ...DEFAULT_SETTINGS, bedX: 330, engine: 'orca', externalPath: '/other/machine/OrcaSlicer' });
    importFile = { name: 'meshslice-settings.json', path: '/tmp/s.json', content: file };
    await useStore.getState().importSettingsProfile();
    const st = useStore.getState();
    expect(st.settings.bedX).toBe(330);
    expect(st.settings.engine).toBe('builtin');
    expect(st.settings.externalPath).toBe('');
  });

  test('a custom start G-code template is not replaced by a flavor in the profile', async () => {
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, startGcode: '; my custom start' } });
    importFile = { name: 'prusa.ini', path: '/tmp/prusa.ini', content: PRUSA_INI };
    await useStore.getState().importSettingsProfile();
    const st = useStore.getState();
    expect(st.settings.flavor).toBe('klipper');
    expect(st.settings.startGcode).toBe('; my custom start');
    expect(st.settings.endGcode).toBe(FLAVOR_END_GCODE.klipper);
  });

  test('a canceled dialog changes nothing', async () => {
    importFile = null;
    await useStore.getState().importSettingsProfile();
    const st = useStore.getState();
    expect(st.settings).toEqual(DEFAULT_SETTINGS);
    expect(st.notice).toBeNull();
    expect(st.past.length).toBe(0);
  });

  test('a file with no usable settings shows an error and keeps the settings', async () => {
    importFile = { name: 'bad.ini', path: '/tmp/bad.ini', content: 'nothing here\n' };
    await useStore.getState().importSettingsProfile();
    const st = useStore.getState();
    expect(st.notice?.kind).toBe('error');
    expect(st.notice?.text).toContain('no settings that MeshSlice Studio can read');
    expect(st.settings).toEqual(DEFAULT_SETTINGS);
    expect(st.past.length).toBe(0);
  });

  test('a file read error shows an error notice', async () => {
    importThrows = true;
    await useStore.getState().importSettingsProfile();
    expect(useStore.getState().notice?.kind).toBe('error');
    expect(useStore.getState().notice?.text).toContain('could not be read');
  });

  test('export writes the current settings and shows the path', async () => {
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, bedX: 310, layerHeight: 0.25 } });
    exportResult = '/tmp/desk-settings.json';
    await useStore.getState().exportSettingsProfile();
    expect(exportCalls.length).toBe(1);
    expect(exportCalls[0].defaultName).toBe('desk-settings');
    const json = JSON.parse(exportCalls[0].content) as { format: string; settings: PrintSettings };
    expect(json.format).toBe('meshslice-settings');
    expect(json.settings.bedX).toBe(310);
    expect(json.settings.layerHeight).toBe(0.25);
    expect(useStore.getState().notice?.text).toContain('/tmp/desk-settings.json');
  });

  test('a canceled export shows no notice and an export error shows an error', async () => {
    exportResult = null;
    await useStore.getState().exportSettingsProfile();
    expect(useStore.getState().notice).toBeNull();
    exportError = 'The disk is full.';
    await useStore.getState().exportSettingsProfile();
    expect(useStore.getState().notice?.kind).toBe('error');
    expect(useStore.getState().notice?.text).toContain('disk is full');
  });
});
