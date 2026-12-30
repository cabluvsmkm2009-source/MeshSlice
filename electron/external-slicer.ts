// External slicer support (OrcaSlicer / PrusaSlicer command line).
import { ORCA_FILAMENT_OVERRIDES } from '../src/core/profile';
import { applyChanges, bedOrigin, readOrcaBase, type OrcaProfile, type OrcaProfileSet } from '../src/core/orcaCatalog';
import { applyExtra, ignoredExtra, readConfigBlock } from '../src/core/orcaExtra';
import { orcaProfilesFor } from './orca-profiles';
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ExternalSlicer, ExternalSliceRequest, ExternalSliceResponse } from '../src/shared/api';
import type { ExternalEngine, InfillPattern, PrintSettings } from '../src/core/types';
import { endGcodeLines, startGcodeLines, toolTemplateValues } from '../src/core/gcode';
import { writePlateFiles, type PlateWriter } from './plate-files';
import { plateColors } from './three-mf';
import { installedSlicerPath } from './slicer-download';
import { engineForPath, SLICER_NAMES } from '../src/shared/slicer';

function platformPaths(platform: NodeJS.Platform): { engine: ExternalEngine; label: string; path: string }[] {
  const home = os.homedir();
  if (platform === 'darwin') {
    return [
      { engine: 'orca', label: 'OrcaSlicer', path: '/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer' },
      { engine: 'orca', label: 'OrcaSlicer', path: path.join(home, 'Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer') },
      { engine: 'prusaslicer', label: 'PrusaSlicer', path: '/Applications/PrusaSlicer.app/Contents/MacOS/PrusaSlicer' },
      {
        engine: 'prusaslicer',
        label: 'PrusaSlicer',
        path: '/Applications/Original Prusa Drivers/PrusaSlicer.app/Contents/MacOS/PrusaSlicer',
      },
      { engine: 'prusaslicer', label: 'PrusaSlicer', path: path.join(home, 'Applications/PrusaSlicer.app/Contents/MacOS/PrusaSlicer') },
    ];
  }
  if (platform === 'win32') {
    const pf = process.env.ProgramFiles ?? 'C:\\Program Files';
    const local = process.env.LOCALAPPDATA ?? '';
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

/** End the program and what it started. On Linux and macOS it leads a process group of its own. */
function killTree(child: ChildProcessByStdio<null, Readable, Readable>): void {
  try {
    if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
    else child.kill('SIGKILL');
  } catch {
    // It ended already.
  }
}

function execFileP(
  exe: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let child: ChildProcessByStdio<null, Readable, Readable>;
    try {
      child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err) });
      return;
    }
    let stdout = '';
    let stderr = '';
    const stop = () => killTree(child);
    const timer = setTimeout(stop, timeoutMs);
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    };
    signal?.addEventListener('abort', stop);
    if (signal?.aborted) stop();
    child.stdout?.on('data', (d) => (stdout += String(d)));
    child.stderr?.on('data', (d) => (stderr += String(d)));
    child.on('error', (err) => {
      done();
      resolve({ code: -1, stdout, stderr: `${stderr}\n${String(err)}` });
    });
    child.on('close', (code) => {
      done();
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

/** Lowest layer height when adaptive layers or variable layer bands are on. */
function effectiveLayerHeight(s: PrintSettings): number {
  if (s.adaptiveLayers) return Math.max(0.04, Math.min(s.layerHeight, s.minLayerHeight));
  if (s.variableLayerHeight && s.layerHeightBands.length > 0) {
    const low = Math.min(...s.layerHeightBands.map((b) => b.layerHeight));
    return Math.max(0.04, Math.min(s.layerHeight, low));
  }
  return s.layerHeight;
}

/** Per-tool list value: tool index, else the plate setting. */
function toolValue(list: number[], index: number, fallback: number): number {
  const v = list[index];
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** Printer name for external profiles; never the empty placeholder. */
function printerNameOf(s: PrintSettings): string {
  const name = String(s.printerName ?? '').trim();
  return name || 'MeshSlice';
}

/** Support style name for OrcaSlicer. */
function orcaSupportStyle(s: PrintSettings): string {
  switch (s.supportStyle) {
    case 'snug':
      return 'snug';
    case 'organic':
    case 'tree':
      return 'organic';
    case 'hybrid':
      return 'tree_hybrid';
    default:
      return 'grid';
  }
}

/** True when the support style is a tree type. */
function isTreeSupport(s: PrintSettings): boolean {
  return s.supportStyle === 'tree' || s.supportStyle === 'organic' || s.supportStyle === 'hybrid';
}

/** Support style name for PrusaSlicer. */
function prusaSupportStyle(s: PrintSettings): string {
  switch (s.supportStyle) {
    case 'snug':
      return 'snug';
    case 'organic':
    case 'tree':
      return 'organic';
    case 'hybrid':
      return 'tree';
    default:
      return 'grid';
  }
}

/** OrcaSlicer print sequence values. */
function orcaPrintSequence(s: PrintSettings): string {
  return s.printSequence === 'by-object' ? 'by object' : 'by layer';
}

/** PrusaSlicer interface pattern: grid is not a profile value there, use auto. */
function prusaInterfacePattern(s: PrintSettings): string {
  return s.supportInterfacePattern === 'grid' ? 'auto' : s.supportInterfacePattern;
}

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
  const tempAt = (i: number) => Math.round(toolValue(s.extruderTemps, i, s.nozzleTemp));
  const flowAt = (i: number) => toolValue(s.extruderFlows, i, s.flow) / 100;
  const retractAt = (i: number) => (s.retract ? toolValue(s.extruderRetractions, i, s.retractLength) : 0);
  const multiTool = (fn: (i: number) => string | number) => Array.from({ length: nFil }, (_, i) => String(fn(i))).join(',');
  set('layer_height', effectiveLayerHeight(s));
  if (s.adaptiveLayers || (s.variableLayerHeight && s.layerHeightBands.length > 0)) {
    set('variable_layer_height', 1);
    set('min_layer_height', multi(s.minLayerHeight));
    set('max_layer_height', multi(s.layerHeight));
  }
  set('first_layer_height', s.firstLayerHeight);
  set('line_width', s.lineWidth);
  set('top_solid_layers', Math.round(s.topLayers));
  set('bottom_solid_layers', Math.round(s.bottomLayers));
  set('perimeters', Math.round(s.perimeters));
  set('fill_density', `${Math.round(s.infillDensity)}%`);
  set('fill_pattern', INFILL_NAME[s.infillPattern]);
  set('nozzle_diameter', multi(s.nozzle));
  set('filament_diameter', multi(s.filamentDiameter));
  set('filament_max_volumetric_speed', multi(s.maxVolumetricSpeed));
  set('temperature', multiTool(tempAt));
  set('first_layer_temperature', multiTool(tempAt));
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
    set('wall_generator', s.wallGenerator);
    set('precise_outer_wall', s.preciseWalls ? 1 : 0);
    set('seam_slope_type', s.scarfSeam ? 'external' : 'none');
    if (s.scarfSeam) set('seam_slope_min_length', s.scarfLength);
    set('enable_support', s.support ? 1 : 0);
    set('support_type', isTreeSupport(s) ? 'tree(auto)' : 'normal(auto)');
    set('support_style', orcaSupportStyle(s));
    set('support_threshold_angle', Math.round(s.supportOverhangAngle));
    set('support_interface_pattern', s.supportInterfacePattern);
    set('support_on_build_plate_only', s.supportPlacement === 'buildplate' ? 1 : 0);
    set('support_base_pattern_sparse', s.supportStyle === 'snug' ? 'snug' : 'grid');
    set('support_interface_top_layers', Math.round(s.supportInterfaceLayers));
    set('support_object_xy_distance', s.supportGap);
    set('support_line_width', s.lineWidth);
    set('support_speed', s.supportSpeed);
    set('raft_layers', s.raft ? Math.round(s.raftLayers) : 0);
    set('raft_first_layer_expansion', s.raft ? s.raftExpansion : 0);
    set('brim_type', brim ? 'outer_only' : 'no_brim');
    set('brim_width', brim ? s.brimWidth : 0);
    set('print_sequence', orcaPrintSequence(s));
    set('enable_prime_tower', s.primeTower || s.purgeLength > 0 ? 1 : 0);
    if (s.purgeLength > 0) set('prime_tower_width', 20);
    set('retract_length_toolchange', multiTool(retractAt));
  } else {
    // Bed starts at 0,0 so object plate coordinates are kept as they are.
    set('bed_shape', `0x0,${s.bedX}x0,${s.bedX}x${s.bedY},0x${s.bedY}`);
    // Classic or Arachne variable-width walls.
    set('perimeter_generator', s.wallGenerator);
    set('external_perimeters_first', s.wallOrder === 'outer-first' ? 1 : 0);
    set('seam_position', s.seamPosition);
    set('seam_slope_type', s.scarfSeam ? 'external' : 'none');
    if (s.scarfSeam) set('seam_slope_min_length', s.scarfLength);
    set('gap_fill_enabled', s.gapFill ? 1 : 0);
    set('extrusion_multiplier', multiTool(flowAt));
    set('skirts', skirt ? Math.round(s.skirtLoops) : 0);
    set('retract_length', multiTool(retractAt));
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
    set('support_material_style', prusaSupportStyle(s));
    set('support_material_threshold', Math.round(s.supportOverhangAngle));
    set('support_material_interface_pattern', prusaInterfacePattern(s));
    set('support_material_buildplate_only', s.supportPlacement === 'buildplate' ? 1 : 0);
    set('support_material_interface_layers', Math.round(s.supportInterfaceLayers));
    set('raft_layers', s.raft ? Math.round(s.raftLayers) : 0);
    set('raft_first_layer_expansion', s.raft ? s.raftExpansion : 0);
    set('complete_objects', s.printSequence === 'by-object' ? 1 : 0);
    set('ooze_prevention', s.oozeControl ? 1 : 0);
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
  return `${lines.join('\n')}\n`;
}

const ORCA_FLAVOR: Record<PrintSettings['flavor'], string> = { marlin: 'marlin', klipper: 'klipper', reprap: 'reprapfirmware' };

/** Build plate type for Orca. Without one Orca assumes a cool plate and its low bed temperature. */
export const ORCA_PLATE = 'High Temp Plate';

/** The same bed temperature on every plate type, for the first and the other layers. */
function plateTemps(bedTemp: number): Record<string, string[]> {
  const v = [String(Math.round(bedTemp))];
  const out: Record<string, string[]> = {};
  for (const plate of ['cool', 'eng', 'hot', 'textured', 'supertack', 'textured_cool']) {
    out[`${plate}_plate_temp`] = v;
    out[`${plate}_plate_temp_initial_layer`] = v;
  }
  return out;
}

/** One-line ini value with escaped newlines (PrusaSlicer format). */
function iniMultiline(text: string): string {
  return text.replace(/\r?\n/g, '\\n');
}

/**
 * OrcaSlicer profiles as JSON (machine, process, filament). OrcaSlicer's command
 * line does not read PrusaSlicer ini files: it loads these three profiles.
 */
export function buildOrcaProfiles(
  s: PrintSettings,
  colors?: string[],
): {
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
  const printerName = printerNameOf(s);
  const tempAt = (i: number) => String(Math.round(toolValue(s.extruderTemps, i, s.nozzleTemp)));
  const flowAt = (i: number) => String(toolValue(s.extruderFlows, i, s.flow) / 100);
  const retractAt = (i: number) => String(s.retract ? toolValue(s.extruderRetractions, i, s.retractLength) : 0);
  const machine: Record<string, unknown> = {
    type: 'machine',
    name: printerName,
    printer_settings_id: printerName,
    from: 'User',
    instantiation: '1',
    printer_model: '',
    printable_area: ['0x0', `${s.bedX}x0`, `${s.bedX}x${s.bedY}`, `0x${s.bedY}`],
    printable_height: String(s.bedZ),
    gcode_flavor: ORCA_FLAVOR[s.flavor],
    // The printer keeps its own limits: Orca plans with this acceleration but does not write limits.
    emit_machine_limits_to_gcode: '0',
    ...Object.fromEntries(
      ['extruding', 'travel', 'x', 'y'].map((k) => [`machine_max_acceleration_${k}`, [String(s.acceleration), String(s.acceleration)]]),
    ),
    retraction_length: Array.from({ length: nFil }, (_, i) => retractAt(i)),
    retraction_speed: [String(s.retractSpeed)],
    retraction_minimum_travel: [String(s.retract ? s.retractMinTravel : 0)],
    z_hop: [String(s.retract ? s.zHop : 0)],
    wipe: [s.retract && s.wipeOnRetract ? '1' : '0'],
    wipe_distance: [String(s.wipeDistance)],
    nozzle_diameter: Array.from({ length: nFil }, () => String(s.nozzle)),
    min_layer_height: [String(s.adaptiveLayers ? s.minLayerHeight : 0.04)],
    max_layer_height: [String(s.layerHeight)],
    // The prime tower only works with relative extrusion, which needs a reset on every layer.
    use_relative_e_distances: '1',
    before_layer_change_gcode: 'G92 E0',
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
    filament_max_volumetric_speed: [String(s.maxVolumetricSpeed)],
    filament_flow_ratio: Array.from({ length: nFil }, (_, i) => flowAt(i)),
    nozzle_temperature: Array.from({ length: nFil }, (_, i) => tempAt(i)),
    nozzle_temperature_initial_layer: Array.from({ length: nFil }, (_, i) => tempAt(i)),
    ...plateTemps(s.bedTemp),
    fan_max_speed: [String(Math.round(s.fanPercent))],
    fan_min_speed: [String(Math.round(s.fanPercent))],
    close_fan_the_first_x_layers: [String(Math.round(s.fanFromLayer))],
    enable_pressure_advance: [s.pressureAdvance > 0 ? '1' : '0'],
    pressure_advance: [String(s.pressureAdvance)],
    filament_colour: [colors?.[0] ?? '#ffffff'],
  };
  const process: Record<string, unknown> = {
    type: 'process',
    name: `${printerName} - MeshSlice`,
    from: 'User',
    instantiation: '1',
    // Adaptive and variable layers travel with each object as a layer height profile.
    layer_height: String(s.layerHeight),
    initial_layer_print_height: String(s.firstLayerHeight),
    line_width: String(s.lineWidth),
    ...Object.fromEntries(
      ['outer_wall', 'inner_wall', 'sparse_infill', 'internal_solid_infill', 'top_surface', 'initial_layer'].map((k) => [
        `${k}_line_width`,
        String(s.lineWidth),
      ]),
    ),
    wall_loops: String(Math.round(s.perimeters)),
    wall_sequence: s.wallOrder === 'outer-first' ? 'outer wall/inner wall' : 'inner wall/outer wall',
    curr_bed_type: ORCA_PLATE,
    top_shell_layers: String(Math.round(s.topLayers)),
    bottom_shell_layers: String(Math.round(s.bottomLayers)),
    sparse_infill_density: `${Math.round(s.infillDensity)}%`,
    sparse_infill_pattern: INFILL_NAME[s.infillPattern],
    wall_generator: s.wallGenerator,
    precise_outer_wall: s.preciseWalls ? '1' : '0',
    seam_position: s.seamPosition,
    seam_slope_type: s.scarfSeam ? 'external' : 'none',
    ...(s.scarfSeam ? { seam_slope_min_length: String(s.scarfLength) } : {}),
    gap_fill_target: s.gapFill ? 'everywhere' : 'nowhere',
    gap_infill_speed: String(s.gapFillSpeed),
    enable_support: s.support ? '1' : '0',
    support_type: isTreeSupport(s) ? 'tree(auto)' : 'normal(auto)',
    support_style: orcaSupportStyle(s),
    support_threshold_angle: String(Math.round(s.supportOverhangAngle)),
    support_interface_pattern: s.supportInterfacePattern,
    support_on_build_plate_only: s.supportPlacement === 'buildplate' ? '1' : '0',
    support_interface_top_layers: String(Math.round(s.supportInterfaceLayers)),
    support_object_xy_distance: String(s.supportGap),
    support_line_width: String(s.lineWidth),
    support_speed: String(s.supportSpeed),
    support_interface_speed: String(s.supportInterfaceSpeed),
    support_base_pattern_spacing: String(Math.round((s.lineWidth / Math.max(0.05, s.supportDensity / 100)) * 100) / 100),
    raft_layers: String(s.raft ? Math.round(s.raftLayers) : 0),
    raft_first_layer_expansion: String(s.raft ? s.raftExpansion : 0),
    print_sequence: orcaPrintSequence(s),
    enable_prime_tower: s.primeTower || s.purgeLength > 0 ? '1' : '0',
    ...(s.purgeLength > 0 ? { prime_tower_width: '20' } : {}),
    independent_support_layer_height: '0',
    skirt_loops: s.adhesion === 'skirt' ? String(Math.round(s.skirtLoops)) : '0',
    skirt_distance: String(s.skirtDistance),
    brim_type: s.adhesion === 'brim' ? 'outer_only' : 'no_brim',
    brim_width: s.adhesion === 'brim' ? String(s.brimWidth) : '0',
    outer_wall_speed: String(s.wallSpeed),
    inner_wall_speed: String(s.wallSpeed),
    sparse_infill_speed: String(s.infillSpeed),
    internal_solid_infill_speed: String(s.solidSpeed),
    top_surface_speed: String(s.solidSpeed),
    bridge_speed: String(s.bridgeSpeed),
    enable_overhang_speed: '1',
    overhang_3_4_speed: String(s.overhangSpeed),
    overhang_4_4_speed: String(s.overhangSpeed),
    skirt_speed: String(s.skirtSpeed),
    initial_layer_speed: String(s.firstLayerSpeed),
    initial_layer_infill_speed: String(s.firstLayerSpeed),
    travel_speed: String(s.travelSpeed),
    ironing_type: s.ironing ? 'top' : 'no ironing',
    ironing_flow: `${s.ironingFlow}%`,
    ironing_speed: String(s.ironingSpeed),
    ironing_spacing: String(s.ironingSpacing),
    top_surface_pattern: s.monotonicTop ? 'monotonic' : 'monotonicline',
    fuzzy_skin: s.fuzzySkin ? 'external' : 'none',
    fuzzy_skin_thickness: String(s.fuzzySkinThickness),
    fuzzy_skin_point_distance: String(s.fuzzySkinPointDist),
    default_acceleration: String(s.acceleration),
    outer_wall_acceleration: String(s.acceleration),
    inner_wall_acceleration: String(s.acceleration),
    top_surface_acceleration: String(s.acceleration),
    sparse_infill_acceleration: String(s.acceleration),
    internal_solid_infill_acceleration: String(s.acceleration),
    initial_layer_acceleration: String(s.acceleration),
    travel_acceleration: String(s.acceleration),
    enable_arc_fitting: '0',
  };
  const filaments =
    colors && colors.length > 1
      ? colors.map((hex, i) => ({
          ...filament,
          name: `MeshSlice ${i + 1}`,
          filament_colour: [hex],
          nozzle_temperature: [tempAt(i)],
          nozzle_temperature_initial_layer: [tempAt(i)],
          filament_flow_ratio: [flowAt(i)],
          filament_retraction_length: [retractAt(i)],
        }))
      : [filament];
  return { machine, process, filament, filaments };
}

/** OrcaSlicer's own profiles with the user's later changes on top. */
export function buildOfficialProfiles(
  set: OrcaProfileSet,
  s: PrintSettings,
  colors?: string[],
): { machine: OrcaProfile; process: OrcaProfile; filaments: OrcaProfile[] } {
  const base = readOrcaBase(s.orcaBase);
  const before = buildOrcaProfiles(base ? ({ ...s, ...base.settings } as PrintSettings) : s, colors);
  const now = buildOrcaProfiles(s, colors);
  const machine = applyChanges(set.machine, before.machine, now.machine);
  const process = applyChanges(set.process, before.process, now.process);
  const filaments = now.filaments.map((f, i) => {
    const out = applyChanges(set.filament, before.filaments[i] ?? before.filament, f);
    // A filament's own retraction beats the printer's, so a changed retraction must replace both.
    for (const k of ORCA_FILAMENT_OVERRIDES) {
      const own = `filament_${k}`;
      if (own in set.filament && JSON.stringify(before.machine[k]) !== JSON.stringify(now.machine[k])) out[own] = now.machine[k];
    }
    if (now.filaments.length > 1) out.filament_colour = f.filament_colour;
    return out;
  });
  const system = (p: OrcaProfile, type: string): OrcaProfile => ({ ...p, type, from: 'system', instantiation: 'true' });
  return {
    machine: system(machine, 'machine'),
    process: system(process, 'process'),
    filaments: filaments.map((f) => system(f, 'filament')),
  };
}

/** Warnings and the last error from an OrcaSlicer log. */
export function readOrcaLog(log: string): { warnings: string[]; error: string } {
  const warnings = new Set<string>();
  let error = '';
  for (const line of log.split(/\r?\n/)) {
    const w = /warning_step=\d+, message=(.+?), message_type=/.exec(line);
    if (w) warnings.add(w[1].trim());
    const e = /\[error\]\s*(.+)$/.exec(line);
    if (e) error = e[1].trim();
  }
  return { warnings: [...warnings], error };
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

/** Text of the log files in the work folder. OrcaSlicer can add a number to the name. */
async function readLogs(dir: string): Promise<string> {
  const names = (await fs.readdir(dir)).filter((n) => n.startsWith('orca') && n.includes('.log'));
  return (await Promise.all(names.map((n) => fs.readFile(path.join(dir, n), 'utf8').catch(() => '')))).join('\n');
}

const CANCELED: ExternalSliceResponse = { ok: false, error: 'Slicing was canceled.' };

/** Slice with OrcaSlicer or PrusaSlicer. An aborted signal ends the program and removes its files. */
export async function runExternalSlicer(
  req: ExternalSliceRequest,
  userDataDir?: string,
  writeFiles: PlateWriter = async (job) => writePlateFiles(job),
  signal?: AbortSignal,
): Promise<ExternalSliceResponse> {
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
      error:
        'The program path does not point to OrcaSlicer or PrusaSlicer. Set the path in Slicer settings, or switch the engine to Built-in.',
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
  const parts = String(exe)
    .split(/[\\/]/)
    .filter((s) => s.length > 0);
  if (parts[parts.length - 1] === 'AppRun' && !isOwnedAppRun(exe, engine, userDataDir)) {
    return {
      ok: false,
      error:
        'That AppRun file is not the slicer MeshSlice Studio installed. Download the slicer in Slicer settings, or pick the slicer program itself.',
    };
  }
  if (objects.length === 0) return { ok: false, error: 'Nothing to slice: the plate is empty.' };

  const colors = plateColors(objects);
  let official: OrcaProfileSet | null = null;
  if (engine === 'orca' && settings.orcaMachine && userDataDir) {
    try {
      official = await orcaProfilesFor(userDataDir).set(
        settings.orcaVendor,
        settings.orcaMachine,
        settings.orcaProcess,
        settings.orcaFilament,
      );
    } catch (err) {
      return {
        ok: false,
        error: `The OrcaSlicer profile for ${settings.orcaMachine} could not be read. ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  const origin: [number, number] = official ? bedOrigin(official.machine) : [0, 0];
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-'));
  try {
    const inputs = await writeFiles({ folder: tmp, plate: { engine, objects, blockers, settings, origin } }, signal);
    if (signal?.aborted) return CANCELED;
    let args: string[];
    let outPath: string;
    if (engine === 'orca') {
      // OrcaSlicer: JSON profiles, slice to an output folder.
      const profiles = applyExtra(
        official ? buildOfficialProfiles(official, settings, colors) : buildOrcaProfiles(settings, colors),
        settings.orcaExtra,
      );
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
        // Warnings and the reason of a failure are only in the log.
        '--debug',
        '4',
        '--logfile',
        path.join(tmp, 'orca.log'),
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
    const res = await execFileP(exe, args, 300000, signal);
    if (signal?.aborted) return CANCELED;
    const log = engine === 'orca' ? readOrcaLog(await readLogs(tmp)) : { warnings: [], error: '' };
    if (res.code !== 0 || !existsSync(outPath)) {
      return {
        ok: false,
        error: `${engine === 'orca' ? 'OrcaSlicer' : 'PrusaSlicer'} failed (exit ${res.code ?? '?'}). ${log.error || tail(res.stderr || res.stdout) || 'No output.'}`,
      };
    }
    const gcode = await fs.readFile(outPath, 'utf8');
    const ignored = engine === 'orca' ? ignoredExtra(settings.orcaExtra, readConfigBlock(gcode)) : [];
    return { ok: true, gcode, warnings: log.warnings, origin, ...(ignored.length ? { ignored } : {}) };
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}
