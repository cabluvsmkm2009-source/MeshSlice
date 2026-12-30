// The OrcaSlicer settings that have no control of their own in MeshSlice Studio.
// Their names and values come from the OrcaSlicer on the user's computer (it writes all of them into its G-code).
// Nothing of OrcaSlicer's own lists or help texts is in this project.
import type { OrcaProfile } from './orcaCatalog';

export type OrcaExtra = Record<string, string>;

/**
 * Settings that MeshSlice never takes from a project: they start scripts or plugins, read other files,
 * change where the result goes, or name the profiles.
 */
const BLOCKED =
  /^(post_process|.*plugin.*|bed_custom_.*|filename_format|gcode_skip_config_block|use_3mf|notes|.*_notes|type|name|from|version|instantiation|setting_id|filament_id|inherits.*|include|different_settings.*|.*_settings_id|.*compatible.*|printer_technology|printer_model|printer_variant|printer_agent|print_host.*|printhost.*|thumbnails.*|belt_.*|enable_belt_.*|has_.*|filament_dev_.*|filament_ids|filament_map.*|filament_nozzle_map|filament_self_index|filament_volume_map|filament_mixed_.*|filament_is_mixed|.*extruder_variant|.*extruder_id|physical_extruder_map|extruder_ams_count|extruder_nozzle_stats|flush_volumes_.*|bbl_.*|bed_shape|first_layer_(bed_temperature|temperature|height)|curr_bed_type|default_filament_colour|filament_colour|extruder_colour)$/;

const KEY = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

export function isExtraKey(key: string): boolean {
  return KEY.test(key) && !BLOCKED.test(key);
}

/** Take only safe names with text values from a project, a profile or the window. */
export function sanitizeExtra(raw: unknown): OrcaExtra {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: OrcaExtra = {};
  for (const [k, v] of Object.entries(raw).slice(0, 1000)) {
    if (isExtraKey(k) && typeof v === 'string' && v.length <= 20000) out[k] = v;
  }
  return out;
}

/** Put the values into the profile files that already have the setting, or into the process file. */
export function applyExtra(
  profiles: { machine: OrcaProfile; process: OrcaProfile; filaments: OrcaProfile[] },
  raw: unknown,
): { machine: OrcaProfile; process: OrcaProfile; filaments: OrcaProfile[] } {
  const machine = { ...profiles.machine };
  const process = { ...profiles.process };
  const filaments = profiles.filaments.map((f) => ({ ...f }));
  for (const [k, v] of Object.entries(sanitizeExtra(raw))) {
    const homes = [machine, process, ...filaments].filter((p) => k in p);
    for (const p of homes.length ? homes : [process]) p[k] = v;
  }
  return { machine, process, filaments };
}

/** Every setting OrcaSlicer used, from the end of its G-code. */
export function readConfigBlock(gcode: string): Record<string, string> {
  const start = gcode.lastIndexOf('; CONFIG_BLOCK_START');
  if (start < 0) return {};
  const out: Record<string, string> = {};
  for (const line of gcode.slice(start).split(/\r?\n/)) {
    if (line.startsWith('; CONFIG_BLOCK_END')) break;
    const m = /^; (\S+) = ?(.*)$/.exec(line);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/** One value for comparing: OrcaSlicer repeats it for each filament and can write 0.10 as 0.1. */
function plain(value: string): string {
  const text = value
    .replace(/\\n/g, '\n')
    .replace(/^"([^"]*)"$/, '$1')
    .trim();
  const parts = text.split(',').map((p) => {
    const m = /^\s*(-?\d*\.?\d+)(%?)\s*$/.exec(p);
    return m ? `${Number(m[1])}${m[2]}` : p;
  });
  return parts.every((p) => p === parts[0]) ? parts[0] : parts.join(',');
}

/** The user's values that OrcaSlicer did not use. It drops a word it does not know without a message. */
export function ignoredExtra(raw: unknown, used: Record<string, string>): string[] {
  if (Object.keys(used).length === 0) return [];
  return Object.entries(sanitizeExtra(raw))
    .filter(([k, v]) => used[k] === undefined || plain(used[k]) !== plain(v))
    .map(([k]) => k);
}

export function extraLabel(key: string): string {
  const text = key
    .replace(/_/g, ' ')
    .replace(/\bgcode\b/g, 'G-code')
    .replace(/\bz hop\b/g, 'Z-hop');
  return text[0].toUpperCase() + text.slice(1);
}

export type SettingsPart = 'quality' | 'strength' | 'support' | 'speed' | 'temperature' | 'advanced';

/** The group of the settings panel a setting belongs to. The first rule that fits counts. */
const PARTS: [SettingsPart, RegExp][] = [
  ['advanced', /gcode|^machine_|^printer_|^printing_|^wipe_tower|prime_tower|prime_volume|purge|flush|toolchange|tool_change|^notes/],
  ['support', /support|raft|brim|skirt|draft_shield/],
  ['temperature', /fan/],
  ['speed', /speed|accel|jerk|junction|retract|wipe|z_hop|travel|input_shaping|resonance|slow_?down/],
  ['temperature', /temp|fan|cool|pressure_advance|flow_ratio|air_filtration|^filament_/],
  [
    'quality',
    /seam|scarf|ironing|fuzzy|layer_height|line_width|hole|elefant|compensation|arc_fitting|resolution|bridge|precise|contour|zaa_|spiral|overhang/,
  ],
  ['strength', /wall|infill|shell|surface|solid|perimeter|anchor|interlock|bead|feature_size|skin|skeleton|lattice|lightning/],
];

export function extraPart(key: string): SettingsPart {
  return PARTS.find(([, re]) => re.test(key))?.[0] ?? 'advanced';
}

/** Yes or no settings, found by trying each one with OrcaSlicer 2.5.4. One that is not here shows as a text box. */
const SWITCHES = new Set(
  `
  accel_to_decel_enable align_infill_direction_to_model alternate_extra_wall auxiliary_fan bridge_no_support
  brim_ears_outer_only brim_use_efc_outline calib_flowrate_topinfill_special_order combine_brims
  cooling_filter_enabled detect_narrow_internal_solid_infill detect_overhang_wall detect_thin_wall disable_m73
  emit_machine_limits_to_gcode enable_filament_dynamic_map enable_filament_ramming enable_mixed_color_sublayer
  enable_pre_heating enable_prime_tower enable_support enable_tower_interface_cooldown_during_tower
  enable_tower_interface_features enable_wrapping_detection exclude_object extra_perimeters_on_overhangs
  extrusion_rate_smoothing_external_perimeter_only fan_speedup_overhangs flush_into_infill flush_into_objects
  flush_into_support fuzzy_skin_first_layer gcode_add_line_number gcode_comments gcode_label_objects gyroid_optimized
  high_current_on_filament_swap high_precision_gcode hole_to_polyhole hole_to_polyhole_twisted
  independent_support_layer_height infill_combination infill_complete_top input_shaping_emit interface_shells
  interlocking_beam ironing_angle_fixed is_infill_first make_overhang_printable manual_filament_change
  only_one_wall_first_layer only_one_wall_top ooze_prevention overhang_reverse overhang_reverse_internal_only
  precise_outer_wall precise_z_height prime_tower_enable_framework prime_tower_flat_ironing prime_tower_skip_points
  purge_in_prime_tower reduce_crossing_wall reduce_infill_retraction relative_bridge_angle resonance_avoidance
  role_based_wipe_speed scan_first_layer seam_slope_conditional seam_slope_entire_loop seam_slope_inner_walls
  separated_infills set_other_flow_ratios single_extruder_multi_material single_extruder_multi_material_priming
  single_loop_draft_shield small_area_infill_flow_compensation spiral_mode spiral_mode_smooth staggered_inner_seams
  support_air_filtration support_chamber_temp_control support_cooling_filter support_critical_regions_only
  support_interface_loop_pattern support_interface_not_for_body support_ironing support_multi_bed_types
  support_object_skip_flush support_on_build_plate_only support_parallel_printheads support_remove_small_overhang
  symmetric_infill_y_axis thick_bridges thick_internal_bridges timelapse_type tool_change_on_wipe_tower
  toolchange_cyclic_first_layer tree_support_auto_brim unsupported_wall_last use_firmware_retraction
  wait_for_temp_on_wipe_tower wipe_before_external_loop wipe_inward wipe_on_loops wipe_tower_fillet_wall
  wipe_tower_no_sparse_layers wipe_tower_sparse_layers_combination zaa_dont_alternate_fill_direction zaa_enabled
`
    .trim()
    .split(/\s+/),
);

/** The words OrcaSlicer 2.5.4 took for a setting when we tried them. */
const CHOICES: Record<string, string[]> = {
  bottom_surface_fill_order: ['default', 'outward', 'inward'],
  bottom_surface_pattern: [
    'concentric',
    'monotonic',
    'monotonicline',
    'rectilinear',
    'alignedrectilinear',
    'hilbertcurve',
    'archimedeanchords',
    'octagramspiral',
  ],
  brim_type: ['auto_brim', 'brim_ears', 'painted', 'outer_only', 'inner_only', 'outer_and_inner', 'no_brim'],
  center_of_surface_pattern: ['each_surface', 'each_model', 'each_assembly'],
  counterbore_hole_bridging: ['none', 'partiallybridge', 'sacrificiallayer'],
  curr_bed_type: ['Cool Plate', 'Engineering Plate', 'High Temp Plate', 'Textured PEI Plate', 'Textured Cool Plate', 'Supertack Plate'],
  dont_filter_internal_bridges: ['disabled', 'limited', 'nofilter'],
  draft_shield: ['disabled', 'enabled'],
  enable_arc_fitting: ['disabled', 'enabled'],
  enable_extra_bridge_layer: ['disabled', 'external_bridge_only', 'internal_bridge_only', 'apply_to_all'],
  enable_power_loss_recovery: ['printer_configuration', 'enable', 'disable'],
  ensure_vertical_shell_thickness: ['none', 'ensure_critical_only', 'ensure_moderate', 'ensure_all'],
  extruder_type: ['Direct Drive', 'Bowden'],
  fan_direction: ['undefine', 'left', 'right', 'both'],
  filament_type: ['PLA', 'PETG', 'ABS', 'ASA', 'TPU', 'PA', 'PC', 'PVA', 'HIPS'],
  fuzzy_skin: ['none', 'external', 'all', 'allwalls', 'hole'],
  fuzzy_skin_mode: ['displacement', 'extrusion', 'combined'],
  fuzzy_skin_noise_type: ['classic', 'perlin', 'billow', 'ridgedmulti', 'voronoi', 'ripple'],
  gap_fill_target: ['everywhere', 'topbottom', 'nowhere'],
  input_shaping_type: ['Default', 'MZV', 'ZV', 'ZVD', 'EI', '2HUMP_EI', '3HUMP_EI'],
  internal_solid_infill_pattern: [
    'concentric',
    'monotonic',
    'monotonicline',
    'rectilinear',
    'alignedrectilinear',
    'hilbertcurve',
    'archimedeanchords',
    'octagramspiral',
  ],
  ironing_pattern: ['rectilinear', 'concentric'],
  ironing_type: ['no ironing', 'top', 'topmost', 'solid'],
  nozzle_type: ['undefine', 'hardened_steel', 'stainless_steel', 'tungsten_carbide', 'brass'],
  print_order: ['default', 'as_obj_list'],
  printer_structure: ['undefine', 'corexy', 'i3', 'hbot', 'delta'],
  retract_lift_enforce: ['All Surfaces', 'Top Only', 'Bottom Only', 'Top and Bottom'],
  seam_position: ['nearest', 'aligned', 'aligned_back', 'back', 'random'],
  seam_slope_type: ['none', 'external', 'all'],
  skirt_type: ['combined', 'perobject'],
  slicing_mode: ['regular', 'even_odd', 'close_holes'],
  sparse_infill_pattern: [
    'grid',
    'gyroid',
    'line',
    'cubic',
    'triangles',
    'tri-hexagon',
    'adaptivecubic',
    'supportcubic',
    'lightning',
    'honeycomb',
    '3dhoneycomb',
    'crosshatch',
    'concentric',
    'rectilinear',
    'alignedrectilinear',
    'quartercubic',
  ],
  support_base_pattern: ['default', 'rectilinear', 'rectilinear-grid', 'honeycomb', 'lightning', 'hollow'],
  support_interface_pattern: ['auto', 'rectilinear', 'concentric', 'rectilinear_interlaced', 'grid'],
  support_ironing_pattern: ['rectilinear', 'concentric'],
  support_style: ['default', 'grid', 'snug', 'organic', 'tree_slim', 'tree_strong', 'tree_hybrid'],
  support_type: ['normal(auto)', 'tree(auto)', 'normal(manual)', 'tree(manual)'],
  toolchange_ordering: ['default', 'cyclic'],
  top_surface_expansion_direction: ['inward_and_outward', 'inward', 'outward'],
  top_surface_fill_order: ['default', 'outward', 'inward'],
  top_surface_pattern: [
    'concentric',
    'monotonic',
    'monotonicline',
    'rectilinear',
    'alignedrectilinear',
    'hilbertcurve',
    'archimedeanchords',
    'octagramspiral',
  ],
  wall_direction: ['ccw', 'cw'],
  wall_sequence: ['inner wall/outer wall', 'outer wall/inner wall', 'inner-outer-inner wall'],
  wipe_tower_type: ['type1', 'type2'],
  wipe_tower_wall_type: ['rectangle', 'cone', 'rib'],
  z_hop_types: ['Auto Lift', 'Normal Lift', 'Slope Lift', 'Spiral Lift'],
};

export type ExtraKind =
  { kind: 'switch' } | { kind: 'choice'; options: string[] } | { kind: 'number' } | { kind: 'code' } | { kind: 'text' };

export function extraKind(key: string, value: string): ExtraKind {
  if (/gcode$/.test(key)) return { kind: 'code' };
  if (SWITCHES.has(key) && (value === '0' || value === '1')) return { kind: 'switch' };
  if (CHOICES[key]) return { kind: 'choice', options: CHOICES[key].includes(value) ? CHOICES[key] : [value, ...CHOICES[key]] };
  return /^-?\d*\.?\d+$/.test(value) ? { kind: 'number' } : { kind: 'text' };
}
