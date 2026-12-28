/**
 * Start and end G-code for the Prusa printer presets, adapted from the official PrusaSlicer
 * printer profiles (resources/presets/prusa-research-fff/PrusaResearch/preset-printer-*.yaml).
 *
 * The official blocks use PrusaSlicer expressions. MeshSlice expands the simple ones: {if} ... {else}
 * ... {endif} blocks, comparisons and math (+ - * /, min, max), ternary ? :, and profile values as
 * [name] or name[0]. Values that need data MeshSlice does not have stay fixed here:
 * - M555 uses the full bed (no first-layer print bounds).
 * - The probe temperature is 170 °C (no filament type).
 * - The idle temperature is 70 °C on the XL multi-tool path and 100 °C on CORE One/INDX.
 * - Chamber heating is off (M141 S0): chamber temperature and minimal chamber temperature are 0,
 *   so CORE One L and INDX use the below-30 °C fan path and CORE One uses the plain path.
 * - The retraction before nozzle cleanup is 2 mm (no FLEX branch).
 * - The M862.1 abrasive/high-flow flags are omitted (standard nozzle).
 * - MK3S+ uses G80 on the full bed (the official profile limits mesh bed leveling to the print bounds).
 * - The XL multi-tool template follows the travel speed and z-hop settings for its travel moves and
 *   M217, uses the profile toolchange retraction 1.2 mm for tools 1..4, keeps the cleanup and purge
 *   positions at the front edge (X30 Y-7 for tool 0), disables stuck detection for every purge (the
 *   official profile skips that when tool 0 is the first tool), and keeps the printer's unused
 *   heaters as they are because MeshSlice does not know the physical tool count.
 * - The end G-code lifts once to the top of the bed instead of max_layer_z + 1 and a second lift after park.
 *
 * The CORE One L and CORE One INDX starts follow their model's own profile sequence. The INDX start
 * stays simplified: it picks tool 0 for Z homing and heats every tool on the plate, but does not
 * include the INDX M574 setup or calibration (G427), the cleaning station (G12) or its flush, or
 * per-tool purges; a front-edge purge stands in for the flush. The built-in engine writes a bare Tn
 * at each tool change for multi-color prints; a full multi-tool print needs the printer or an
 * external slicer to pick and purge the tool at the change. The preset notes say so.
 */

/** One line per tool, 0 to count - 1. */
function eachTool(count: number, line: (tool: number) => string): string {
  return Array.from({ length: count }, (_, tool) => line(tool)).join('\n');
}

/** Per-tool nozzle check lines from the Prusa profiles. */
function toolNozzleChecks(count: number): string {
  return eachTool(
    count,
    (t) => `{if is_extruder_used[${t}]}M862.1 T${t} P{nozzle_diameter[${t}]} ; nozzle check{endif}`,
  );
}

/** Heat every used tool, with the given line comment. */
function toolHeaters(count: number, comment: string): string {
  return eachTool(count, (t) => `{if is_extruder_used[${t}]}M104 T${t} S{nozzle_temp} ; ${comment}{endif}`);
}

/** Turn off every used tool heater. */
function toolHeaterOff(count: number): string {
  return eachTool(count, (t) => `{if is_extruder_used[${t}]}M104 T${t} S0{endif}`);
}

/** Front-edge purge lines shared by the CORE One, CORE One L and CORE One INDX starts. */
const FRONT_PURGE = `G0 E5 X235 Z0.2 F500 ; purge
G0 X225 E4 F500 ; purge
G0 X215 E4 F650 ; purge
G0 X205 E4 F800 ; purge
G0 X202 Z0.05 F8000 ; wipe, move close to the bed
G0 X199 Z0.2 F8000 ; wipe, move quickly away from the bed`;

/** Mesh bed leveling and purge tail shared by the CORE One and CORE One L starts. */
const CORE_MBL_PURGE = `;
; MBL
;
M84 E ; turn off E motor
G29 P1 ; invalidate mbl & probe print area
G29 P1 X150 Y0 W100 H20 C ; probe near purge place
G29 P3.2 ; interpolate mbl probes
G29 P3.13 ; extrapolate mbl outside probe area
G29 A ; activate mbl
M104 S{nozzle_temp} ; set nozzle temp
G0 X249 Y-2.5 Z15 F4800 ; move away and ready for the purge
M109 S{nozzle_temp} ; wait for nozzle
G92 E0 ; reset extruder
M569 S0 E ; set spreadcycle mode for extruder
M591 S0 ; disable stuck detection
;
; Extrude purge line
;
G92 E0 ; reset extruder position
G1 E2 F2400 ; deretraction after the initial one before nozzle cleaning
${FRONT_PURGE}
M591 R ; restore stuck detection
G92 E0 ; reset extruder
M221 S100 ; set flow to 100%`;

const MK4_START = `M17 ; enable steppers
M862.1 P[nozzle_diameter] ; nozzle check
M862.3 P "MK4" ; printer model check
M862.5 P2 ; g-code level check
M862.6 P"Input shaper" ; FW feature check
M115 U6.4.0+11974 ; tell printer latest fw version
M555 X0 Y0 W{bed_x} H{bed_y} ; set print area
G90 ; use absolute coordinates
M83 ; extruder relative mode
M140 S{bed_temp} ; set bed temp
M104 T0 S170 ; set extruder temp for bed leveling
M109 T0 R170 ; wait for temp
M84 E ; turn off E motor
G28 ; home all without mesh bed level
G1 X42 Y-4 Z5 F4800 ; move to the nozzle cleanup area
M302 S155 ; lower cold extrusion limit to 155C
G1 E-2 F2400 ; retraction
M84 E ; turn off E motor
G29 P9 X10 Y-4 W32 H4 ; nozzle cleanup
{if first_layer_bed_temperature[initial_tool] <= 60}M106 S100{endif}
G0 Z40 F10000 ; move away in Z
M190 S{bed_temp} ; wait for bed temp
M107 ; turn off fan
;
; MBL
;
M84 E ; turn off E motor
G29 P1 ; invalidate mbl & probe print area
G29 P1 X0 Y0 W50 H20 C ; probe near purge place
G29 P3.2 ; interpolate mbl probes
G29 P3.13 ; extrapolate mbl outside probe area
G29 A ; activate mbl
M104 S{nozzle_temp} ; set nozzle temp
G0 X0 Y-4 Z15 F4800 ; move away and ready for the purge
M109 S{nozzle_temp} ; wait for nozzle
G92 E0 ; reset extruder
M569 S0 E ; set spreadcycle mode for extruder
;
; Extrude purge line
;
G92 E0 ; reset extruder position
G1 E2 F2400 ; deretraction after the initial one before nozzle cleaning
G0 E7 X15 Z0.2 F500 ; purge
G0 X25 E4 F500 ; purge
G0 X35 E4 F650 ; purge
G0 X45 E4 F800 ; purge
G0 X48 Z0.05 F8000 ; wipe, move close to the bed
G0 X51 Z0.2 F8000 ; wipe, move quickly away from the bed
G92 E0 ; reset extruder
M221 S100 ; set flow to 100%`;

const MK4S_START = MK4_START.replace('M862.3 P "MK4" ; printer model check', 'M862.3 P "MK4S" ; printer model check');

const MK3S_START = `M862.3 P "MK3S" ; printer model check
M862.1 P[nozzle_diameter] ; nozzle diameter check
M115 U3.14.1 ; tell printer latest fw version
G90 ; use absolute coordinates
M83 ; extruder relative mode
M104 S{nozzle_temp} ; set extruder temp
M140 S{bed_temp} ; set bed temp
M190 S{bed_temp} ; wait for bed temp
M109 S{nozzle_temp} ; wait for extruder temp
G28 W ; home all without mesh bed level
G80 ; mesh bed levelling
G1 Z0.2 F720
G1 Y-3 F1000 ; go outside print area
G92 E0 ; reset extruder
G1 X60 E9 F1000 ; intro line
G1 X100 E12.5 F1000 ; intro line
G92 E0 ; reset extruder
M221 S{if layer_height<0.075}100{else}95{endif} ; set flow`;

const MINI_START = `M862.3 P "MINI" ; printer model check
M862.1 P[nozzle_diameter] ; nozzle check
M862.5 P2 ; g-code level check
M862.6 P"Input shaper" ; FW feature check
M115 U6.4.0+11974 ; tell printer latest fw version
G90 ; use absolute coordinates
M83 ; extruder relative mode
M104 S170 ; set extruder temp for bed leveling
M140 S{bed_temp} ; set bed temp
M109 R170 ; wait for bed leveling temp
M190 S{bed_temp} ; wait for bed temp
M569 S1 X Y ; set stealthchop for X Y
M204 T1250 ; set travel acceleration
G28 ; home all without mesh bed level
G29 ; mesh bed leveling
M104 S{nozzle_temp} ; set extruder temp
G92 E0 ; reset extruder
G1 X0 Y-2 Z3 F2400
M109 S{nozzle_temp} ; wait for extruder temp
; intro line
G1 X10 Z0.2 F1000
G1 X70 E8 F900
G1 X140 E10 F700
G92 E0 ; reset extruder
M569 S0 X Y ; set spreadcycle for X Y
M204 T4000 ; restore travel acceleration
M572 W0.06 ; set smooth time
M221 S95 ; set flow`;

// CORE One: official single-tool start with chamber heating off (M141 S0) and the plain path.
const CORE_ONE_START = `M17 ; enable steppers
M862.1 P[nozzle_diameter] ; nozzle check
M862.3 P "COREONE" ; printer model check
M862.5 P2 ; g-code level check
M862.6 P"Input shaper" ; FW feature check
M115 U6.4.0+11974 ; tell printer latest fw version
M555 X0 Y0 W{bed_x} H{bed_y} ; set print area
G90 ; use absolute coordinates
M83 ; extruder relative mode
M140 S{bed_temp} ; set bed temp
M109 R170 ; set extruder temp for bed leveling and wait
M84 E ; turn off E motor
G28 ; home all without mesh bed level
M141 S0 ; set nominal chamber temp (chamber heating off)
{if first_layer_bed_temperature[initial_tool] <= 60}M106 S70{endif}
G0 Z40 F10000 ; move away in Z
M104 T0 S100 ; set idle temp
M190 R{bed_temp} ; wait for bed temp
M107 ; turn off fan
G29 G ; absorb heat
M109 R170 ; wait for MBL temp
M302 S155 ; lower cold extrusion limit to 155C
G1 E-2 F2400 ; retraction
M84 E ; turn off E motor
G29 P9 X208 Y-2.5 W32 H4 ; nozzle cleanup
${CORE_MBL_PURGE}`;

// CORE One L: official sequence with chamber heating off (< 30 °C fan path) and bed fans on.
const CORE_ONE_L_START = `M17 ; enable steppers
M862.1 P[nozzle_diameter] ; nozzle check
M862.3 P "COREONEL" ; printer model check
M862.5 P2 ; g-code level check
M862.6 P"Input shaper" ; FW feature check
M115 U6.5.7+12836 ; tell printer latest fw version
M555 X0 Y0 W{bed_x} H{bed_y} ; set print area
G90 ; use absolute coordinates
M83 ; extruder relative mode
M140 S{bed_temp} ; set bed temp
M106 P5 R A125 B10 ; turn on bed fans with fade for bed
M109 R170 ; set extruder temp for bed leveling and wait
M84 E ; turn off E motor
G28 ; home all without mesh bed level
G1 Z20 F720 ; lift bed to optimal bed fan height
M141 S0 ; set nominal chamber temp (chamber heating off)
M106 P3 N76 G3 ; chamber fan (chamber temperature below 30C)
{if first_layer_bed_temperature[initial_tool] <= 60}M106 S70{endif}
M190 R{bed_temp} ; wait for bed temp
M107 ; turn off part fan
M107 P5 ; turn off bed fans for chamber temps below 50C
M109 R170 ; wait for MBL temp
M302 S155 ; lower cold extrusion limit to 155C
G1 E-2 F2400 ; retraction
M84 E ; turn off E motor
G29 P9 X208 Y-2.5 W32 H4 ; nozzle cleanup
${CORE_MBL_PURGE}`;

// CORE One INDX: exact COREONEINDX model check and firmware, tool 0 picked for Z homing, and all
// tools on the plate heated. The full INDX calibration (G427), M574 setup, cleaning station (G12)
// and its flush are not ported; a front-edge purge stands in for the flush (see the preset note).
const CORE_ONE_INDX_START = `M862.3 P "COREONEINDX" ; printer model check
M862.5 P2 ; g-code level check
M862.6 P"Input shaper" ; FW feature check
M862.6 P"INDX lock" ; FW feature check
M115 U6.6.1+15545 ; tell printer latest fw version
M591 S0 ; disable stuck detection
M555 X0 Y0 W{bed_x} H{bed_y} ; set print area
; inform about nozzle diameter
${toolNozzleChecks(8)}
G90 ; use absolute coordinates
M83 ; extruder relative mode
M140 S{bed_temp} ; set bed temp
M141 S0 ; set nominal chamber temp (chamber heating off)
; Home XY
G28 XY ; home XY
; Pick tool for Z homing
T0 S1 L2 D0 ; pick tool 0 for Z homing
M104 S120 ; set nozzle temp for Z homing
; Home Z
G28 Z ; home Z
G0 Z40 F10000 ; move away in Z
M190 R{bed_temp} ; wait for bed temp
G1 F10000 ; set travel speed
T0 S1 L0 D0 ; select tool 0 for mesh bed leveling
{if first_layer_bed_temperature[initial_tool] <= 60}M106 S70{endif}
G0 Z40 F10000 ; move away in Z
M104 T0 S100 ; set idle temp
M190 R{bed_temp} ; wait for bed temp
M107 ; turn off fan
G29 G ; absorb heat
M109 R170 ; wait for MBL temp
;
; MBL
;
M84 E ; turn off E motor
G29 P1 ; invalidate mbl & probe print area
G29 P3.2 ; interpolate mbl probes
G29 P3.13 ; extrapolate mbl outside probe area
G29 A ; activate mbl
G0 Z1 ; add Z clearance
M569 S0 E ; set spreadcycle mode for extruder
G92 E0 ; reset extruder position
;
; Simplified clean and purge: the INDX cleaning station (G12) and its flush are not ported.
; The tools used on the plate are heated here for tool changes without the INDX tool change code.
;
${toolHeaters(8, 'set nozzle temp')}
G0 X240 Y-2.5 Z15 F4800 ; move away and ready for the purge
M109 T0 S{nozzle_temp} ; wait for nozzle
G92 E0 ; reset extruder position
G1 E2 F2400 ; deretraction before the purge
${FRONT_PURGE}
G92 E0 ; reset extruder
M221 S100 ; set flow to 100%`;

/** Purge path for one XL multi-tool tool; dir is +1 or -1 along X. */
function xlToolPurge(tool: number, x: number, y: number, dir: number): string {
  return `{if is_extruder_used[${tool}]}
; purge tool ${tool}
G1 F{travel_speed * 60} ; set travel speed
P0 S1 L2 D0 ; park the tool
M109 T${tool} S{nozzle_temp} ; wait for temp
T${tool} S1 L0 D0 ; pick the tool
G92 E0 ; reset extruder position
G0 X${x} Y${y} Z10 F{travel_speed * 60} ; move close to the sheet edge
G0 E10 X${x + 10 * dir} Z0.2 F500 ; purge while moving towards the sheet
G0 X${x + 40 * dir} E9 F800 ; continue purging and wipe the nozzle
G0 X${x + 43 * dir} Z0.05 F8000 ; wipe, move close to the bed
G0 X${x + 46 * dir} Z0.2 F8000 ; wipe, move quickly away from the bed
G1 E-1.2 F2400 ; retract (XL multi-tool profile value)
G92 E0 ; reset extruder position
M104 S70 T${tool} ; set idle temp
{endif}`;
}

const XL_TOOL_PURGES = [
  xlToolPurge(1, 150, -7, -1),
  xlToolPurge(2, 210, -7, 1),
  xlToolPurge(3, 330, -7, -1),
  xlToolPurge(4, 330, -4.5, -1),
].join('\n');

// Original Prusa XL. The single-tool profile and the multi-tool profile differ in tool changes and
// purges. The template picks the path from the number of tools on the plate: tool_count is 1 for a
// single-color print, and 2 to 5 for a multi-color print with paint.
const XL_START = `M17 ; enable steppers
M862.3 P "XL" ; printer model check
M862.5 P2 ; g-code level check
M862.6 P"Input shaper" ; FW feature check
M115 U6.4.0+11974 ; tell printer latest fw version
G90 ; use absolute coordinates
M83 ; extruder relative mode
M555 X0 Y0 W{bed_x} H{bed_y} ; set print area
{if tool_count > 1}
; Multi-tool print: check and pick the tools on the plate, then mesh bed level with tool 0
${toolNozzleChecks(5)}
M217 Z{max(zhop, 2)} ; set toolchange z hop to 2 mm or the z-hop setting if higher
M140 S{bed_temp} ; set bed temp
M104 T0 S170 ; set extruder temp for bed leveling
G28 XY ; home XY
G1 F{travel_speed * 60} ; set travel speed for tool picks
${eachTool(4, (i) => `{if is_extruder_used[${i + 1}]}T${i + 1} S1 L0 D0 ; pick tool ${i + 1}{endif}`)}
T0 S1 L0 D0 ; select tool 0 for homing and mesh bed leveling
M109 T0 R170 ; wait for temp
M84 E ; turn off E motor
G28 Z ; home Z with the mesh bed leveling tool
G0 Z5 ; add Z clearance
M104 T0 S70 ; set idle temp
M190 S{bed_temp} ; wait for bed temp
G29 G ; absorb heat
M109 T0 R170 ; wait for temp
G1 X30 Y-7 Z5 F{travel_speed * 60} ; move to the nozzle cleanup area
M302 S155 ; lower cold extrusion limit to 155C
G1 E-2 F2400 ; retraction for nozzle cleanup
M84 E ; turn off E motor
G29 P9 X30 Y-7 W32 H7 ; nozzle cleanup
G0 Z5 F480 ; move away in Z
M107 ; turn off fan
M84 E ; turn off E motor
G29 P1 ; invalidate mbl and probe print area
G29 P1 X30 Y0 W{is_extruder_used[4] or is_extruder_used[3] or is_extruder_used[2] ? 300 : (is_extruder_used[1] ? 130 : 50)} H20 C ; probe near purge place
G29 P3.2 ; interpolate mbl probes
G29 P3.13 ; extrapolate mbl outside probe area
G29 A ; activate mbl
G1 Z10 F720 ; move away in Z
G1 F{travel_speed * 60} ; set travel speed for purging
P0 S1 L1 D0 ; park the tool
${toolHeaters(5, 'set extruder temp')}
M591 S0 ; disable stuck detection (the official profile skips this when tool 0 is the first tool)
${XL_TOOL_PURGES}
; purge tool 0
G1 F{travel_speed * 60} ; set travel speed
P0 S1 L2 D0 ; park the tool
M109 T0 S{nozzle_temp} ; wait for temp
T0 S1 L0 D0 ; pick the tool
G92 E0 ; reset extruder position
G0 X30 Y-7 Z10 F{travel_speed * 60} ; move close to the sheet edge
G0 E10 X40 Z0.2 F500 ; purge while moving towards the sheet
G0 X70 E9 F800 ; continue purging and wipe the nozzle
G0 X73 Z0.05 F8000 ; wipe, move close to the bed
G0 X76 Z0.2 F8000 ; wipe, move quickly away from the bed
G1 E-{retract_length[0]} F2400 ; retract
G92 E0 ; reset extruder position
M591 R ; restore stuck detection
G92 E0 ; reset extruder position
{else}
; Single-tool print
M862.1 P[nozzle_diameter] ; inform about nozzle diameter
M140 S{bed_temp} ; set bed temp
M104 T0 S170 ; set extruder temp for bed leveling
G28 XY ; home XY
M109 T0 R170 ; wait for temp
M84 E ; turn off E motor
G28 Z ; home Z
G0 Z5 ; add Z clearance
M104 T0 S70 ; set idle temp
M190 S{bed_temp} ; wait for bed temp
G29 G ; absorb heat
M109 T0 R170 ; wait for temp
G1 X30 Y-7 Z5 F4800 ; move to the nozzle cleanup area
M302 S155 ; lower cold extrusion limit to 155C
G1 E-2 F2400 ; retraction for nozzle cleaning
M84 E ; turn off E motor
G29 P9 X30 Y-7 W32 H7 ; nozzle cleanup
G0 Z10 F480 ; move away in Z
{if first_layer_bed_temperature[0] > 60}
G0 Z70 F480 ; move away (a bit more) in Z
G0 X30 Y0 F6000 ; move away in X/Y for higher bed temperatures
{endif}
M106 S100 ; cool off the nozzle
M107 ; stop cooling off the nozzle - turn off the fan
M84 E ; turn off E motor
G29 P1 ; invalidate mbl and probe print area
G29 P1 X30 Y0 W50 H20 C ; probe near purge place
G29 P3.2 ; interpolate mbl probes
G29 P3.13 ; extrapolate mbl outside probe area
G29 A ; activate mbl
M104 T0 S{nozzle_temp} ; set extruder temp
G1 Z10 F720 ; move away in Z
G0 X30 Y-8 F6000 ; move next to the sheet edge
M109 T0 S{nozzle_temp} ; wait for temp
M591 S0 ; disable stuck detection
G92 E0 ; reset extruder position
G0 X30 Y-8 ; move close to the sheet edge
G1 E2 F2400 ; deretraction after the initial one before nozzle cleaning
G0 E10 X40 Z0.2 F500 ; purge
G0 X70 E9 F800 ; purge
G0 X73 Z0.05 F8000 ; wipe, move close to the bed
G0 X76 Z0.2 F8000 ; wipe, move quickly away from the bed
M591 R ; restore stuck detection
G92 E0 ; reset extruder position
{endif}`;

/** Start G-code of the Prusa presets, by preset id. */
export const PRUSA_START_GCODE: Record<string, string> = {
  'prusa-mk4': MK4_START,
  'prusa-mk4s': MK4S_START,
  'prusa-mk3s': MK3S_START,
  'prusa-mini': MINI_START,
  'prusa-xl': XL_START,
  'prusa-core-one': CORE_ONE_START,
  'prusa-core-one-l': CORE_ONE_L_START,
  'prusa-core-one-indx': CORE_ONE_INDX_START,
};

const MK4_END = `G1 Z{bed_z} F720 ; move print head up
M104 S0 ; turn off temperature
M140 S0 ; turn off heatbed
M107 ; turn off fan
G1 X241 Y170 F3600 ; park
G4 ; wait
M572 S0 ; reset PA
M593 X T2 F0 ; disable input shaping
M593 Y T2 F0 ; disable input shaping
M84 X Y E ; disable motors`;

const MK3S_END = `G1 Z{bed_z} F720 ; move print head up
G1 X0 Y200 F3600 ; park
G4 ; wait
M221 S100 ; reset flow
M900 K0 ; reset LA
M104 S0 ; turn off temperature
M140 S0 ; turn off heatbed
M107 ; turn off fan
M84 ; disable motors`;

const MINI_END = `G1 Z{bed_z} F720 ; move print head up
G1 X170 Y170 F4200 ; park print head
G4 ; wait
M104 S0 ; turn off temperature
M140 S0 ; turn off heatbed
M107 ; turn off fan
M221 S100 ; reset flow
M572 S0 ; reset PA
M569 S1 X Y ; reset to stealthchop for X Y
M84 ; disable motors`;

const CORE_ONE_END = `G1 Z{bed_z} F720 ; move print head up
M104 S0 ; turn off temperature
M140 S0 ; turn off heatbed
M141 S0 ; disable chamber control
M107 ; turn off fan
G1 X242 Y211 F10200 ; park
G4 ; wait
M572 S0 ; reset PA
M84 X Y E ; disable motors`;

const CORE_ONE_L_END = `G1 Z{bed_z} F720 ; move print head up
M104 S0 ; turn off temperature
M140 S0 ; turn off heatbed
M141 S0 ; disable chamber control
M107 ; turn off fan
M107 P3 ; turn off bed fan
M107 P5 ; turn off bed fan
G1 X242 Y211 F10200 ; park
G4 ; wait
M572 S0 ; reset PA
M84 X Y E ; disable motors`;

const CORE_ONE_INDX_END = `G1 Z{bed_z} F720 ; move print head up
; turn off extruder heaters
${toolHeaterOff(8)}
M140 S0 ; turn off heatbed
M141 S0 ; disable chamber control
M107 ; turn off fan
M106 P6 S0 ; turn off dock fan
P0 S1 ; park tool
G1 X242 Y205 F10200 ; park
G4 ; wait
M572 S0 ; reset PA
M221 S100 ; reset flow percentage
M84 X Y E ; disable motors
M77 ; stop print timer`;

const XL_END = `{if tool_count > 1}
G4 ; wait
G1 Z{bed_z} F720 ; move bed down
P0 S1 ; park tool
; turn off extruder heaters
${toolHeaterOff(5)}
M140 S0 ; turn off heatbed
M107 ; turn off fan
M221 S100 ; reset flow percentage
M84 ; disable motors
M77 ; stop print timer
{else}
G1 Z{bed_z} F720 ; move bed down
M104 S0 ; turn off temperature
M140 S0 ; turn off heatbed
M107 ; turn off fan
G1 X6 Y350 F6000 ; park
M900 K0 ; reset LA
M142 S36 ; reset heatbreak target temp
M221 S100 ; reset flow percentage
M84 ; disable motors
{endif}`;

/** End G-code of the Prusa presets, by preset id. */
export const PRUSA_END_GCODE: Record<string, string> = {
  'prusa-mk4': MK4_END,
  'prusa-mk4s': MK4_END,
  'prusa-mk3s': MK3S_END,
  'prusa-mini': MINI_END,
  'prusa-xl': XL_END,
  'prusa-core-one': CORE_ONE_END,
  'prusa-core-one-l': CORE_ONE_L_END,
  'prusa-core-one-indx': CORE_ONE_INDX_END,
};

/** Notes shown under the printer fields for Prusa presets that need a check. */
export const PRUSA_PRESET_NOTES: Record<string, string> = {
  'prusa-xl':
    'Start and end G-code come from the single-tool and multi-tool Original Prusa XL profiles in PrusaSlicer. The multi-tool path checks and purges up to 5 tools, one per color on the plate. MeshSlice does not know the tool count of the printer, so unused tool heaters stay as they are. The built-in engine writes a bare Tn at each tool change. Full multi-color prints need the slicer tool-change heat, pick and purge, so check them in an external slicer first.',
  'prusa-core-one':
    'Start G-code follows the PrusaSlicer CORE One profile with chamber heating off (M141 S0). MeshSlice does not set a chamber temperature. The print area uses the full bed and the probe temperature is fixed at 170 °C.',
  'prusa-core-one-l':
    'Start G-code follows the PrusaSlicer CORE One L profile with chamber heating off (M141 S0); bed fans and the chamber fan use the below-30 °C path. MeshSlice does not set a chamber temperature. The print area uses the full bed and the probe temperature is fixed at 170 °C.',
  'prusa-core-one-indx':
    'Start G-code uses the COREONEINDX model check, per-tool nozzle checks and firmware from the PrusaSlicer INDX profile, picks tool 0 for Z homing, and heats each tool used on the plate. The full PrusaSlicer INDX sequence (M574 setup, tool calibration G427, cleaning station G12 and its flush, per-tool purge) is not ported; a front-edge purge stands in for the flush. The built-in engine writes a bare Tn at each tool change; use an external slicer for full multi-color INDX prints.',
};
