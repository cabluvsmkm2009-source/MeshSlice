// Finds slicer settings by name, by the words people use for them, and by the switch that shows them.

/** More words for a setting. A switch also answers to the settings that only show while it is on. */
const ALSO: Record<string, string> = {
  'Nozzle temp': 'temperature hotend heat extruder',
  'Bed temp': 'temperature plate heat',
  'Temp step': 'temperature tower step height',
  Flow: 'extrusion multiplier rate',
  'Layer height': 'resolution thickness',
  'First layer': 'initial layer',
  'Adaptive layers': 'min layer height',
  'Variable layer height': 'bands range',
  'Line width': 'extrusion width',
  'Wall loops': 'perimeters shells count',
  'Top layers': 'top shell solid',
  'Bottom layers': 'bottom shell solid',
  'Wall generator': 'arachne classic',
  'Scarf seam': 'scarf length',
  'Polyhole correction': 'hole expansion',
  'Fuzzy skin': 'fuzzy thickness point distance',
  Density: 'percent amount',
  Pattern: 'gyroid grid lines honeycomb',
  'Generate support': 'supports enable',
  Style: 'tree supports',
  'Overhang angle': 'threshold supports',
  Raft: 'raft layers expansion',
  'Skirt or brim': 'adhesion skirt loops gap brim width',
  Travel: 'move speed',
  Acceleration: 'jerk',
  'Max flow': 'volumetric speed',
  'Pressure advance': 'linear advance k factor',
  Retraction: 'retract stringing',
  'Z-hop': 'lift',
  Fan: 'cooling part fan',
  'Prime tower': 'wipe tower purge',
  'Print sequence': 'one at a time by object',
  'Slicing engine': 'orcaslicer prusaslicer built-in',
  Filament: 'diameter',
  Flavor: 'firmware marlin klipper reprap',
  'Bed mesh': 'level leveling probe',
};

const words = (s: string): string[] =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** True when every word of the search starts a word of the setting, its group or its other names. */
export function settingMatches(query: string, label: string, group: string): boolean {
  const wanted = words(query);
  if (wanted.length === 0) return true;
  const own = words(`${label} ${ALSO[label] ?? ''}`);
  const all = [...own, ...words(group)];
  // The name of a group shows the whole group.
  return wanted.every((w) => all.some((h) => h.startsWith(w)));
}
