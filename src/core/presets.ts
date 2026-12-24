import {
  FLAVOR_END_GCODE,
  FLAVOR_START_GCODE,
  type GcodeFlavor,
  type PrintSettings,
} from './types';

export interface PrinterPreset {
  id: string;
  label: string;
  patch: Partial<PrintSettings>;
}

export interface MaterialPreset {
  id: string;
  label: string;
  patch: Partial<PrintSettings>;
}

/** Common printer beds. Applying a preset fills in the printer fields and G-code. */
export const PRINTER_PRESETS: PrinterPreset[] = [
  {
    id: 'generic-220',
    label: 'Generic 220 × 220 × 250',
    patch: {
      bedX: 220, bedY: 220, bedZ: 250, nozzle: 0.4, filamentDiameter: 1.75,
      flavor: 'marlin', startGcode: FLAVOR_START_GCODE.marlin, endGcode: FLAVOR_END_GCODE.marlin,
    },
  },
  {
    id: 'prusa-mk3s',
    label: 'Prusa MK3S+ 250 × 210 × 210',
    patch: {
      bedX: 250, bedY: 210, bedZ: 210, nozzle: 0.4, filamentDiameter: 1.75,
      flavor: 'marlin', startGcode: FLAVOR_START_GCODE.marlin, endGcode: FLAVOR_END_GCODE.marlin,
    },
  },
  {
    id: 'prusa-mk4',
    label: 'Prusa MK4 250 × 210 × 220',
    patch: {
      bedX: 250, bedY: 210, bedZ: 220, nozzle: 0.4, filamentDiameter: 1.75,
      flavor: 'marlin', startGcode: FLAVOR_START_GCODE.marlin, endGcode: FLAVOR_END_GCODE.marlin,
    },
  },
  {
    id: 'bambu-x1',
    label: 'Bambu Lab X1 / P1 256 × 256 × 256',
    patch: {
      bedX: 256, bedY: 256, bedZ: 256, nozzle: 0.4, filamentDiameter: 1.75,
      flavor: 'marlin', startGcode: FLAVOR_START_GCODE.marlin, endGcode: FLAVOR_END_GCODE.marlin,
    },
  },
  {
    id: 'voron-350',
    label: 'Voron 2.4 (Klipper) 350 × 350 × 330',
    patch: {
      bedX: 350, bedY: 350, bedZ: 330, nozzle: 0.4, filamentDiameter: 1.75,
      flavor: 'klipper', startGcode: FLAVOR_START_GCODE.klipper, endGcode: FLAVOR_END_GCODE.klipper,
    },
  },
  {
    id: 'ender-3',
    label: 'Creality Ender-3 (RepRap) 220 × 220 × 250',
    patch: {
      bedX: 220, bedY: 220, bedZ: 250, nozzle: 0.4, filamentDiameter: 1.75,
      flavor: 'reprap', startGcode: FLAVOR_START_GCODE.reprap, endGcode: FLAVOR_END_GCODE.reprap,
    },
  },
];

/** Common filaments. Applying a preset fills in the material fields. */
export const MATERIAL_PRESETS: MaterialPreset[] = [
  {
    id: 'pla',
    label: 'PLA',
    patch: { nozzleTemp: 215, bedTemp: 60, flow: 100, retract: true, retractLength: 0.8, retractSpeed: 35, zHop: 0.2, fanPercent: 100 },
  },
  {
    id: 'petg',
    label: 'PETG',
    patch: { nozzleTemp: 240, bedTemp: 80, flow: 100, retract: true, retractLength: 0.8, retractSpeed: 30, zHop: 0.2, fanPercent: 50 },
  },
  {
    id: 'abs',
    label: 'ABS',
    patch: { nozzleTemp: 250, bedTemp: 100, flow: 100, retract: true, retractLength: 0.8, retractSpeed: 35, zHop: 0.2, fanPercent: 20 },
  },
  {
    id: 'tpu',
    label: 'TPU (flex)',
    patch: { nozzleTemp: 225, bedTemp: 45, flow: 100, retract: true, retractLength: 0.4, retractSpeed: 20, zHop: 0, fanPercent: 40 },
  },
];

/** Built-in and user presets together. User presets come first so they are easy to reach. */
export function allPrinterPresets(user: PrinterPreset[]): PrinterPreset[] {
  return [...user, ...PRINTER_PRESETS];
}

export function allMaterialPresets(user: MaterialPreset[]): MaterialPreset[] {
  return [...user, ...MATERIAL_PRESETS];
}

/** Printer fields that a saved printer preset stores. */
export function printerPatchFrom(s: PrintSettings): Partial<PrintSettings> {
  return {
    bedX: s.bedX,
    bedY: s.bedY,
    bedZ: s.bedZ,
    nozzle: s.nozzle,
    filamentDiameter: s.filamentDiameter,
    flavor: s.flavor,
    startGcode: s.startGcode,
    endGcode: s.endGcode,
  };
}

/** Material fields that a saved material preset stores. */
export function materialPatchFrom(s: PrintSettings): Partial<PrintSettings> {
  return {
    nozzleTemp: s.nozzleTemp,
    bedTemp: s.bedTemp,
    flow: s.flow,
    retract: s.retract,
    retractLength: s.retractLength,
    retractSpeed: s.retractSpeed,
    zHop: s.zHop,
    fanPercent: s.fanPercent,
  };
}

/** Default start/end G-code for a flavor. */
export function flavorTemplates(flavor: GcodeFlavor): { startGcode: string; endGcode: string } {
  return { startGcode: FLAVOR_START_GCODE[flavor], endGcode: FLAVOR_END_GCODE[flavor] };
}
