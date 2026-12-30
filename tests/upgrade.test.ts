import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import Module, { type Manifold } from 'manifold-3d';
import { setKernel } from '../src/core/kernel';
import { slice, type SliceObject } from '../src/core/slicer';
import { DEFAULT_SETTINGS, type PrintSettings } from '../src/core/types';
import { sanitizeSettings, deserializeProject, serializeProject } from '../src/core/project';
import { summarizeGcode, gcodeTimeSeconds, gcodeFilamentMm } from '../src/core/gcodeFile';
import { buildConfigIni, buildOrcaProfiles } from '../electron/external-slicer';
import { manifoldsToBinarySTL } from '../src/core/stl';
import { getKernel as kernel } from '../src/core/kernel';

beforeAll(async () => {
  const wasm = await Module({ locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm') });
  wasm.setup();
  setKernel(wasm);
});

const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

function settings(patch: Partial<PrintSettings> = {}): PrintSettings {
  return sanitizeSettings({ ...DEFAULT_SETTINGS, ...patch });
}

function box(x: number, y: number, z: number, w = 20, d = 20, h = 10): Manifold {
  return kernel()
    .Manifold.cube([w, d, h], true)
    .translate([x, y, z + h / 2]);
}

function obj(id: string, name: string, manifold: Manifold, color = '#6ea8fe'): SliceObject {
  return { id, name, manifold, color };
}

describe('support, wall and raft upgrade options', () => {
  test('support headers carry style, interface pattern, placement and raft', () => {
    const model = box(110, 110, 0, 30, 30, 10);
    // Add a floating cap so support is planned under it.
    const cap = box(110, 110, 14, 40, 20, 4);
    const solid = model.add(box(110, 110, 10, 8, 8, 4)).add(cap);
    for (const style of ['organic', 'tree', 'snug', 'normal', 'hybrid', 'grid'] as const) {
      const res = slice(
        [obj('a', 'Part', solid)],
        settings({
          support: true,
          supportStyle: style,
          supportInterfacePattern: 'concentric',
          supportPlacement: 'buildplate',
          raft: true,
          raftLayers: 3,
          raftExpansion: 4,
        }),
      );
      expect(res.gcode).toContain(`support_style=${style} interface_pattern=concentric placement=buildplate`);
      expect(res.gcode).toContain('raft=1 layers=3 expansion=4');
      expect(res.gcode).toContain(';TYPE:Raft');
    }
  });

  test('wall tools appear in the header and slice cleanly', () => {
    const res = slice(
      [obj('a', 'Part', box(110, 110, 0))],
      settings({
        wallGenerator: 'arachne',
        preciseWalls: true,
        scarfSeam: true,
        scarfLength: 2.5,
        polyholeCorrection: true,
        polyholeCompensation: 0.2,
      }),
    );
    expect(res.gcode).toContain('wall_generator=arachne precise_walls=true scarf_seam=true scarf_length=2.5');
    expect(res.gcode).toContain(';TYPE:Wall-Outer');
    expect(res.stats.layers).toBeGreaterThan(0);
  });

  test('sequential printing writes the mode or a fallback comment', () => {
    const a = obj('a', 'A', box(60, 110, 0, 20, 20, 10));
    const b = obj('b', 'B', box(160, 110, 0, 20, 20, 10));
    const seq = slice([a, b], settings({ printSequence: 'by-object' }));
    expect(seq.gcode).toContain('print_sequence=by-object objects=2');
    const fallback = slice([a, b], settings({ printSequence: 'by-object', support: true }));
    expect(fallback.gcode).toContain('print_sequence_fallback=by-layer (support needs by-layer)');
    expect(fallback.gcode).not.toContain('print_sequence=by-object');
    const raftFallback = slice([a, b], settings({ printSequence: 'by-object', raft: true }));
    expect(raftFallback.gcode).toContain('print_sequence_fallback=by-layer (raft needs by-layer)');
    const toolFallback = slice(
      [obj('a', 'A', box(60, 110, 0, 20, 20, 10), '#e5484d'), obj('b', 'B', box(160, 110, 0, 20, 20, 10), '#22c55e')],
      settings({ printSequence: 'by-object' }),
    );
    expect(toolFallback.gcode).toContain('print_sequence_fallback=by-layer (tool changes need by-layer)');
    expect(toolFallback.gcode).not.toContain('print_sequence=by-object');
  });

  test('one-object printing lifts and travels at safe Z between objects', () => {
    const a = obj('a', 'A', box(60, 110, 0, 20, 20, 10));
    const b = obj('b', 'B', box(160, 110, 0, 20, 20, 14));
    const res = slice([a, b], settings({ printSequence: 'by-object' }));
    const lines = res.gcode.split('\n');
    const start = lines.indexOf(';LAYER:50'); // first layer of the second object (0.2 mm layers, 10 mm tall)
    expect(start).toBeGreaterThan(-1);
    const block = lines.slice(start, start + 45);
    const liftAt = block.findIndex((l) => /^G0 Z(12\.|1[3-9]|[2-9]\d)/.test(l));
    expect(liftAt).toBeGreaterThan(-1);
    const xyAt = block.findIndex((l, i) => i > liftAt && /^G0 X[\d.-]+ Y[\d.-]+/.test(l));
    expect(xyAt).toBeGreaterThan(liftAt);
    const lowerAt = block.findIndex((l, i) => i > xyAt && /^G0 Z0\.300/.test(l));
    expect(lowerAt).toBeGreaterThan(xyAt);
    // No large downward Z move happens while the head is still over the finished first object.
    const pair = slice([a, b], settings({ printSequence: 'by-object' }));
    let curX = 0;
    let curY = 0;
    let curZ = 0;
    let downward = 0;
    for (const line of pair.gcode.split('\n')) {
      const move = /^G[01] .*?X([\d.-]+).*?Y([\d.-]+)/.exec(line) ?? null;
      if (move && !line.startsWith('G0 Z')) {
        curX = Number(move[1]);
        curY = Number(move[2]);
      }
      const zm = /^G0 Z([\d.]+)/.exec(line);
      if (zm) {
        const nz = Number(zm[1]);
        if (curZ - nz > 2) {
          downward++;
          expect(curX).toBeGreaterThan(140); // at the second object, not over the first
        }
        curZ = nz;
      }
    }
    expect(downward).toBe(1);
  });

  test('support styles and interface patterns make different toolpaths', () => {
    const cap = box(110, 110, 14, 40, 20, 4);
    const solid = box(110, 110, 0, 30, 30, 10)
      .add(box(110, 110, 10, 8, 8, 4))
      .add(cap);
    const run = (patch: Partial<PrintSettings>) => slice([obj('a', 'Part', solid)], settings({ support: true, ...patch })).gcode;
    const grid = run({ supportStyle: 'grid' });
    const normal = run({ supportStyle: 'normal' });
    const organic = run({ supportStyle: 'organic' });
    const tree = run({ supportStyle: 'tree' });
    expect(grid).not.toBe(normal);
    expect(organic).not.toBe(tree);
    const concentric = run({ supportStyle: 'snug', supportInterfacePattern: 'concentric' });
    const rect = run({ supportStyle: 'snug', supportInterfacePattern: 'rectilinear' });
    expect(concentric).not.toBe(rect);
  });

  test('multi-material writes per-tool values, purge, ooze and tool temperatures', () => {
    const a = obj('a', 'A', box(60, 110, 0), '#e5484d');
    const b = obj('b', 'B', box(160, 110, 0), '#22c55e');
    const res = slice(
      [a, b],
      settings({
        extruderTemps: [200, 230],
        extruderFlows: [90, 110],
        extruderRetractions: [0.5, 1.2],
        purgeLength: 4,
        oozeControl: true,
        primeTower: true,
      }),
    );
    expect(res.gcode).toContain('tool T0 color=#e5484d temp=200 flow=90 retract=0.5');
    expect(res.gcode).toContain('tool T1 color=#22c55e temp=230 flow=110 retract=1.2');
    expect(res.gcode).toContain('tool_change purge=4 ooze_control=1');
    expect(res.gcode).toContain('prime_tower=1');
    expect(res.gcode).toContain('M104 S200 ; set nozzle temp');
    expect(res.gcode).toContain('M109 S200 ; wait for nozzle');
    expect(res.gcode).toContain('T1 ; tool change');
    expect(res.gcode).toContain('M109 S230 ; tool temperature');
    // A single color plate still uses T0's own temperature.
    const one = slice([obj('a', 'A', box(110, 110, 0))], settings({ extruderTemps: [190] }));
    expect(one.gcode).toContain('M109 S190');
    // Two colors with one object at a time fall back to by layer.
    const seqMulti = slice([a, b], settings({ printSequence: 'by-object', primeTower: false }));
    expect(seqMulti.gcode).toContain('print_sequence_fallback=by-layer (tool changes need by-layer)');
  });
});

describe('new settings, external profiles and G-code files', () => {
  test('sanitize keeps new fields and project round-trip keeps them', () => {
    const s = settings({
      printerName: '  My Printer  ',
      printerType: 'resin',
      supportStyle: 'organic',
      supportInterfacePattern: 'grid',
      supportPlacement: 'buildplate',
      wallGenerator: 'arachne',
      printSequence: 'by-object',
      extruderTemps: [200, 220, 240],
      extruderFlows: [95, 100, 105],
      extruderRetractions: [0.5, 0.8, 1],
      purgeLength: 6,
      oozeControl: true,
      review: undefined as never,
    });
    expect(s.printerName).toBe('My Printer');
    expect(s.supportStyle).toBe('organic');
    expect(s.extruderTemps).toEqual([200, 220, 240]);
    const project = serializeProject(
      [
        {
          id: 'a',
          name: 'A',
          color: '#888888',
          manifold: box(110, 110, 0),
          position: [0, 0, 0],
          rotation: [0, 0, 0],
          scale: [1, 1, 1],
          visible: true,
        },
      ],
      s,
    );
    const back = deserializeProject(project);
    expect(back.settings.printerName).toBe('My Printer');
    expect(back.settings.printerType).toBe('resin');
    expect(back.settings.wallGenerator).toBe('arachne');
    expect(back.settings.extruderRetractions).toEqual([0.5, 0.8, 1]);
    expect(back.settings.supportPlacement).toBe('buildplate');
    expect(sanitizeSettings({ supportStyle: 'bad', printerType: 'bad', wallGenerator: 'bad' })).toMatchObject({
      supportStyle: 'grid',
      printerType: 'fdm',
      wallGenerator: 'classic',
    });
  });

  test('external profiles map printer name, new options and approximated layer heights', () => {
    const s = settings({
      printerName: 'Shop Printer',
      layerHeight: 0.2,
      minLayerHeight: 0.12,
      adaptiveLayers: true,
      support: true,
      supportStyle: 'organic',
      supportInterfacePattern: 'concentric',
      supportPlacement: 'buildplate',
      raft: true,
      raftLayers: 4,
      wallGenerator: 'arachne',
      scarfSeam: true,
      scarfLength: 3,
      preciseWalls: true,
      printSequence: 'by-object',
      purgeLength: 5,
      oozeControl: true,
      extruderTemps: [205, 225],
      extruderFlows: [95, 105],
      extruderRetractions: [0.6, 1.1],
    });
    const prusa = buildConfigIni('prusaslicer', s, ['#ff0000', '#00ff00']);
    expect(prusa).toContain('support_material_style = organic');
    expect(prusa).toContain('support_material_interface_pattern = concentric');
    expect(prusa).toContain('support_material_buildplate_only = 1');
    expect(prusa).toContain('raft_layers = 4');
    expect(prusa).toContain('perimeter_generator = arachne');
    expect(prusa).toContain('seam_slope_type = external');
    expect(prusa).toContain('seam_slope_min_length = 3');
    expect(prusa).toContain('complete_objects = 1');
    expect(prusa).toContain('ooze_prevention = 1');
    expect(prusa).toContain('variable_layer_height = 1');
    expect(prusa).toContain('min_layer_height = 0.12,0.12');
    expect(prusa).toContain('max_layer_height = 0.2,0.2');
    expect(prusa).toContain('temperature = 205,225');
    expect(prusa).toContain('retract_length = 0.6,1.1');
    const orca = buildOrcaProfiles(s, ['#ff0000', '#00ff00']);
    expect(orca.machine.name).toBe('Shop Printer');
    expect(orca.machine.printer_settings_id).toBe('Shop Printer');
    expect(orca.process.name).toBe('Shop Printer - MeshSlice');
    expect(orca.process.support_type).toBe('tree(auto)');
    expect(orca.process.support_style).toBe('organic');
    expect(orca.process.print_sequence).toBe('by object');
    expect(orca.process.support_interface_pattern).toBe('concentric');
    const plain = settings({ support: true });
    expect(buildOrcaProfiles(plain).process.support_type).toBe('normal(auto)');
    expect(buildOrcaProfiles(plain).process.print_sequence).toBe('by layer');
    const gridSupport = settings({ support: true, supportInterfacePattern: 'grid', printSequence: 'by-object' });
    expect(buildConfigIni('prusaslicer', gridSupport)).toContain('support_material_interface_pattern = auto');
    expect(buildOrcaProfiles(gridSupport).process.print_sequence).toBe('by object');
    expect(buildConfigIni('prusaslicer', settings({ support: true, supportStyle: 'hybrid' }))).toContain('support_material_style = tree');
    expect(orca.process.support_on_build_plate_only).toBe('1');
    expect(orca.process.raft_layers).toBe('4');
    expect(orca.process.wall_generator).toBe('arachne');
    expect(orca.process.precise_outer_wall).toBe('1');
    expect(orca.process.enable_prime_tower).toBe('1');
    expect(orca.machine.min_layer_height).toEqual(['0.12']);
    expect(orca.machine.max_layer_height).toEqual(['0.2']);
    expect(orca.filaments.length).toBe(2);
  });

  test('standalone G-code summary reads time and filament in both E modes', () => {
    const gcode = [
      '; generated by test',
      '; estimated printing time (normal mode) = 1h 2m 3s',
      'M82',
      'G1 X10 Y10 E5',
      'G1 X20 Y10 E8',
      'G92 E0',
      'G1 X30 Y10 E2',
      'M83',
      'G1 X40 Y10 E1.5',
      ';TIME:99',
    ].join('\n');
    expect(gcodeTimeSeconds(gcode)).toBe(3723);
    expect(gcodeFilamentMm(gcode)).toBeCloseTo(11.5, 5);
    const summary = summarizeGcode('test.gcode', gcode, 1.75, 1.24);
    expect(summary.name).toBe('test.gcode');
    expect(summary.timeSec).toBe(3723);
    expect(summary.segments).toBeGreaterThan(0);
    expect(summary.filamentMm).toBeCloseTo(11.5, 5);
    expect(summary.grams).toBeGreaterThan(0);
    expect(summary.bytes).toBeGreaterThan(0);
    const rel = summarizeGcode('rel.gcode', 'M83\nG1 X1 E2\nG1 X2 E3\n');
    expect(rel.filamentMm).toBe(5);
    expect(rel.timeSec).toBeNull();
    const fallback = summarizeGcode('t.gcode', ';TIME:42\nG1 X1 E1\n');
    expect(fallback.timeSec).toBe(42);
    // Retractions and matching unretracts do not add filament use.
    const withRetract = summarizeGcode(
      'r.gcode',
      ['M83', 'G1 X10 E5', 'G1 E-0.8', 'G1 X20 Y10', 'G1 E0.8', 'G1 X30 E1', 'G1 E-0.4', 'G1 E0.4'].join('\n'),
    );
    expect(withRetract.filamentMm).toBeCloseTo(6, 5);
  });
});

describe('headless batch CLI', () => {
  test('slices an STL, applies overrides, runs a post script and writes stats', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meshslice-batch-test-'));
    tmpDirs.push(dir);
    const stl = path.join(dir, 'cube.stl');
    fs.writeFileSync(stl, new Uint8Array(manifoldsToBinarySTL([box(10, 10, 0, 20, 20, 6)])));
    const post = path.join(dir, 'post.js');
    fs.writeFileSync(
      post,
      "import fs from 'node:fs';\nconst [inp, out] = process.argv.slice(2);\nfs.writeFileSync(out, fs.readFileSync(inp, 'utf8') + '; post-script-ok ' + envName() + '\\n');\nfunction envName(){ return process.env.MESHSLICE_NAME || ''; }\n",
    );
    const outDir = path.join(dir, 'out');
    const statsFile = path.join(dir, 'stats.json');
    const r = spawnSync(
      process.execPath,
      [
        'run',
        'scripts/batch.ts',
        stl,
        '--out',
        outDir,
        '--layer-height',
        '0.3',
        '--infill',
        '15',
        '--no-support',
        '--post',
        post,
        '--stats',
        statsFile,
        '--json',
      ],
      { cwd: process.cwd(), encoding: 'utf8' },
    );
    expect(r.status).toBe(0);
    const outPath = path.join(outDir, 'cube.gcode');
    expect(fs.existsSync(outPath)).toBe(true);
    const gcode = fs.readFileSync(outPath, 'utf8');
    expect(gcode).toContain('; post-script-ok cube');
    expect(gcode).toContain(';LAYER:');
    const summary = JSON.parse(fs.readFileSync(statsFile, 'utf8'));
    expect(summary.outputs.length).toBe(1);
    expect(summary.outputs[0].path).toBe(outPath);
    expect(summary.outputs[0].layers).toBeGreaterThan(10);
    expect(summary.outputs[0].grams).toBeGreaterThan(0);
    const bad = spawnSync(process.execPath, ['run', 'scripts/batch.ts', stl, '--set', 'notASetting=1'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toContain('Unknown setting');
  });

  test('resin settings write a mask job ZIP and refuse --post scripts', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meshslice-batch-resin-'));
    tmpDirs.push(dir);
    const stl = path.join(dir, 'cube.stl');
    fs.writeFileSync(stl, new Uint8Array(manifoldsToBinarySTL([box(10, 10, 0, 20, 20, 4)])));
    const outDir = path.join(dir, 'out');
    const r = spawnSync(
      process.execPath,
      [
        'run',
        'scripts/batch.ts',
        stl,
        '--out',
        outDir,
        '--set',
        'printerType=resin',
        '--set',
        'resinLayerHeight=0.5',
        '--set',
        'resinPixelSize=2',
        '--set',
        'resinLiftDistance=0',
        '--no-support',
        '--json',
      ],
      { cwd: process.cwd(), encoding: 'utf8' },
    );
    expect(r.status).toBe(0);
    const outPath = path.join(outDir, 'cube.resin.zip');
    expect(fs.existsSync(outPath)).toBe(true);
    const summary = JSON.parse(r.stdout);
    expect(summary.outputs[0].kind).toBe('resin');
    expect(summary.outputs[0].path).toBe(outPath);
    expect(summary.outputs[0].layers).toBe(8);
    expect(summary.outputs[0].volumeMl).toBeCloseTo(1.6, 1);
    const post = path.join(dir, 'post.js');
    fs.writeFileSync(
      post,
      "import fs from 'node:fs'; const [i, o] = process.argv.slice(2); fs.writeFileSync(o, fs.readFileSync(i, 'utf8'));\n",
    );
    const bad = spawnSync(
      process.execPath,
      ['run', 'scripts/batch.ts', stl, '--out', outDir, '--set', 'printerType=resin', '--post', post],
      { cwd: process.cwd(), encoding: 'utf8' },
    );
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toContain('resin jobs');
  });
});
