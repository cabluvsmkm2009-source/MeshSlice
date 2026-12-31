// Print settings, presets and OrcaSlicer profiles.
import type { OrcaPrinterEntry, OrcaPrinterOptions } from '../../core/orcaCatalog';
import type { MaterialPreset, PrinterPreset } from '../../core/presets';
import type { GcodeFlavor, HeightRange, ObjectSettings, PrintSettings, SliceEngine } from '../../core/types';

export interface SettingsState {
  settings: PrintSettings;
  /** Printers OrcaSlicer has profiles for; null until loaded. */
  orcaPrinters: OrcaPrinterEntry[] | null;
  /** Profiles that fit the picked OrcaSlicer printer. */
  orcaOptions: OrcaPrinterOptions | null;
  orcaBusy: boolean;
  orcaError: string;
  printerPreset: string;
  materialPreset: string;
  userPrinterPresets: PrinterPreset[];
  userMaterialPresets: MaterialPreset[];
  /** Printer preset ids picked last, newest first (shown in the Recent group of the Printer list). */
  recentPrinterPresets: string[];
  /** OrcaSlicer's other settings and their values without the user's changes. null = not read yet. */
  orcaSettings: Record<string, string> | null;
  orcaSettingsError: string;
  /** Show every OrcaSlicer setting in the groups of the settings panel. */
  showAllSettings: boolean;

  setSettings: (patch: Partial<PrintSettings>) => void;
  /** Change one OrcaSlicer setting without a control of its own. null goes back to OrcaSlicer's value. */
  setOrcaExtra: (key: string, value: string | null) => void;
  setShowAllSettings: (on: boolean) => void;
  /** Ask OrcaSlicer for all its settings with the values this plate would get. */
  loadOrcaSettings: () => Promise<void>;
  /** Switch the slicing engine and pick a program path that belongs to it. */
  selectEngine: (engine: SliceEngine) => void;
  setFlavor: (flavor: GcodeFlavor) => void;
  applyPrinterPreset: (id: string) => void;
  applyMaterialPreset: (id: string) => void;
  savePrinterPreset: (name: string) => void;
  saveMaterialPreset: (name: string) => void;
  /** Read settings from a PrusaSlicer .ini, an OrcaSlicer .json or a MeshSlice settings file. */
  importSettingsProfile: () => Promise<void>;
  /** Save all current settings to a MeshSlice settings .json file. */
  exportSettingsProfile: () => Promise<void>;
  deletePrinterPreset: (id: string) => void;
  deleteMaterialPreset: (id: string) => void;
  toggleObjectCustom: (id: string, enabled: boolean) => void;
  patchObjectSettings: (id: string, patch: Partial<ObjectSettings>) => void;
  /** Add a height range modifier to an object, filling it with the current layer height and object settings. */
  addHeightRange: (id: string) => void;
  patchHeightRange: (id: string, rangeId: string, patch: Partial<HeightRange>) => void;
  removeHeightRange: (id: string, rangeId: string) => void;
  loadOrcaPrinters: () => Promise<void>;
  loadOrcaOptions: () => Promise<void>;
  pickOrcaPrinter: (printer: OrcaPrinterEntry) => Promise<void>;
  pickOrcaProcess: (name: string) => Promise<void>;
  pickOrcaFilament: (name: string) => Promise<void>;
  /** Slice with MeshSlice's own settings again. */
  clearOrcaProfile: () => void;
}
