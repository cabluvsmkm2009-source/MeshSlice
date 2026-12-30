// What a setting was before the user changed it: the picked profile or presets, else the default.
import { allMaterialPresets, allPrinterPresets } from '../core/presets';
import { readOrcaBase } from '../core/orcaCatalog';
import { DEFAULT_SETTINGS, type PrintSettings } from '../core/types';
import type { AppState } from './store-types';

type Source = Pick<AppState, 'settings' | 'printerPreset' | 'materialPreset' | 'userPrinterPresets' | 'userMaterialPresets'>;

let last: { key: unknown[]; value: PrintSettings } | null = null;

export function settingsAsPicked(st: Source): PrintSettings {
  const key = [st.settings.orcaBase, st.printerPreset, st.materialPreset, st.userPrinterPresets, st.userMaterialPresets];
  if (last && key.every((k, i) => k === last!.key[i])) return last.value;
  const picked =
    readOrcaBase(st.settings.orcaBase)?.settings ?? allPrinterPresets(st.userPrinterPresets).find((p) => p.id === st.printerPreset)?.patch;
  const material = allMaterialPresets(st.userMaterialPresets).find((p) => p.id === st.materialPreset)?.patch;
  const value = { ...DEFAULT_SETTINGS, ...picked, ...material } as PrintSettings;
  last = { key, value };
  return value;
}

export function isChanged(st: Source, k: keyof PrintSettings): boolean {
  return JSON.stringify(st.settings[k]) !== JSON.stringify(settingsAsPicked(st)[k]);
}
