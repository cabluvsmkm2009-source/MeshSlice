/**
 * Stock start G-code for presets of brands other than Prusa, adapted from the OrcaSlicer machine
 * profiles (resources/profiles/<Vendor>.json, machine_start_gcode). Only OrcaSlicer placeholders
 * that map to MeshSlice settings are kept; comments and header blocks are dropped. Presets that
 * use a centered bed origin or a printer macro that MeshSlice cannot fill safely keep the flavor
 * template instead (for example QIDI, FlashForge, FLSun and Artillery). Creality Hi (purge speed
 * from filament max flow), Sovol SV08 Max (purge from first-layer print bounds) and the original
 * Voxelab Aquila (no OrcaSlicer profile; only the Aquila X2 is covered) also keep the flavor
 * template.
 */

const VORON_START = `M190 S{bed_temp} ; wait for bed temp
M109 S{nozzle_temp} ; wait for nozzle temp
PRINT_START EXTRUDER={nozzle_temp} BED={bed_temp} ; run the Voron start macro`;

// Creality K1, K1C, K1 SE and K1 Max.
const CREALITY_K1_START = `START_PRINT EXTRUDER_TEMP={nozzle_temp} BED_TEMP={bed_temp} ; run the K1 start macro
T0 ; select tool 0
M204 S2000 ; set printing acceleration
M109 S{nozzle_temp} ; wait for nozzle temp
G1 Z3 F600 ; lift nozzle
M83 ; relative extrusion
G92 E0 ; reset extruder
G1 Z1 F600 ; lift nozzle`;

// Creality K2, K2 Plus and K2 Pro.
const CREALITY_K2_START = `M140 S0 ; bed off
M104 S0 ; nozzle off
START_PRINT EXTRUDER_TEMP={nozzle_temp} BED_TEMP={bed_temp} ; run the K2 start macro
T0 ; select tool 0
M109 S{nozzle_temp} ; wait for nozzle temp
M204 S2000 ; set printing acceleration
G1 Z3 F600 ; lift nozzle
M83 ; relative extrusion
G1 Y150 F12000 ; move to purge start
G1 X0 F12000 ; move to purge start
G1 Z0.2 F600 ; lower nozzle
G1 X0 Y150 F6000 ; purge line
G1 X0 Y0 E15 F6000 ; purge line
G1 X150 Y0 E15 F6000 ; purge line
G92 E0 ; reset extruder
G1 Z1 F600 ; lift nozzle`;

const ENDER_3_V3_KE_START = `SET_GCODE_VARIABLE MACRO=PRINTER_PARAM VARIABLE=fan0_min VALUE=30 ; compensate for fan speed
SET_VELOCITY_LIMIT ACCEL_TO_DECEL=2500 ; set accel to decel back to 2500
M220 S100 ; reset feedrate
M221 S100 ; reset flowrate
M140 S{bed_temp} ; set bed temp
G28 X Y ; home XY axes
M190 S{bed_temp} ; wait for bed temp
G28 Z ; home Z axis and load bed mesh
BED_MESH_CALIBRATE PROBE_COUNT=5,5 ; probe the bed mesh
M104 S{nozzle_temp} ; set nozzle temp
G92 E0 ; reset extruder
G1 X-2.0 Y20 Z0.3 F5000.0 ; move to purge start
M109 S{nozzle_temp} ; wait for nozzle temp
G1 Z0.2 ; lower nozzle to printing height
G1 Y145.0 F1500.0 E15 ; draw the first line
G1 X-1.7 F5000.0 ; move to the side a little
G1 Y30 F1500.0 E15 ; draw the second line
G92 E0 ; reset extruder`;

// Elegoo Neptune 4, 4 Pro, 4 Plus and 4 Max.
const ELEGOO_NEPTUNE4_START = `M400 ; wait for moves to finish
M220 S100 ; set feed speed to 100%
M221 S100 ; set flow rate to 100%
M104 S140 ; set nozzle temp for homing
M190 S{bed_temp} ; wait for bed temp
G90 ; absolute coordinates
G28 ; home
G1 Z10 F300 ; lift nozzle
G1 X{print_bed_max[0] / 2 - 50} Y0.5 F6000 ; move to purge start
G1 Z0.4 F300 ; lower nozzle
M109 S{nozzle_temp} ; wait for nozzle temp
G92 E0 ; reset extruder
G1 X{print_bed_max[0] / 2 + 50} E30 F400 ; draw the first line
G1 Z0.6 F120 ; move to the side a little
G1 X{print_bed_max[0] / 2 + 47} F3000 ; move to the side a little
G92 E0 ; reset extruder`;

const SOVOL_SV07_START = `G28 ; home
G90 ; absolute coordinates
G1 X0 F9000 ; move to X0
G1 Y20 F9000 ; move to Y20
G1 Z0.300 F600 ; lower nozzle
G1 Y0 F9000 ; move to Y0
G91 ; relative moves
M83 ; relative extrusion
M140 S{bed_temp} ; set bed temp
M104 S{nozzle_temp} ; set nozzle temp
M190 S{bed_temp} ; wait for bed temp
M109 S{nozzle_temp} ; wait for nozzle temp
G1 E25 F480 ; load filament
G4 P1000 ; wait
G1 E-0.200 Z5 F600 ; retract and lift
G1 X55.000 Y0.000 F6000 ; move to purge start
G1 Z-4.800 F600 ; lower nozzle
G1 X55.000 E13.2 F3000 ; purge line
G1 X55.000 E8.8 F3000 ; purge line
G1 Y1 E0.16 F3000 ; purge line
G1 X-55.000 E8.8 F3000 ; purge line
G1 X-55.000 E13.2 F3000 ; purge line
G1 Y1 E0.24 F3000 ; purge line
G1 X55.000 E13.2 F3000 ; purge line
G1 X55.000 E8.8 F3000 ; purge line
G1 E-0.200 Z1 F600 ; retract and lift
M400 ; wait for moves to finish`;

// Sovol SV08. SV08 Max has its own profile with print-bound expressions, so it keeps the flavor template.
const SOVOL_SV08_START = `G28 ; home
G90 ; absolute coordinates
G1 X0 F9000 ; move to X0
G1 Y20 ; move to Y20
G1 Z0.600 F600 ; lower nozzle
G1 Y0 F9000 ; move to Y0
START_PRINT ; run the Sovol start macro
G90 ; absolute coordinates
G1 X0 F9000 ; move to X0
G1 Y20 ; move to Y20
G1 Z0.600 F600 ; lower nozzle
G1 Y0 F9000 ; move to Y0
M400 ; wait for moves to finish
G91 ; relative moves
M83 ; relative extrusion
M140 S{bed_temp} ; set bed temp
M104 S{nozzle_temp} ; set nozzle temp
M190 S{bed_temp} ; wait for bed temp
M109 S{nozzle_temp} ; wait for nozzle temp
G1 E25 F300 ; load filament
G4 P1000 ; wait
G1 E-0.200 Z5 F600 ; retract and lift
G1 X88.000 F9000 ; move to purge start
G1 Z-5.000 F600 ; lower nozzle
G1 X87.000 E20.88 F1800 ; purge line
G1 X87.000 E13.92 F1800 ; purge line
G1 Y1 E0.16 F1800 ; purge line
G1 X-87.000 E13.92 F1800 ; purge line
G1 X-87.000 E20.88 F1800 ; purge line
G1 Y1 E0.24 F1800 ; purge line
G1 X87.000 E20.88 F1800 ; purge line
G1 X87.000 E13.92 F1800 ; purge line
G1 E-0.200 Z1 F600 ; retract and lift
M400 ; wait for moves to finish`;

// Voxelab Aquila X2 (the OrcaSlicer profile). The original Aquila keeps the flavor template.
const VOXELAB_AQUILA_START = `G90 ; use absolute coordinates
M83 ; extruder relative mode
M140 S{bed_temp} ; set final bed temp
M104 S150 ; set temporary nozzle temp to prevent oozing during homing
G4 S10 ; allow partial nozzle warmup
G28 ; home all axis
G1 Z50 F240 ; lift nozzle
G1 X2 Y10 F3000 ; move to purge start
M104 S{nozzle_temp} ; set final nozzle temp
M190 S{bed_temp} ; wait for bed temp to stabilize
M109 S{nozzle_temp} ; wait for nozzle temp to stabilize
G1 Z0.28 F240 ; lower nozzle
G92 E0 ; reset extruder
G1 Y140 E10 F1500 ; prime the nozzle
G1 X2.3 F5000 ; move to the side a little
G92 E0 ; reset extruder
G1 Y10 E10 F1200 ; prime the nozzle
G92 E0 ; reset extruder`;

/** Stock start G-code for non-Prusa presets, by preset id. */
export const BRAND_START_GCODE: Record<string, string> = {
  'voron-0': VORON_START,
  'voron-trident-250': VORON_START,
  'voron-trident-300': VORON_START,
  'voron-trident-350': VORON_START,
  'voron-2-4-300': VORON_START,
  'voron-350': VORON_START,
  'creality-k1': CREALITY_K1_START,
  'creality-k1c': CREALITY_K1_START,
  'creality-k1-se': CREALITY_K1_START,
  'creality-k1-max': CREALITY_K1_START,
  'creality-k2': CREALITY_K2_START,
  'creality-k2-plus': CREALITY_K2_START,
  'creality-k2-pro': CREALITY_K2_START,
  'creality-ender-3-v3-ke': ENDER_3_V3_KE_START,
  'elegoo-neptune-4': ELEGOO_NEPTUNE4_START,
  'elegoo-neptune-4-pro': ELEGOO_NEPTUNE4_START,
  'elegoo-neptune-4-plus': ELEGOO_NEPTUNE4_START,
  'elegoo-neptune-4-max': ELEGOO_NEPTUNE4_START,
  'sovol-sv07': SOVOL_SV07_START,
  'sovol-sv08': SOVOL_SV08_START,
  'voxelab-aquila-x2': VOXELAB_AQUILA_START,
};
