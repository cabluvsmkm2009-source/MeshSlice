// Longer help for single settings. The info button beside a setting shows it.
import type { PrintSettings } from '../core/types';

export const SETTING_HELP: Partial<Record<keyof PrintSettings, string>> = {
  layerHeight: 'Thinner layers look smoother and take longer. About half the nozzle width is a good start.',
  adaptiveLayers:
    'Prints thinner layers on slopes and curves, down to the min layer height. Straight walls print at the layer height. Built-in engine and OrcaSlicer.',
  variableLayerHeight:
    'Bands are heights above the bed. Inside a band the layer prints at its own layer height; outside it uses the normal one. Adaptive layers stay on top of bands. Built-in engine and OrcaSlicer.',
  wallGenerator:
    'Arachne changes the wall count and width in thin sections, so narrow walls fill solid. Classic uses the set wall width everywhere.',
  preciseWalls: 'Prints the outer wall at the nozzle width with an exact outer inset.',
  scarfSeam: 'Eases the outer wall flow in and out over the scarf length, so the seam is harder to see.',
  polyholeCorrection: 'Moves the walls of small round holes (up to 8 mm radius) outward by the hole expansion.',
  gapFill: 'Puts dense single lines into narrow walls where normal infill leaves holes.',
  monotonicTop: 'Prints the top lines in one direction and in order, so the nozzle does not go back over them.',
  ironing: 'Goes over the top surface again with slow, low-flow lines to make it smooth.',
  fuzzySkin:
    'Adds small random bumps to every outer wall. Paint the Fuzzy skin brush on a model to add them only there, even when this is off.',
  support:
    'Prints material under parts that would otherwise hang in the air. Paint the support brushes to force or block support on a model.',
  supportStyle:
    'Normal prints one direction per layer. Grid prints two crossing directions. Snug adds a wall around the support. Organic prints thin round branches that merge into trunks. Tree adds one outline with a coarse lattice. Hybrid combines tree walls with grid fill.',
  supportOverhangAngle: 'Support grows up to overhangs that are flatter than this angle.',
  supportPlacement: 'Build plate only stops support from standing on the model itself.',
  supportInterfaceLayers: 'Dense layers right below the overhang. They make a smoother underside.',
  raft: 'Prints dense base layers under the whole plate. It replaces skirt and brim.',
  adhesion:
    'A skirt is a line around the print that starts the flow. A brim is flat loops touching the model, for a better grip on the bed.',
  bridgeSpeed: 'Speed for lines over air. Those layers also get full fan.',
  overhangSpeed: 'Outer wall speed on layers with an overhang.',
  skirtSpeed: 'Skirt and brim also stay at or below the first layer speed.',
  acceleration:
    'The built-in engine uses it for the time estimate only. An acceleration in the start G-code (M204 or SET_VELOCITY_LIMIT) wins.',
  maxVolumetricSpeed: 'How much plastic the hotend can melt. Faster lines are slowed to it. 0 is no limit.',
  pressureAdvance: '0 is off. Klipper gets SET_PRESSURE_ADVANCE and Marlin gets M900.',
  layerTempStep:
    'For a temperature tower: every step height, measured up from the bed, the nozzle temperature changes by this amount. 0 is off.',
  primeTower:
    'After each color change a small tower prints first, to clear the old color from the nozzle. It needs two or more colors. The built-in engine puts a 20 × 20 mm tower in a free corner; OrcaSlicer and PrusaSlicer place and size their own.',
  printSequence:
    'One object at a time prints all layers of one object before the next. Make sure the print head clears finished objects. With supports, a raft or several colors the built-in engine keeps the by-layer order.',
  purgeLength: 'Adds a purge line on the prime tower after a tool change.',
  oozeControl: 'Retracts and wipes the old tool before a tool change.',
  bedMesh:
    'Load saved mesh adds M420 S1 (Marlin) or BED_MESH_PROFILE LOAD=default (Klipper), and the printer must have a saved mesh. Probe each print adds G29 or BED_MESH_CALIBRATE after the bed is hot, and the printer needs a bed probe.',
  objectColors:
    'Gives each model color its own filament. This needs a printer that can change filament. Painted models always print in their colors.',
  pauseAtZ: '0 is off. A pause writes M0 on Marlin and RepRap, and PAUSE on Klipper, once.',
  layerChangeGcode: 'Runs at the start of every layer, on every engine.',
};
