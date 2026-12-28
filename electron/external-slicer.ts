// External slicer support (OrcaSlicer / PrusaSlicer command line).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ExternalSlicer, ExternalSliceRequest, ExternalSliceResponse } from '../src/shared/api';
import type { ExternalEngine, InfillPattern, PrintSettings } from '../src/core/types';
import { endGcodeLines, startGcodeLines, toolTemplateValues } from '../src/core/gcode';
import { buildPlate3mf, needsPlate3mf, plateColors } from './three-mf';
import { installedSlicerPath } from './slicer-download';
import { engineForPath, SLICER_NAMES } from '../src/shared/slicer';

function platformPaths(platform: NodeJS.Platform): { engine: ExternalEngine; label: string; path: string }[] {
  const home = os.homedir();
  if (platform === 'darwin') {
    return [
      { engine: 'orca', label: 'OrcaSlicer', path: '/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer' },
      { engine: 'orca', label: 'OrcaSlicer', path: path.join(home, 'Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer') },
      { engine: 'prusaslicer', label: 'PrusaSlicer', path: '/Applications/PrusaSlicer.app/Contents/MacOS/PrusaSlicer' },
      { engine: 'prusaslicer', label: 'PrusaSlicer', path: '/Applications/Original Prusa Drivers/PrusaSlicer.app/Contents/MacOS/PrusaSlicer' },
      { engine: 'prusaslicer', label: 'PrusaSlicer', path: path.join(home, 'Applications/PrusaSlicer.app/Contents/MacOS/PrusaSlicer') },
    ];
  }
  if (platform === 'win32') {
    const pf = process.env['ProgramFiles'] ?? 'C:\\Program Files';
    const local = process.env['LOCALAPPDATA'] ?? '';
    return [
      { engine: 'orca', label: 'OrcaSlicer', path: path.join(pf, 'OrcaSlicer', 'orca-slicer.exe') },
      { engine: 'orca', label: 'OrcaSlicer', path: path.join(local, 'Programs', 'OrcaSlicer', 'orca-slicer.exe') },
      { engine: 'prusaslicer', label: 'PrusaSlicer', path: path.join(pf, 'Prusa3D', 'PrusaSlicer', 'prusa-slicer.exe') },
      { engine: 'prusaslicer', label: 'PrusaSlicer', path: path.join(pf, 'PrusaSlicer', 'prusa-slicer.exe') },
    ];
  }
  return [
    { engine: 'orca', label: 'OrcaSlicer', path: '/usr/bin/orca-slicer' },
    { engine: 'orca', label: 'OrcaSlicer', path: '/usr/local/bin/orca-slicer' },
    { engine: 'orca', label: 'OrcaSlicer', path: '/opt/orca-slicer/bin/orca-slicer' },
    { engine: 'prusaslicer', label: 'PrusaSlicer', path: '/usr/bin/prusa-slicer' },
    { engine: 'prusaslicer', label: 'PrusaSlicer', path: '/usr/local/bin/prusa-slicer' },
    { engine: 'prusaslicer', label: 'PrusaSlicer', path: '/opt/prusaslicer/bin/prusa-slicer' },
  ];
}

function candidatePaths(
  userDataDir: string | undefined,
  platform: NodeJS.Platform,
  arch: string,
): { engine: ExternalEngine; label: string; path: string }[] {
  // Copies downloaded inside MeshSlice come first, then installed apps.
  const downloaded: { engine: ExternalEngine; label: string; path: string }[] = [];
  if (userDataDir) {
    for (const engine of ['orca', 'prusaslicer'] as const) {
      const p = installedSlicerPath(userDataDir, engine, platform, arch);
      if (p) downloaded.push({ engine, label: SLICER_NAMES[engine], path: p });
    }
  }
  return [...downloaded, ...platformPaths(platform)];
}

export function detectExternalSlicers(
  userDataDir?: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): ExternalSlicer[] {
  const found: ExternalSlicer[] = [];
  const seen = new Set<string>();
  for (const c of candidatePaths(userDataDir, platform, arch)) {
    if (existsSync(c.path) && !seen.has(c.engine)) {
      seen.add(c.engine);
      found.push(c);
    }
  }
  return found;
}

function execFileP(
  exe: string,
  args: string[],
  timeoutMs: number,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err) });
      return;
    }
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }, timeoutMs);
    child.stdout?.on('data', (d) => (stdout += String(d)));
    child.stderr?.on('data', (d) => (stderr += String(d)));
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr + '\n' + String(err) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

const INFILL_NAME: Record<InfillPattern, string> = {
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

export function buildConfigIni(engine: ExternalEngine, s: PrintSettings, colors?: string[]): string {
  const lines: string[] = [];
  const set = (k: string, v: string | number) => lines.push(`${k} = ${v}`);
  // One filament per color: filament settings repeat for each extruder.
  const nFil = colors && colors.length > 1 ? colors.length : 1;
  // Each color is one filament/tool in the external slicer, so the templates get the same tool
  // count as the built-in engine (single-tool values for one color, else one tool per color).
  const toolValues = toolTemplateValues(s, nFil);
  const multi = (v: string | number) => (nFil > 1 ? Array(nFil).fill(String(v)).join(',') : String(v));
  const skirt = s.adhesion === 'skirt';
  const brim = s.adhesion === 'brim';
  set('layer_height', s.layerHeight);
  set('first_layer_height', s.firstLayerHeight);
  set('line_width', s.lineWidth);
  set('top_solid_layers', Math.round(s.topLayers));
  set('bottom_solid_layers', Math.round(s.bottomLayers));
  set('perimeters', Math.round(s.perimeters));
  set('fill_density', `${Math.round(s.infillDensity)}%`);
  set('fill_pattern', INFILL_NAME[s.infillPattern]);
  set('nozzle_diameter', multi(s.nozzle));
  set('filament_diameter', multi(s.filamentDiameter));
  set('temperature', multi(Math.round(s.nozzleTemp)));
  set('first_layer_temperature', multi(Math.round(s.nozzleTemp)));
  set('bed_temperature', multi(Math.round(s.bedTemp)));
  set('first_layer_bed_temperature', multi(Math.round(s.bedTemp)));
  set('perimeter_speed', s.wallSpeed);
  set('infill_speed', s.infillSpeed);
  set('solid_infill_speed', s.solidSpeed);
  set('first_layer_speed', s.firstLayerSpeed);
  set('travel_speed', s.travelSpeed);
  set('skirt_distance', s.skirtDistance);
  // Start / end G-code: placeholders expanded, newlines escaped for the ini file.
  // No quotes: PrusaSlicer keeps quote marks in the G-code it writes.
  const startGcode = iniMultiline(startGcodeLines(s, toolValues).join('\n'));
  const endGcode = iniMultiline(endGcodeLines(s, toolValues).join('\n'));
  const supportSpacing = s.lineWidth / Math.max(0.05, s.supportDensity / 100);
  if (engine === 'orca') {
    set('wall_loops', Math.round(s.perimeters));
    set('wall_infill_order', s.wallOrder === 'outer-first' ? 'outer wall/inner wall/infill' : 'inner wall/outer wall/infill');
    set('seam_position', s.seamPosition);
    set('gap_fill_target', s.gapFill ? 'everywhere' : 'nowhere');
    set('gap_infill_speed', s.solidSpeed);
    set('sparse_infill_density', `${Math.round(s.infillDensity)}%`);
    set('sparse_infill_pattern', INFILL_NAME[s.infillPattern]);
    set('nozzle_temperature', Math.round(s.nozzleTemp));
    set('inner_wall_speed', s.wallSpeed);
    set('outer_wall_speed', s.wallSpeed);
    set('sparse_infill_speed', s.infillSpeed);
    set('internal_solid_infill_speed', s.solidSpeed);
    set('top_solid_infill_speed', s.solidSpeed);
    set('skirt_loops', skirt ? Math.round(s.skirtLoops) : 0);
    set('fan_max_speed', Math.round(s.fanPercent));
    set('close_fan_the_first_x_layers', Math.round(s.fanFromLayer));
    set('default_acceleration', s.acceleration);
    set('outer_wall_acceleration', s.acceleration);
    set('inner_wall_acceleration', s.acceleration);
    set('sparse_infill_acceleration', s.acceleration);
    set('internal_solid_infill_acceleration', s.acceleration);
    set('initial_layer_acceleration', s.acceleration);
    set('travel_acceleration', s.acceleration);
    set('enable_arc_fitting', 0);
    set('machine_start_gcode', startGcode);
    set('machine_end_gcode', endGcode);
    set('enable_support', s.support ? 1 : 0);
    set('support_threshold_angle', Math.round(s.supportOverhangAngle));
    set('support_base_pattern_sparse', 'grid');
    set('support_interface_top_layers', Math.round(s.supportInterfaceLayers));
    set('support_object_xy_distance', s.supportGap);
    set('support_line_width', s.lineWidth);
    set('support_speed', s.supportSpeed);
    set('brim_type', brim ? 'outer_only' : 'no_brim');
    set('brim_width', brim ? s.brimWidth : 0);
  } else {
    // Bed starts at 0,0 so object plate coordinates are kept as they are.
    set('bed_shape', `0x0,${s.bedX}x0,${s.bedX}x${s.bedY},0x${s.bedY}`);
    // Classic walls: gap_fill_enabled only has an effect with this generator.
    set('perimeter_generator', 'classic');
    set('external_perimeters_first', s.wallOrder === 'outer-first' ? 1 : 0);
    set('seam_position', s.seamPosition);
    set('gap_fill_enabled', s.gapFill ? 1 : 0);
    set('extrusion_multiplier', multi(s.flow / 100));
    set('skirts', skirt ? Math.round(s.skirtLoops) : 0);
    set('retract_length', multi(s.retract ? s.retractLength : 0));
    set('retract_speed', multi(s.retractSpeed));
    set('retract_lift', multi(s.retract ? s.zHop : 0));
    set('retract_before_travel', multi(s.retract ? s.retractMinTravel : 0));
    set('max_fan_speed', multi(Math.round(s.fanPercent)));
    set('min_fan_speed', multi(Math.round(s.fanPercent)));
    set('fan_always_on', s.fanPercent > 0 ? 1 : 0);
    set('disable_fan_first_layers', Math.round(s.fanFromLayer));
    set('default_acceleration', s.acceleration);
    set('perimeter_acceleration', s.acceleration);
    set('infill_acceleration', s.acceleration);
    set('first_layer_acceleration', s.acceleration);
    set('arc_fitting', 'disabled');
    set('start_gcode', startGcode);
    set('end_gcode', endGcode);
    set('support_material', s.support ? 1 : 0);
    set('support_material_threshold', Math.round(s.supportOverhangAngle));
    set('support_material_interface_layers', Math.round(s.supportInterfaceLayers));
    set('support_material_spacing', supportSpacing);
    set('support_material_xy_spacing', s.supportGap);
    set('support_material_speed', s.supportSpeed);
    set('support_material_contact_distance', 0.2);
    set('brim_width', brim ? s.brimWidth : 0);
  }
  if (nFil > 1) {
    set('single_extruder_multi_material', 1);
    set('filament_colour', (colors as string[]).join(','));
  }
  set('filament_type', multi('PLA'));
  return lines.join('\n') + '\n';
}

/** One-line ini value with escaped newlines (PrusaSlicer format). */
function iniMultiline(text: string): string {
  return text.replace(/\r?\n/g, '\\n');
}

/**
 * OrcaSlicer profiles as JSON (machine, process, filament). OrcaSlicer's command
 * line does not read PrusaSlicer ini files: it loads these three profiles.
 */
export function buildOrcaProfiles(s: PrintSettings, colors?: string[]): {
  machine: Record<string, unknown>;
  process: Record<string, unknown>;
  /** First filament profile, as before. */
  filament: Record<string, unknown>;
  /** One filament profile per filament (one per color). */
  filaments: Record<string, unknown>[];
} {
  // One filament per color, so the templates get one tool per color (see buildConfigIni).
  const nFil = colors && colors.length > 1 ? colors.length : 1;
  const toolValues = toolTemplateValues(s, nFil);
  const machine: Record<string, unknown> = {
    type: 'machine',
    name: 'MeshSlice',
    from: 'User',
    instantiation: '1',
    printer_model: '',
    printable_area: ['0x0', `${s.bedX}x0`, `${s.bedX}x${s.bedY}`, `0x${s.bedY}`],
    max_print_height: String(s.bedZ),
    nozzle_diameter: [String(s.nozzle)],
    use_relative_e_distances: '0',
    machine_start_gcode: startGcodeLines(s, toolValues).join('\n'),
    machine_end_gcode: endGcodeLines(s, toolValues).join('\n'),
  };
  const filament: Record<string, unknown> = {
    type: 'filament',
    name: 'MeshSlice',
    from: 'User',
    instantiation: '1',
    filament_type: ['PLA'],
    filament_diameter: [String(s.filamentDiameter)],
    filament_density: ['1.24'],
    filament_flow_ratio: [String(s.flow / 100)],
    nozzle_temperature: [String(Math.round(s.nozzleTemp))],
    nozzle_temperature_initial_layer: [String(Math.round(s.nozzleTemp))],
    hot_plate_temp: [String(Math.round(s.bedTemp))],
    hot_plate_temp_initial_layer: [String(Math.round(s.bedTemp))],
    fan_max_speed: [String(Math.round(s.fanPercent))],
    retraction_length: [String(s.retract ? s.retractLength : 0)],
    retraction_speed: [String(s.retractSpeed)],
    retraction_minimum_travel: [String(s.retract ? s.retractMinTravel : 0)],
    z_hop: [String(s.retract ? s.zHop : 0)],
    filament_colour: [colors?.[0] ?? '#ffffff'],
  };
  const process: Record<string, unknown> = {
    type: 'process',
    name: 'MeshSlice',
    from: 'User',
    instantiation: '1',
    layer_height: String(s.layerHeight),
    initial_layer_print_height: String(s.firstLayerHeight),
    line_width: String(s.lineWidth),
    wall_loops: String(Math.round(s.perimeters)),
    wall_infill_order:
      s.wallOrder === 'outer-first' ? 'outer wall/inner wall/infill' : 'inner wall/outer wall/infill',
    top_shell_layers: String(Math.round(s.topLayers)),
    bottom_shell_layers: String(Math.round(s.bottomLayers)),
    sparse_infill_density: `${Math.round(s.infillDensity)}%`,
    sparse_infill_pattern: INFILL_NAME[s.infillPattern],
    seam_position: s.seamPosition,
    gap_fill_target: s.gapFill ? 'everywhere' : 'nowhere',
    gap_infill_speed: String(s.solidSpeed),
    enable_support: s.support ? '1' : '0',
    support_threshold_angle: String(Math.round(s.supportOverhangAngle)),
    support_interface_top_layers: String(Math.round(s.supportInterfaceLayers)),
    support_object_xy_distance: String(s.supportGap),
    support_line_width: String(s.lineWidth),
    support_speed: String(s.supportSpeed),
    independent_support_layer_height: '0',
    skirt_loops: s.adhesion === 'skirt' ? String(Math.round(s.skirtLoops)) : '0',
    skirt_distance: String(s.skirtDistance),
    brim_type: s.adhesion === 'brim' ? 'outer_only' : 'no_brim',
    brim_width: s.adhesion === 'brim' ? String(s.brimWidth) : '0',
    outer_wall_speed: String(s.wallSpeed),
    inner_wall_speed: String(s.wallSpeed),
    sparse_infill_speed: String(s.infillSpeed),
    internal_solid_infill_speed: String(s.solidSpeed),
    top_solid_infill_speed: String(s.solidSpeed),
    initial_layer_speed: String(s.firstLayerSpeed),
    travel_speed: String(s.travelSpeed),
    close_fan_the_first_x_layers: String(Math.round(s.fanFromLayer)),
    default_acceleration: String(s.acceleration),
    outer_wall_acceleration: String(s.acceleration),
    inner_wall_acceleration: String(s.acceleration),
    sparse_infill_acceleration: String(s.acceleration),
    internal_solid_infill_acceleration: String(s.acceleration),
    initial_layer_acceleration: String(s.acceleration),
    travel_acceleration: String(s.acceleration),
    enable_arc_fitting: '0',
  };
  const filaments =
    colors && colors.length > 1
      ? colors.map((hex, i) => ({ ...filament, name: `MeshSlice ${i + 1}`, filament_colour: [hex] }))
      : [filament];
  return { machine, process, filament, filaments };
}

function tail(text: string, max = 900): string {
  const t = text.trim();
  return t.length > max ? t.slice(t.length - max) : t;
}

/**
 * True when an AppRun program path is the copy inside MeshSlice's own slicer folder
 * for the given system. A missing data folder or another path gives false.
 */
export function isOwnedAppRun(
  exe: string,
  engine: ExternalEngine,
  userDataDir: string | undefined,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): boolean {
  const own = userDataDir ? installedSlicerPath(userDataDir, engine, platform, arch) : null;
  return !!own && path.resolve(own) === path.resolve(exe);
}

export async function runExternalSlicer(req: ExternalSliceRequest, userDataDir?: string): Promise<ExternalSliceResponse> {
  const { engine, path: exe, objects, settings } = req;
  const blockers = req.blockers ?? [];
  if (!exe || !existsSync(exe)) {
    return { ok: false, error: 'Slicer program not found. Set the path in Slicer settings, or switch the engine to Built-in.' };
  }
  // Only an OrcaSlicer or PrusaSlicer program may run, and it must match the engine.
  const guessed = engineForPath(exe);
  if (!guessed) {
    return {
      ok: false,
      error: 'The program path does not point to OrcaSlicer or PrusaSlicer. Set the path in Slicer settings, or switch the engine to Built-in.',
    };
  }
  if (guessed !== engine) {
    return {
      ok: false,
      error: `The program path is for ${SLICER_NAMES[guessed]}, but the engine is ${SLICER_NAMES[engine]}. Pick the matching program in Slicer settings.`,
    };
  }
  // A Linux AppImage starts with its AppRun file. Only the copy inside the MeshSlice data folder may run.
  // Use the same separators as engineForPath, so "/" and "\\" cannot hide the file name.
  const parts = String(exe).split(/[\\/]/).filter((s) => s.length > 0);
  if (parts[parts.length - 1] === 'AppRun' && !isOwnedAppRun(exe, engine, userDataDir)) {
    return {
      ok: false,
      error: 'That AppRun file is not the slicer MeshSlice Studio installed. Download the slicer in Slicer settings, or pick the slicer program itself.',
    };
  }
  if (objects.length === 0) return { ok: false, error: 'Nothing to slice: the plate is empty.' };

  const colors = plateColors(objects);
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-'));
  try {
    const inputs: string[] = [];
    if (needsPlate3mf(objects, blockers, settings)) {
      // A 3MF plate file carries per-object settings, colors, paint and support blocker parts into the slicer.
      const file = path.join(tmp, 'plate.3mf');
      await fs.writeFile(file, buildPlate3mf({ engine, objects, blockers, settings }));
      inputs.push(file);
    } else {
      for (let i = 0; i < objects.length; i++) {
        const file = path.join(tmp, `object_${i}.stl`);
        await fs.writeFile(file, Buffer.from(objects[i].stl));
        inputs.push(file);
      }
    }
    let args: string[];
    let outPath: string;
    if (engine === 'orca') {
      // OrcaSlicer: JSON profiles, slice to an output folder.
      const profiles = buildOrcaProfiles(settings, colors);
      const machinePath = path.join(tmp, 'machine.json');
      const processPath = path.join(tmp, 'process.json');
      await fs.writeFile(machinePath, JSON.stringify(profiles.machine), 'utf8');
      await fs.writeFile(processPath, JSON.stringify(profiles.process), 'utf8');
      // One filament file per filament, separated by ';' for OrcaSlicer.
      const filamentPaths: string[] = [];
      for (let i = 0; i < profiles.filaments.length; i++) {
        const p = path.join(tmp, profiles.filaments.length > 1 ? `filament_${i + 1}.json` : 'filament.json');
        await fs.writeFile(p, JSON.stringify(profiles.filaments[i]), 'utf8');
        filamentPaths.push(p);
      }
      const filamentPath = filamentPaths.join(';');
      const outDir = path.join(tmp, 'out');
      const dataDir = path.join(tmp, 'data');
      await fs.mkdir(outDir, { recursive: true });
      await fs.mkdir(dataDir, { recursive: true });
      outPath = path.join(outDir, 'plate_1.gcode');
      args = [
        '--slice',
        '0',
        // Keep objects at their plate coordinates; do not rearrange them.
        '--arrange',
        '0',
        '--outputdir',
        outDir,
        '--datadir',
        dataDir,
        '--load-settings',
        `${machinePath};${processPath}`,
        '--load-filaments',
        filamentPath,
        ...inputs,
      ];
    } else {
      // PrusaSlicer: one ini profile, export G-code to a file.
      const iniPath = path.join(tmp, 'meshslice.ini');
      await fs.writeFile(iniPath, buildConfigIni(engine, settings, colors), 'utf8');
      outPath = path.join(tmp, 'out.gcode');
      // --dont-arrange with --merge keeps all objects at their plate coordinates.
      args = ['--export-gcode', '--dont-arrange', '--merge', '--load', iniPath, '--output', outPath, ...inputs];
    }
    const res = await execFileP(exe, args, 300000);
    if (res.code !== 0 || !existsSync(outPath)) {
      return {
        ok: false,
        error: `${engine === 'orca' ? 'OrcaSlicer' : 'PrusaSlicer'} failed (exit ${res.code ?? '?'}). ${tail(res.stderr || res.stdout) || 'No output.'}`,
      };
    }
    const gcode = await fs.readFile(outPath, 'utf8');
    return { ok: true, gcode };
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}
