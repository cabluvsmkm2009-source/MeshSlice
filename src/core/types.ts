export type Vec3 = [number, number, number];

export type InfillPattern =
  'grid' | 'lines' | 'triangles' | 'trihexagon' | 'honeycomb' | 'gyroid' | 'cubic' | 'adaptivecubic' | 'concentric' | 'lightning';

/** Infill patterns in menu order, with a short note on what each one is good for. */
export const INFILL_PATTERNS: { id: InfillPattern; label: string; hint: string }[] = [
  { id: 'grid', label: 'Grid', hint: 'Fast and simple, with two crossing line directions. Good for everyday parts.' },
  { id: 'lines', label: 'Rectilinear (lines)', hint: 'Fastest full-coverage pattern. Strong along one direction.' },
  { id: 'triangles', label: 'Triangles', hint: 'Three line directions. Good shear and side-load resistance for flat parts.' },
  { id: 'trihexagon', label: 'Tri-hexagon', hint: 'Hexagons with triangles. Good shear and side-load resistance for flat parts.' },
  { id: 'honeycomb', label: 'Honeycomb', hint: 'Very rigid and impact resistant, but slower and uses more material.' },
  {
    id: 'gyroid',
    label: 'Gyroid',
    hint: 'Wavy lines that change angle and wave each layer (a 2D approximation of gyroid). Nearly equal strength in every direction.',
  },
  {
    id: 'cubic',
    label: 'Cubic',
    hint: 'Square grid that shifts each layer (a 2D approximation of cubic). Strong support in all three axes.',
  },
  { id: 'adaptivecubic', label: 'Adaptive cubic', hint: 'Dense near the walls and sparse in the center. Good for large parts.' },
  { id: 'concentric', label: 'Concentric', hint: 'Nested outlines. A usual choice for flexible parts such as TPU.' },
  {
    id: 'lightning',
    label: 'Lightning',
    hint: 'Sparse short branches. Fastest and uses the least filament, but adds almost no strength and does not support top surfaces.',
  },
];

export const INFILL_PATTERN_IDS: readonly InfillPattern[] = INFILL_PATTERNS.map((p) => p.id);

/** True for a valid infill pattern id. */
export function isInfillPattern(v: unknown): v is InfillPattern {
  return typeof v === 'string' && (INFILL_PATTERN_IDS as readonly string[]).includes(v);
}
export type ExternalEngine = 'orca' | 'prusaslicer';
export type SliceEngine = 'builtin' | ExternalEngine;
export type AdhesionType = 'skirt' | 'brim' | 'none';
export type SupportStyle = 'organic' | 'snug' | 'normal' | 'hybrid' | 'grid' | 'tree';
export const SUPPORT_STYLES: { id: SupportStyle; label: string }[] = [
  { id: 'organic', label: 'Organic' },
  { id: 'tree', label: 'Tree' },
  { id: 'snug', label: 'Snug' },
  { id: 'normal', label: 'Normal' },
  { id: 'hybrid', label: 'Hybrid' },
  { id: 'grid', label: 'Grid' },
];
export type SupportInterfacePattern = 'rectilinear' | 'concentric' | 'grid';
export const SUPPORT_INTERFACE_PATTERNS: { id: SupportInterfacePattern; label: string }[] = [
  { id: 'rectilinear', label: 'Rectilinear' },
  { id: 'concentric', label: 'Concentric' },
  { id: 'grid', label: 'Grid' },
];
export type SupportPlacement = 'everywhere' | 'buildplate';
export const SUPPORT_PLACEMENTS: { id: SupportPlacement; label: string }[] = [
  { id: 'everywhere', label: 'Everywhere' },
  { id: 'buildplate', label: 'Build plate only' },
];
export type WallGenerator = 'classic' | 'arachne';
export const WALL_GENERATORS: { id: WallGenerator; label: string }[] = [
  { id: 'classic', label: 'Classic' },
  { id: 'arachne', label: 'Arachne (variable width)' },
];
export type PrinterType = 'fdm' | 'resin';
export const PRINTER_TYPES: { id: PrinterType; label: string }[] = [
  { id: 'fdm', label: 'Filament (FDM)' },
  { id: 'resin', label: 'Resin (mask job)' },
];
export type PrintSequence = 'by-layer' | 'by-object';
export const PRINT_SEQUENCES: { id: PrintSequence; label: string }[] = [
  { id: 'by-layer', label: 'By layer' },
  { id: 'by-object', label: 'One object at a time' },
];
export type WallOrder = 'inner-first' | 'outer-first';
export type SeamPosition = 'aligned' | 'nearest' | 'random';
export type GcodeFlavor = 'marlin' | 'klipper' | 'reprap';

export const GCODE_FLAVORS: { id: GcodeFlavor; label: string }[] = [
  { id: 'marlin', label: 'Marlin' },
  { id: 'klipper', label: 'Klipper' },
  { id: 'reprap', label: 'RepRap' },
];

/** Bed mesh step in the start G-code: none, load a saved mesh, or probe the bed each print. */
export type BedMesh = 'off' | 'load' | 'probe';

export const BED_MESH_OPTIONS: { id: BedMesh; label: string }[] = [
  { id: 'off', label: 'Off' },
  { id: 'load', label: 'Load saved mesh' },
  { id: 'probe', label: 'Probe each print' },
];

export type Feature =
  | 'Travel'
  | 'Skirt'
  | 'Brim'
  | 'Raft'
  | 'Wall-Inner'
  | 'Wall-Outer'
  | 'Gap-Fill'
  | 'Solid'
  | 'Ironing'
  | 'Prime tower'
  | 'Infill'
  | 'Support';

export const FEATURES: Feature[] = [
  'Travel',
  'Skirt',
  'Brim',
  'Raft',
  'Wall-Inner',
  'Wall-Outer',
  'Gap-Fill',
  'Solid',
  'Ironing',
  'Prime tower',
  'Infill',
  'Support',
];

export const FEATURE_COLORS: Record<Feature, string> = {
  Travel: '#4f6690',
  Skirt: '#2ec4b6',
  Brim: '#84cc16',
  Raft: '#10b981',
  'Wall-Inner': '#ff9f1c',
  'Wall-Outer': '#ffd166',
  'Gap-Fill': '#f59e0b',
  Solid: '#ff7b54',
  Ironing: '#c084fc',
  'Prime tower': '#0ea5e9',
  Infill: '#e0457b',
  Support: '#a78bfa',
};

export const FEATURE_LABELS: Record<Feature, string> = {
  Travel: 'Travel',
  Skirt: 'Skirt',
  Brim: 'Brim',
  Raft: 'Raft',
  'Wall-Inner': 'Inner wall',
  'Wall-Outer': 'Outer wall',
  'Gap-Fill': 'Gap fill',
  Solid: 'Solid layer',
  Ironing: 'Ironing',
  'Prime tower': 'Prime tower',
  Infill: 'Infill',
  Support: 'Support',
};

// G21, G90 and M83 are not in this list: the engine always writes them right
// after the start G-code, so a custom template cannot change the print mode.
// Start templates: set the heaters, home while they heat, wait, then lay one
// prime line on the front edge (X 10 to 110, Y 3) so every bed of 120 mm and up
// holds it. No probe or mesh command here: a printer with a probe uses its own
// start G-code (or the user adds M420 S1 / G29) so a machine without a probe is safe.
const PRIME_LINE = [
  'G1 Z2 F3000 ; lift nozzle',
  'G1 X10 Y3 Z0.3 F5000 ; move to prime start',
  'G1 X110 Y3 Z0.3 F1500 E6 ; prime line',
  'G92 E0 ; reset extruder',
  'G1 Z2 F3000 ; lift before printing',
];

const MARLIN_START = [
  'M140 S{bed_temp} ; set bed temp',
  'M104 S{nozzle_temp} ; set nozzle temp',
  'G28 ; home all axes',
  'M190 S{bed_temp} ; wait for bed',
  'M109 S{nozzle_temp} ; wait for nozzle',
  'G92 E0 ; reset extruder',
  'M107 ; fan off',
  ...PRIME_LINE,
].join('\n');

const MARLIN_END = [
  'M107 ; fan off',
  'M104 S0 ; nozzle off',
  'M140 S0 ; bed off',
  'G91 ; relative moves',
  'G1 Z10 F3000 ; lift',
  'G90 ; absolute moves',
  'G28 X Y ; home XY',
  'M84 ; motors off',
].join('\n');

const KLIPPER_START = [
  'SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET={bed_temp} ; set bed temp',
  'M104 S{nozzle_temp} ; set nozzle temp',
  'G28 ; home all axes',
  'TEMPERATURE_WAIT SENSOR=heater_bed MINIMUM={bed_temp} ; wait for bed',
  'M109 S{nozzle_temp} ; wait for nozzle',
  'G92 E0 ; reset extruder',
  'M107 ; fan off',
  ...PRIME_LINE,
].join('\n');

const KLIPPER_END = [
  'M107 ; fan off',
  'TURN_OFF_HEATERS ; heaters off',
  'G91 ; relative moves',
  'G1 Z10 F3000 ; lift',
  'G90 ; absolute moves',
  'G28 X Y ; home XY',
  'M84 ; motors off',
].join('\n');

const REPRAP_START = [
  'M140 S{bed_temp} ; set bed temp',
  'M104 S{nozzle_temp} ; set nozzle temp',
  'G28 ; home all axes',
  'M190 S{bed_temp} ; wait for bed',
  'M109 S{nozzle_temp} ; wait for nozzle',
  'G92 E0 ; reset extruder',
  'M107 ; fan off',
  ...PRIME_LINE,
].join('\n');

const REPRAP_END = [
  'M107 ; fan off',
  'M104 S0 ; nozzle off',
  'M140 S0 ; bed off',
  'G91 ; relative moves',
  'G1 Z10 F3000 ; lift',
  'G90 ; absolute moves',
  'G1 X0 Y0 F3000 ; park at home',
  'M84 ; motors off',
].join('\n');

export const FLAVOR_START_GCODE: Record<GcodeFlavor, string> = {
  marlin: MARLIN_START,
  klipper: KLIPPER_START,
  reprap: REPRAP_START,
};

export const FLAVOR_END_GCODE: Record<GcodeFlavor, string> = {
  marlin: MARLIN_END,
  klipper: KLIPPER_END,
  reprap: REPRAP_END,
};

export const DEFAULT_START_GCODE = MARLIN_START;

export const DEFAULT_END_GCODE = MARLIN_END;

/** Settings that can be changed for one object on the plate. */
export interface ObjectSettings {
  perimeters: number;
  topLayers: number;
  bottomLayers: number;
  infillDensity: number; // percent
  infillPattern: InfillPattern;
}

export const OBJECT_SETTING_KEYS: (keyof ObjectSettings)[] = ['perimeters', 'topLayers', 'bottomLayers', 'infillDensity', 'infillPattern'];

/** One height band of Variable layer height: heights above the bed (mm) and the layer height in that band. */
export interface LayerHeightBand {
  fromZ: number;
  toZ: number;
  layerHeight: number;
}

/**
 * Height range modifier of one object: changes the layer height, walls and infill between two
 * heights above the bed (mm). Like the height range modifier in PrusaSlicer.
 */
export interface HeightRange {
  id: string;
  fromZ: number;
  toZ: number;
  layerHeight: number;
  perimeters: number;
  infillDensity: number; // percent
  infillPattern: InfillPattern;
}

/** The per-object settings a plate uses by default. */
export function objectSettingsFrom(s: PrintSettings): ObjectSettings {
  return {
    perimeters: s.perimeters,
    topLayers: s.topLayers,
    bottomLayers: s.bottomLayers,
    infillDensity: s.infillDensity,
    infillPattern: s.infillPattern,
  };
}

export interface PrintSettings {
  /** Printer name sent to external slicer profiles (empty uses "MeshSlice"). */
  printerName: string;
  /** Filament G-code output, or a resin mask job ZIP (PNG layers + manifest). */
  printerType: PrinterType;
  /** Resin layer height (mm). */
  resinLayerHeight: number;
  /** Normal resin layer exposure (s). */
  resinExposure: number;
  /** Number of long-exposure base layers. */
  resinBaseLayers: number;
  /** Base layer exposure (s). */
  resinBaseExposure: number;
  /** Resin mask pixel size (mm); capped so a mask side is at most 4096 px. */
  resinPixelSize: number;
  /** Resin lift distance (mm). */
  resinLiftDistance: number;
  /** Resin lift speed (mm/min). */
  resinLiftSpeed: number;
  /** Resin retract speed (mm/min). */
  resinRetractSpeed: number;
  // Printer
  bedX: number;
  bedY: number;
  bedZ: number;
  nozzle: number;
  filamentDiameter: number;
  nozzleTemp: number;
  /** Temperature change per height step for a temperature tower (°C). 0 = off. */
  layerTempStep: number;
  /** Height of one temperature step (mm), measured up from the bed. */
  layerTempStepHeight: number;
  bedTemp: number;
  flow: number; // percent
  // Quality
  layerHeight: number;
  firstLayerHeight: number;
  /** Adaptive layers (built-in engine): thin layers on slopes, down to minLayerHeight. */
  adaptiveLayers: boolean;
  /** Lowest layer height that adaptive layers use (mm). */
  minLayerHeight: number;
  /** Variable layer height (built-in engine): bands above the bed print at their own layer height. */
  variableLayerHeight: boolean;
  /** Height bands of Variable layer height (mm above the bed). */
  layerHeightBands: LayerHeightBand[];
  lineWidth: number;
  // Walls
  perimeters: number;
  topLayers: number;
  bottomLayers: number;
  wallOrder: WallOrder;
  /** Classic fixed-width walls, or variable-width walls that fill thin sections (Arachne style). */
  wallGenerator: WallGenerator;
  /** Tool path used for the outer wall. Precise walls keep the set outer wall width and corner shape. */
  preciseWalls: boolean;
  /** Polyhole correction: make small round holes a little larger to offset shrinkage. */
  polyholeCorrection: boolean;
  /** Extra hole radius for polyhole correction (mm). */
  polyholeCompensation: number;
  seamPosition: SeamPosition;
  /** Scarf seam: taper the outer wall flow at the seam over a short length. */
  scarfSeam: boolean;
  /** Length of the scarf seam taper (mm). */
  scarfLength: number;
  gapFill: boolean;
  /** Monotonic top fill: print top solid lines in one direction and keep them in order. */
  monotonicTop: boolean;
  /** Ironing: print slow, low-flow lines over top solid layers to smooth them. */
  ironing: boolean;
  /** Ironing flow in percent of normal flow. */
  ironingFlow: number;
  /** Ironing speed (mm/s). */
  ironingSpeed: number;
  /** Distance between ironing lines (mm). */
  ironingSpacing: number;
  /** Fuzzy skin: add small random bumps to outer walls (all outer walls; painted areas always use it). */
  fuzzySkin: boolean;
  /** How far fuzzy skin bumps stick out from the wall (mm). */
  fuzzySkinThickness: number;
  /** Distance between fuzzy skin bumps along the wall (mm). */
  fuzzySkinPointDist: number;
  // Infill
  infillDensity: number; // percent
  infillPattern: InfillPattern;
  // Support
  support: boolean;
  /** Support shape (built-in engine): grid columns or tree branches. */
  supportStyle: SupportStyle;
  supportOverhangAngle: number; // degrees from vertical
  supportDensity: number; // percent
  supportGap: number; // mm between support and model walls
  /** Pattern of the dense support interface layers. */
  supportInterfacePattern: SupportInterfacePattern;
  /** Where support may stand: on the model too, or on the build plate only. */
  supportPlacement: SupportPlacement;
  supportInterfaceLayers: number;
  supportSpeed: number; // mm/s
  /** Support interface (dense) layer speed (mm/s). */
  supportInterfaceSpeed: number;
  // Adhesion
  adhesion: AdhesionType;
  skirtLoops: number;
  skirtDistance: number;
  brimWidth: number; // mm
  /** Raft: dense base and interface layers under the whole model. */
  raft: boolean;
  /** Number of raft layers (base and interface). */
  raftLayers: number;
  /** How far the raft extends past the model outline (mm). */
  raftExpansion: number;
  // Speeds (mm/s)
  wallSpeed: number;
  infillSpeed: number;
  solidSpeed: number;
  /** Speed for solid lines over air (bridges), mm/s. */
  bridgeSpeed: number;
  /** Gap fill speed (mm/s). */
  gapFillSpeed: number;
  /** Skirt speed on the first layer (mm/s). */
  skirtSpeed: number;
  /** Brim speed on the first layer (mm/s). */
  brimSpeed: number;
  /** Outer wall speed on layers with overhang (mm/s). */
  overhangSpeed: number;
  firstLayerSpeed: number;
  travelSpeed: number;
  /** Print acceleration of the printer (mm/s²). For the time estimate; the start G-code can override it. */
  acceleration: number;
  /** Most plastic the hotend can melt (mm³/s). Faster print moves are slowed to it. 0 = no limit. */
  maxVolumetricSpeed: number;
  /** Pressure advance (linear advance). 0 = off. Klipper: SET_PRESSURE_ADVANCE, Marlin: M900. */
  pressureAdvance: number;
  // Retraction
  retract: boolean;
  retractLength: number;
  retractSpeed: number;
  retractMinTravel: number;
  zHop: number;
  /** Move back along the last extrusion path while retracting, to wipe the nozzle. */
  wipeOnRetract: boolean;
  /** Wipe along the last extrusion line before a travel move, also when retraction is off. */
  wipeBeforeTravel: boolean;
  /** Maximum wipe distance (mm). */
  wipeDistance: number;
  // Cooling
  fanPercent: number;
  fanFromLayer: number;
  // G-code
  flavor: GcodeFlavor;
  /** Bed mesh step added to the start G-code. Off = no mesh command. */
  bedMesh: BedMesh;
  startGcode: string;
  endGcode: string;
  // Post-processing (all engines)
  /** Extra G-code lines inserted at the start of every layer. Empty = none. */
  layerChangeGcode: string;
  /** Pause once when the print reaches this height in mm. 0 = off. */
  pauseAtZ: number;
  /** External slicers: give each model color its own filament. Off = unpainted models share one filament; paint always keeps its colors. */
  objectColors: boolean;
  /** Prime tower (built-in engine): print a small tower after each tool change to clear the old color. */
  primeTower: boolean;
  /** Per-extruder nozzle temperatures (°C). Empty uses Nozzle temp for every tool. */
  extruderTemps: number[];
  /** Per-extruder flow multipliers in percent. Empty uses Flow for every tool. */
  extruderFlows: number[];
  /** Per-extruder retraction lengths (mm). Empty uses Retraction length for every tool. */
  extruderRetractions: number[];
  /** Filament purge length at a tool change (mm). 0 = off. */
  purgeLength: number;
  /** Ooze control: retract and wipe the old tool before a tool change. */
  oozeControl: boolean;
  /** Print all layers of one object before the next, or all objects layer by layer. */
  printSequence: PrintSequence;
  // Engine
  engine: SliceEngine;
  externalPath: string;
  /** OrcaSlicer's own profiles picked for this print. Empty = send MeshSlice's settings on their own. */
  orcaVendor: string;
  orcaMachine: string;
  orcaProcess: string;
  orcaFilament: string;
  /** Settings as they were when the profiles were picked (JSON), so only later changes replace profile values. */
  orcaBase: string;
  /** OrcaSlicer settings without a control of their own that the user changed, by OrcaSlicer's name for them. */
  orcaExtra: Record<string, string>;
}

export const DEFAULT_SETTINGS: PrintSettings = {
  printerName: '',
  printerType: 'fdm',
  resinLayerHeight: 0.05,
  resinExposure: 2.5,
  resinBaseLayers: 4,
  resinBaseExposure: 25,
  resinPixelSize: 0.05,
  resinLiftDistance: 6,
  resinLiftSpeed: 60,
  resinRetractSpeed: 120,
  bedX: 220,
  bedY: 220,
  bedZ: 250,
  nozzle: 0.4,
  filamentDiameter: 1.75,
  nozzleTemp: 215,
  layerTempStep: 0,
  layerTempStepHeight: 5,
  bedTemp: 60,
  flow: 100,
  layerHeight: 0.2,
  firstLayerHeight: 0.3,
  adaptiveLayers: false,
  minLayerHeight: 0.1,
  variableLayerHeight: false,
  layerHeightBands: [],
  lineWidth: 0.45,
  perimeters: 2,
  topLayers: 5,
  bottomLayers: 4,
  wallOrder: 'inner-first',
  wallGenerator: 'classic',
  preciseWalls: false,
  polyholeCorrection: false,
  polyholeCompensation: 0.15,
  seamPosition: 'aligned',
  scarfSeam: false,
  scarfLength: 5,
  gapFill: true,
  monotonicTop: false,
  ironing: false,
  ironingFlow: 10,
  ironingSpeed: 30,
  ironingSpacing: 0.1,
  fuzzySkin: false,
  fuzzySkinThickness: 0.3,
  fuzzySkinPointDist: 0.8,
  infillDensity: 20,
  infillPattern: 'grid',
  support: false,
  supportStyle: 'grid',
  supportOverhangAngle: 50,
  supportDensity: 15,
  supportGap: 0.8,
  supportInterfacePattern: 'rectilinear',
  supportPlacement: 'everywhere',
  supportInterfaceLayers: 3,
  supportSpeed: 80,
  supportInterfaceSpeed: 50,
  adhesion: 'skirt',
  skirtLoops: 1,
  skirtDistance: 6,
  brimWidth: 5,
  raft: false,
  raftLayers: 3,
  raftExpansion: 2,
  wallSpeed: 60,
  infillSpeed: 100,
  solidSpeed: 80,
  bridgeSpeed: 30,
  gapFillSpeed: 40,
  skirtSpeed: 30,
  brimSpeed: 30,
  overhangSpeed: 30,
  firstLayerSpeed: 25,
  travelSpeed: 150,
  acceleration: 3000,
  maxVolumetricSpeed: 12,
  pressureAdvance: 0,
  retract: true,
  retractLength: 0.8,
  retractSpeed: 35,
  retractMinTravel: 2,
  zHop: 0.2,
  wipeOnRetract: false,
  wipeBeforeTravel: false,
  wipeDistance: 2,
  fanPercent: 100,
  fanFromLayer: 2,
  flavor: 'marlin',
  bedMesh: 'off',
  startGcode: DEFAULT_START_GCODE,
  endGcode: DEFAULT_END_GCODE,
  layerChangeGcode: '',
  pauseAtZ: 0,
  objectColors: false,
  primeTower: false,
  extruderTemps: [],
  extruderFlows: [],
  extruderRetractions: [],
  purgeLength: 0,
  oozeControl: false,
  printSequence: 'by-layer',
  engine: 'orca',
  externalPath: '',
  orcaVendor: '',
  orcaMachine: '',
  orcaProcess: '',
  orcaFilament: '',
  orcaBase: '',
  orcaExtra: {},
};
