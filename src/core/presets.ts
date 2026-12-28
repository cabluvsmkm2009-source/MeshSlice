import {
  FLAVOR_END_GCODE,
  FLAVOR_START_GCODE,
  type GcodeFlavor,
  type PrintSettings,
} from './types';
import { BRAND_START_GCODE } from './brandTemplates';
import { PRUSA_END_GCODE, PRUSA_PRESET_NOTES, PRUSA_START_GCODE } from './prusaTemplates';

/** Start templates of the presets that do not use a flavor template. */
const START_TEMPLATES: Record<string, string> = { ...BRAND_START_GCODE, ...PRUSA_START_GCODE };

export interface PrinterPreset {
  id: string;
  label: string;
  /** Group in the printer list: "Filament" or "Resin (bed layout only)". Not set for user presets. */
  group?: string;
  /** Brand, used to sort the list and to match brand searches. Not set for user presets. */
  brand?: string;
  /** True for resin printers: the plate size applies, but MeshSlice makes filament (FDM) G-code only. */
  resin?: boolean;
  /** Note shown under the printer fields when this preset is active (e.g. brands that need their own slicer). */
  note?: string;
  patch: Partial<PrintSettings>;
}

export interface MaterialPreset {
  id: string;
  label: string;
  patch: Partial<PrintSettings>;
}

/** Last column: a G-code flavor when it is not Marlin, or "resin" for a resin printer. */
type PrinterRow = [id: string, name: string, group: string, bedX: number, bedY: number, bedZ: number, option?: 'klipper' | 'reprap' | 'resin'];

/**
 * Brands whose printers do not take a plain MeshSlice G-code file from this app.
 * The preset still fills in the bed, but the note under the printer fields says so.
 */
const PROPRIETARY_NOTES: Record<string, string> = {
  'Bambu Lab': 'Bambu Lab printers print jobs made in Bambu Studio or OrcaSlicer. Plain MeshSlice G-code may not start from the printer screen or the cloud. This preset sets the bed size and layout only.',
  MakerBot: 'MakerBot printers print .makerbot files from MakerBot Print or UltiMaker Cura. This preset sets the bed size and layout only.',
  UltiMaker: 'UltiMaker S-series printers print .ufp job files from UltiMaker Cura. This preset sets the bed size and layout only.',
};

/**
 * Printer beds in mm (X × Y × Z), listed by brand: the generic bed, then the printers from the
 * 3dprinterlist.com plate list (Nov 2026; most rows there are marked manufacturer spec, verify).
 * Voron presets and the stock Klipper printers (Creality K1/K2/V3 KE, Elegoo Neptune 4, QIDI, Sovol SV07/SV08,
 * FLSun, FlashForge 5M/AD5X, Artillery X4 Plus) use Klipper, the Ender-3 preset uses RepRap, all others Marlin. Resin printers fill the
 * same fields as the others, but MeshSlice makes filament (FDM) G-code only, not resin print files.
 * In the printer list, filament printers are in the "Filament" group and resin printers in the
 * "Resin (bed layout only)" group; inside each group the printers are sorted by brand, A to Z
 * (the generic bed stays first).
 */
const PRINTER_ROWS: PrinterRow[] = [
  ['generic-220', 'Generic', 'Generic', 220, 220, 250],
  ['bambu-h3c', 'Bambu Lab H3C', 'Bambu Lab', 330, 320, 325],
  ['bambu-h2d', 'Bambu Lab H2D', 'Bambu Lab', 350, 320, 325],
  ['bambu-x2d', 'Bambu Lab X2D', 'Bambu Lab', 256, 256, 260],
  ['bambu-p2s', 'Bambu Lab P2S', 'Bambu Lab', 256, 256, 256],
  ['bambu-h2s', 'Bambu Lab H2S', 'Bambu Lab', 340, 320, 340],
  ['bambu-a1', 'Bambu Lab A1', 'Bambu Lab', 256, 256, 256],
  ['bambu-a1-mini', 'Bambu Lab A1 mini', 'Bambu Lab', 180, 180, 180],
  ['bambu-a2l', 'Bambu Lab A2L', 'Bambu Lab', 330, 320, 325],
  ['bambu-x1-carbon', 'Bambu Lab X1 Carbon', 'Bambu Lab', 256, 256, 256],
  ['bambu-x1e', 'Bambu Lab X1E', 'Bambu Lab', 256, 256, 256],
  ['bambu-p1s', 'Bambu Lab P1S', 'Bambu Lab', 256, 256, 256],
  ['bambu-p1p', 'Bambu Lab P1P', 'Bambu Lab', 256, 256, 256],
  // Kept from the earlier list (same bed as the X1 and P1 rows above) so saved projects that picked it still match.
  ['bambu-x1', 'Bambu Lab X1 / P1', 'Bambu Lab', 256, 256, 256],
  ['prusa-core-one', 'Prusa CORE One+', 'Prusa', 250, 220, 270],
  ['prusa-core-one-l', 'Prusa CORE One L', 'Prusa', 300, 300, 330],
  ['prusa-core-one-indx', 'Prusa Core One+ INDX', 'Prusa', 248, 205, 270],
  ['prusa-xl', 'Prusa XL', 'Prusa', 360, 360, 360],
  ['prusa-mk4s', 'Prusa MK4S', 'Prusa', 250, 210, 220],
  ['prusa-mk4', 'Prusa MK4', 'Prusa', 250, 210, 220],
  ['prusa-mk3s', 'Prusa MK3S+', 'Prusa', 250, 210, 210],
  ['prusa-mini', 'Prusa MINI+', 'Prusa', 180, 180, 180],
  ['creality-k2-pro', 'Creality K2 Pro', 'Creality', 300, 300, 300, 'klipper'],
  ['creality-k2-plus', 'Creality K2 Plus', 'Creality', 350, 350, 350, 'klipper'],
  ['creality-sparkx-i7', 'Creality SparkX i7', 'Creality', 260, 260, 255, 'klipper'],
  ['creality-k2', 'Creality K2', 'Creality', 260, 260, 260, 'klipper'],
  ['creality-ender-3-v3', 'Creality Ender 3 V3', 'Creality', 220, 220, 250],
  ['creality-ender-3-v3-plus', 'Creality Ender 3 V3 Plus', 'Creality', 300, 300, 330],
  ['ender-3', 'Creality Ender-3 (RepRap)', 'Creality', 220, 220, 250, 'reprap'],
  ['creality-ender-3-v2', 'Creality Ender 3 V2', 'Creality', 220, 220, 250],
  ['creality-ender-3-neo', 'Creality Ender 3 Neo', 'Creality', 220, 220, 250],
  ['creality-ender-3-s1', 'Creality Ender 3 S1', 'Creality', 220, 220, 270],
  ['creality-ender-3-s1-pro', 'Creality Ender 3 S1 Pro', 'Creality', 220, 220, 270],
  ['creality-ender-3-v3-se', 'Creality Ender 3 V3 SE', 'Creality', 220, 220, 250],
  ['creality-ender-3-v3-ke', 'Creality Ender 3 V3 KE', 'Creality', 220, 220, 240, 'klipper'],
  ['creality-ender-3-max', 'Creality Ender 3 Max', 'Creality', 300, 300, 340],
  ['creality-ender-5', 'Creality Ender 5', 'Creality', 220, 220, 300],
  ['creality-ender-5-plus', 'Creality Ender 5 Plus', 'Creality', 350, 350, 400],
  ['creality-ender-2-pro', 'Creality Ender 2 Pro', 'Creality', 165, 165, 180],
  ['creality-cr-10', 'Creality CR-10', 'Creality', 300, 300, 400],
  ['creality-cr-10-se', 'Creality CR-10 SE', 'Creality', 220, 220, 265],
  ['creality-cr-6-se', 'Creality CR-6 SE', 'Creality', 235, 235, 250],
  ['creality-k1', 'Creality K1', 'Creality', 220, 220, 250, 'klipper'],
  ['creality-k1c', 'Creality K1C', 'Creality', 220, 220, 250, 'klipper'],
  ['creality-k1-se', 'Creality K1 SE', 'Creality', 220, 220, 250, 'klipper'],
  ['creality-k1-max', 'Creality K1 Max', 'Creality', 300, 300, 300, 'klipper'],
  ['creality-hi', 'Creality Hi', 'Creality', 260, 260, 300, 'klipper'],
  ['creality-cr-m4', 'Creality CR-M4', 'Creality', 450, 450, 470],
  ['anycubic-kobra-s1', 'Anycubic Kobra S1', 'Anycubic', 250, 250, 250],
  ['anycubic-kobra-x', 'Anycubic Kobra X', 'Anycubic', 260, 260, 260],
  ['anycubic-kobra-3-max-v2', 'Anycubic Kobra 3 Max V2', 'Anycubic', 420, 420, 500],
  ['anycubic-kobra-2', 'Anycubic Kobra 2', 'Anycubic', 220, 220, 250],
  ['anycubic-kobra-2-pro', 'Anycubic Kobra 2 Pro', 'Anycubic', 220, 220, 250],
  ['anycubic-kobra-2-neo', 'Anycubic Kobra 2 Neo', 'Anycubic', 220, 220, 250],
  ['anycubic-kobra-2-max', 'Anycubic Kobra 2 Max', 'Anycubic', 420, 420, 500],
  ['anycubic-kobra-3', 'Anycubic Kobra 3', 'Anycubic', 250, 250, 260],
  ['anycubic-vyper', 'Anycubic Vyper', 'Anycubic', 245, 245, 260],
  ['anycubic-mega-s', 'Anycubic Mega S', 'Anycubic', 210, 210, 205],
  ['anycubic-chiron', 'Anycubic Chiron', 'Anycubic', 400, 400, 450],
  ['elegoo-neptune-3-pro', 'Elegoo Neptune 3 Pro', 'Elegoo', 225, 225, 280],
  ['elegoo-neptune-4', 'Elegoo Neptune 4', 'Elegoo', 225, 225, 265, 'klipper'],
  ['elegoo-neptune-4-pro', 'Elegoo Neptune 4 Pro', 'Elegoo', 225, 225, 265, 'klipper'],
  ['elegoo-neptune-4-plus', 'Elegoo Neptune 4 Plus', 'Elegoo', 320, 320, 385, 'klipper'],
  ['elegoo-neptune-4-max', 'Elegoo Neptune 4 Max', 'Elegoo', 420, 420, 480, 'klipper'],
  ['elegoo-neptune-3-max', 'Elegoo Neptune 3 Max', 'Elegoo', 420, 420, 500],
  ['elegoo-centauri-carbon', 'Elegoo Centauri Carbon', 'Elegoo', 256, 256, 256],
  ['elegoo-orangestorm-giga', 'Elegoo OrangeStorm Giga', 'Elegoo', 800, 800, 1000],
  ['elegoo-centauri-carbon-2', 'Elegoo Centauri Carbon 2', 'Elegoo', 256, 256, 256],
  ['qidi-max4', 'QIDI Max4', 'QIDI', 390, 390, 340, 'klipper'],
  ['qidi-plus4', 'QIDI Plus4', 'QIDI', 305, 305, 280, 'klipper'],
  ['qidi-q1-pro', 'QIDI Q1 Pro', 'QIDI', 245, 245, 240, 'klipper'],
  ['qidi-x-plus-3', 'QIDI X-Plus 3', 'QIDI', 280, 280, 270, 'klipper'],
  ['qidi-x-max-3', 'QIDI X-Max 3', 'QIDI', 325, 325, 315, 'klipper'],
  ['qidi-x-smart-3', 'QIDI X-Smart 3', 'QIDI', 175, 180, 170, 'klipper'],
  ['sovol-zero', 'Sovol Zero', 'Sovol', 152, 152, 152, 'klipper'],
  ['sovol-m1d', 'Sovol M1D', 'Sovol', 300, 300, 350, 'klipper'],
  ['sovol-sv06', 'Sovol SV06', 'Sovol', 220, 220, 250],
  ['sovol-sv06-plus', 'Sovol SV06 Plus', 'Sovol', 300, 300, 340],
  ['sovol-sv07', 'Sovol SV07', 'Sovol', 220, 220, 250, 'klipper'],
  ['sovol-sv08', 'Sovol SV08', 'Sovol', 350, 350, 345, 'klipper'],
  ['sovol-sv08-max', 'Sovol SV08 Max', 'Sovol', 500, 500, 500, 'klipper'],
  ['flsun-s1-pro', 'FLSun S1 Pro', 'FLSun', 320, 320, 430, 'klipper'],
  ['flsun-v400-round-bed', 'FLSun V400 (round bed)', 'FLSun', 300, 300, 410, 'klipper'],
  ['flsun-t1-pro', 'FLSun T1 Pro', 'FLSun', 250, 250, 330, 'klipper'],
  ['flsun-sr-round-bed', 'FLSun SR (round bed)', 'FLSun', 260, 260, 330, 'klipper'],
  ['flashforge-ad5x', 'FlashForge AD5X', 'FlashForge', 220, 220, 220, 'klipper'],
  ['flashforge-adventurer-5m', 'FlashForge Adventurer 5M', 'FlashForge', 220, 220, 220, 'klipper'],
  ['flashforge-adventurer-5m-pro', 'FlashForge Adventurer 5M Pro', 'FlashForge', 220, 220, 220, 'klipper'],
  ['flashforge-creator-3-pro', 'FlashForge Creator 3 Pro', 'FlashForge', 300, 250, 200],
  ['flashforge-guider-3-ultra', 'FlashForge Guider 3 Ultra', 'FlashForge', 300, 250, 300],
  ['snapmaker-u1', 'Snapmaker U1', 'Snapmaker', 270, 270, 270],
  ['snapmaker-j1', 'Snapmaker J1', 'Snapmaker', 300, 200, 200],
  ['snapmaker-artisan', 'Snapmaker Artisan', 'Snapmaker', 400, 400, 400],
  ['snapmaker-original', 'Snapmaker Original', 'Snapmaker', 125, 125, 125],
  ['artillery-sidewinder-x2', 'Artillery Sidewinder X2', 'Artillery', 300, 300, 400],
  ['artillery-genius-pro', 'Artillery Genius Pro', 'Artillery', 220, 220, 250],
  ['artillery-sidewinder-x4-plus', 'Artillery Sidewinder X4 Plus', 'Artillery', 300, 300, 400, 'klipper'],
  ['artillery-hornet', 'Artillery Hornet', 'Artillery', 220, 220, 250],
  ['ankermake-m5', 'AnkerMake M5', 'AnkerMake', 235, 235, 250],
  ['ankermake-m5c', 'AnkerMake M5C', 'AnkerMake', 220, 220, 250],
  ['ultimaker-s5', 'UltiMaker S5', 'UltiMaker', 330, 240, 300],
  ['ultimaker-s3', 'UltiMaker S3', 'UltiMaker', 230, 190, 200],
  ['ultimaker-s7', 'UltiMaker S7', 'UltiMaker', 330, 240, 300],
  ['makerbot-method', 'MakerBot Method', 'MakerBot', 190, 190, 196],
  ['makerbot-method-x', 'MakerBot Method X', 'MakerBot', 190, 190, 196],
  ['makerbot-replicator', 'MakerBot Replicator+', 'MakerBot', 295, 195, 165],
  ['lulzbot-taz-6', 'LulzBot TAZ 6', 'LulzBot', 280, 280, 286],
  ['lulzbot-taz-pro', 'LulzBot TAZ Pro', 'LulzBot', 280, 280, 286],
  ['lulzbot-mini-2', 'LulzBot Mini 2', 'LulzBot', 160, 160, 180],
  ['raise3d-e2', 'Raise3D E2', 'Raise3D', 330, 240, 240],
  ['raise3d-pro2', 'Raise3D Pro2', 'Raise3D', 305, 305, 300],
  ['raise3d-pro3', 'Raise3D Pro3', 'Raise3D', 300, 300, 300],
  ['raise3d-pro3-plus', 'Raise3D Pro3 Plus', 'Raise3D', 300, 300, 605],
  ['voron-0', 'Voron 0 (Klipper)', 'Voron (DIY)', 120, 120, 120, 'klipper'],
  ['voron-trident-250', 'Voron Trident 250 (Klipper)', 'Voron (DIY)', 250, 250, 250, 'klipper'],
  ['voron-trident-300', 'Voron Trident 300 (Klipper)', 'Voron (DIY)', 300, 300, 250, 'klipper'],
  ['voron-trident-350', 'Voron Trident 350 (Klipper)', 'Voron (DIY)', 350, 350, 250, 'klipper'],
  ['voron-2-4-300', 'Voron 2.4 300 (Klipper)', 'Voron (DIY)', 300, 300, 300, 'klipper'],
  ['voron-350', 'Voron 2.4 (Klipper)', 'Voron (DIY)', 350, 350, 350, 'klipper'],
  ['monoprice-select-mini-v2', 'Monoprice Select Mini V2', 'Monoprice', 120, 120, 120],
  ['dremel-digilab-3d45', 'Dremel DigiLab 3D45', 'Dremel', 255, 155, 170],
  ['dremel-3d20', 'Dremel 3D20', 'Dremel', 230, 150, 140],
  ['tronxy-x5sa', 'Tronxy X5SA', 'Tronxy', 330, 330, 400],
  ['geeetech-a10', 'Geeetech A10', 'Geeetech', 220, 220, 260],
  ['longer-lk5-pro', 'Longer LK5 Pro', 'Longer', 300, 300, 400],
  ['biqu-b1', 'BIQU B1', 'BIQU', 235, 235, 270],
  ['kingroon-kp3s-pro', 'Kingroon KP3S Pro', 'Kingroon', 180, 180, 180],
  ['twotrees-bluer', 'Two Trees Bluer', 'Two Trees', 235, 235, 280],
  ['voxelab-aquila', 'Voxelab Aquila', 'Voxelab', 220, 220, 250],
  ['voxelab-aquila-x2', 'Voxelab Aquila X2', 'Voxelab', 220, 220, 250],
  ['elegoo-mars-5-ultra', 'Elegoo Mars 5 Ultra', 'Elegoo', 153, 78, 165, 'resin'],
  ['elegoo-mars-3', 'Elegoo Mars 3', 'Elegoo', 143, 90, 175, 'resin'],
  ['elegoo-saturn-2', 'Elegoo Saturn 2', 'Elegoo', 219, 123, 250, 'resin'],
  ['elegoo-saturn-3-ultra', 'Elegoo Saturn 3 Ultra', 'Elegoo', 219, 123, 260, 'resin'],
  ['anycubic-photon-mono-m7-max', 'Anycubic Photon Mono M7 Max', 'Anycubic', 298, 164, 300, 'resin'],
  ['anycubic-photon-m3-max', 'Anycubic Photon M3 Max', 'Anycubic', 298, 164, 300, 'resin'],
  ['phrozen-sonic-mighty-8k', 'Phrozen Sonic Mighty 8K', 'Phrozen', 218, 123, 235, 'resin'],
  ['phrozen-sonic-mini-8k', 'Phrozen Sonic Mini 8K', 'Phrozen', 165, 72, 180, 'resin'],
  ['formlabs-form-3', 'Formlabs Form 3', 'Formlabs', 145, 145, 185, 'resin'],
  ['formlabs-form-4', 'Formlabs Form 4', 'Formlabs', 200, 125, 210, 'resin'],
  ['prusa-sl1s', 'Prusa SL1S', 'Prusa', 127, 80, 150, 'resin'],
];

/** Group name of the resin printers in the printer list. */
export const RESIN_GROUP = 'Resin (bed layout only)';

/**
 * A printer preset fills in the bed size, nozzle, filament and the start/end G-code of its flavor.
 * Prusa and selected brand presets use their own start G-code adapted from the slicer profiles.
 * Prusa presets also use their own end G-code.
 */
function printerPreset([id, name, group, bedX, bedY, bedZ, option]: PrinterRow): PrinterPreset {
  const resin = option === 'resin';
  const flavor: GcodeFlavor = option === 'klipper' || option === 'reprap' ? option : 'marlin';
  const note = PROPRIETARY_NOTES[group] ?? PRUSA_PRESET_NOTES[id];
  // Klipper printers show it in the name (Voron rows already say Klipper), so a search for "klipper" lists them all.
  const shownName = flavor === 'klipper' && !name.includes('(Klipper)')
    ? name.replace(' (round bed)', ' (Klipper, round bed)') + (name.includes('(round bed)') ? '' : ' (Klipper)')
    : name;
  return {
    id,
    // Resin printers are marked as bed layout only: MeshSlice makes filament (FDM) G-code, not resin print files.
    label: `${shownName}${resin ? ' (resin, bed layout only)' : ''} ${bedX} × ${bedY} × ${bedZ}`,
    // Printers sit in the Filament or Resin group, so resin printers stay apart from filament printers.
    group: resin ? RESIN_GROUP : 'Filament',
    brand: group,
    ...(resin ? { resin: true } : {}),
    ...(note ? { note } : {}),
    patch: {
      bedX, bedY, bedZ, nozzle: 0.4, filamentDiameter: 1.75,
      flavor,
      startGcode: START_TEMPLATES[id] ?? FLAVOR_START_GCODE[flavor],
      endGcode: PRUSA_END_GCODE[id] ?? FLAVOR_END_GCODE[flavor],
    },
  };
}

/** Sort rows by brand (case does not matter); rows of the same brand keep their list order. */
function sortRowsByBrand(rows: PrinterRow[]): PrinterRow[] {
  return [...rows].sort((a, b) => a[2].toLowerCase().localeCompare(b[2].toLowerCase()));
}

// The default Generic bed stays first in the Filament group; the other filament brands follow A to Z.
const GENERIC_ROW: PrinterRow[] = PRINTER_ROWS.filter((r) => r[0] === 'generic-220');
const FILAMENT_ROWS: PrinterRow[] = [
  ...GENERIC_ROW,
  ...sortRowsByBrand(PRINTER_ROWS.filter((r) => r[6] !== 'resin' && r[0] !== 'generic-220')),
];
const RESIN_ROWS: PrinterRow[] = sortRowsByBrand(PRINTER_ROWS.filter((r) => r[6] === 'resin'));

/** Common printer beds. Applying a preset fills in the printer fields and G-code. */
export const PRINTER_PRESETS: PrinterPreset[] = [...FILAMENT_ROWS, ...RESIN_ROWS].map(printerPreset);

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

/** Number of picked printers kept in the Recent group of the Printer list. */
export const MAX_RECENT_PRINTERS = 5;

/** Recent printer ids, newest first, without duplicates, at most MAX_RECENT_PRINTERS. */
export function addRecentPrinter(list: string[], id: string): string[] {
  if (!id) return list;
  return [id, ...list.filter((p) => p !== id)].slice(0, MAX_RECENT_PRINTERS);
}

export interface PrinterChoice {
  id: string;
  label: string;
  group?: string;
  brand?: string;
}

/**
 * True when every word of the search text is in the printer name or its brand.
 * A number must be a whole number: "ender 3" finds Ender-3 but not Ender-5 or a 300 mm bed.
 */
export function printerMatches(query: string, choice: { label: string; group?: string; brand?: string }): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = `${choice.brand ?? ''} ${choice.group ?? ''} ${choice.label}`.toLowerCase();
  const numbers = new Set(text.match(/\d+/g) ?? []);
  return words.every((w) => (/^\d+$/.test(w) ? numbers.has(w) : text.includes(w)));
}

export interface PrinterChoiceList {
  options: PrinterChoice[];
  /** Number of presets that match the search text (all presets when the text is empty). */
  matched: number;
}

/**
 * Options of the Printer drop-down, in display order.
 * Empty search: Custom first, then "Recent" (the last picked printers), then every preset in its group
 * (Filament, then Resin (bed layout only)).
 * Search text: only matching presets; the current preset stays in the list so the closed drop-down keeps its name.
 */
export function printerChoices(all: PrinterChoice[], current: string, recent: string[], query: string): PrinterChoiceList {
  const custom: PrinterChoice = { id: '', label: 'Custom' };
  if (!query.trim()) {
    const byId = new Map(all.map((p) => [p.id, p]));
    const seen = new Set<string>();
    const recentChoices: PrinterChoice[] = [];
    for (const id of recent) {
      if (seen.has(id)) continue;
      seen.add(id);
      const p = byId.get(id);
      if (p) recentChoices.push({ id: p.id, label: p.label, group: 'Recent' });
    }
    return { options: [custom, ...recentChoices, ...all], matched: all.length };
  }
  const matches = all.filter((p) => printerMatches(query, p));
  const options: PrinterChoice[] = current === '' ? [custom] : [];
  options.push(...matches);
  if (current !== '' && !matches.some((p) => p.id === current)) {
    const cur = all.find((p) => p.id === current);
    if (cur) options.push(cur);
  }
  return { options, matched: matches.length };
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

/** Template of a preset when its flavor matches, else undefined. */
function ownTemplate(flavor: GcodeFlavor, printerPreset: string | undefined, templates: Record<string, string>): string | undefined {
  if (!printerPreset) return undefined;
  const preset = PRINTER_PRESETS.find((p) => p.id === printerPreset);
  return preset?.patch.flavor === flavor ? templates[printerPreset] : undefined;
}

/**
 * Stock start G-code for a flavor and printer preset. A preset with its own template uses it
 * while its flavor matches; otherwise the flavor template is the stock start G-code.
 */
export function stockStartGcode(flavor: GcodeFlavor, printerPreset?: string): string {
  return ownTemplate(flavor, printerPreset, START_TEMPLATES) ?? FLAVOR_START_GCODE[flavor];
}

/** Stock end G-code for a flavor and printer preset. Prusa presets have their own end template. */
export function stockEndGcode(flavor: GcodeFlavor, printerPreset?: string): string {
  return ownTemplate(flavor, printerPreset, PRUSA_END_GCODE) ?? FLAVOR_END_GCODE[flavor];
}

/** True when the preset has its own start template for this flavor. */
export function hasPrinterStartGcode(flavor: GcodeFlavor, printerPreset?: string): boolean {
  return Boolean(ownTemplate(flavor, printerPreset, START_TEMPLATES));
}

/** True when the preset has its own end template for this flavor. */
export function hasPrinterEndGcode(flavor: GcodeFlavor, printerPreset?: string): boolean {
  return Boolean(ownTemplate(flavor, printerPreset, PRUSA_END_GCODE));
}

/** True when the text is a stock start template: a flavor template or a preset template. */
export function isStockStartGcode(text: string): boolean {
  return Object.values(FLAVOR_START_GCODE).includes(text) || Object.values(START_TEMPLATES).includes(text);
}

/** True when the text is a stock end template: a flavor template or a Prusa preset template. */
export function isStockEndGcode(text: string): boolean {
  return Object.values(FLAVOR_END_GCODE).includes(text) || Object.values(PRUSA_END_GCODE).includes(text);
}

/** Default start/end G-code for a flavor, with the printer preset's own templates when it has them. */
export function flavorTemplates(flavor: GcodeFlavor, printerPreset?: string): { startGcode: string; endGcode: string } {
  return {
    startGcode: stockStartGcode(flavor, printerPreset),
    endGcode: stockEndGcode(flavor, printerPreset),
  };
}
