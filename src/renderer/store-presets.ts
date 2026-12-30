import {
  MATERIAL_PRESETS,
  PRINTER_PRESETS,
  addRecentPrinter,
  materialPatchFrom,
  printerPatchFrom,
  type MaterialPreset,
  type PrinterPreset,
} from '../core/presets';
import { NO_ORCA_PROFILE } from './store-orca';
import type { AppState } from './store-types';
import { staleSlice, withLayerClamp } from './store-helpers';
import type { StoreApi } from './store-core';

export function createPresetActions(
  c: StoreApi,
): Pick<
  AppState,
  'applyPrinterPreset' | 'applyMaterialPreset' | 'savePrinterPreset' | 'saveMaterialPreset' | 'deletePrinterPreset' | 'deleteMaterialPreset'
> {
  const { set, get, hist } = c;
  const allPrinter = (): PrinterPreset[] => [...PRINTER_PRESETS, ...get().userPrinterPresets];
  const allMaterial = (): MaterialPreset[] => [...MATERIAL_PRESETS, ...get().userMaterialPresets];
  /** Apply a printer or material preset: it fills the settings and is one undo step. */
  const applyPreset = (kind: 'printer' | 'material', id: string) => {
    const preset = (kind === 'printer' ? allPrinter() : allMaterial()).find((p) => p.id === id);
    if (!preset) return;
    set((st) => ({
      ...hist(st),
      ...staleSlice(st),
      ...(kind === 'printer'
        ? { printerPreset: id, recentPrinterPresets: addRecentPrinter(st.recentPrinterPresets, id) }
        : { materialPreset: id }),
      settings: withLayerClamp({ ...st.settings, ...(kind === 'printer' ? NO_ORCA_PROFILE : {}), ...preset.patch }),
      // A saved printer can bring other OrcaSlicer profiles with it.
      ...(kind === 'printer' ? { orcaOptions: null } : {}),
    }));
  };
  /** Save the current settings as a new user preset and make it the active preset. */
  const savePreset = (kind: 'printer' | 'material', name: string) => {
    const label = name.trim();
    if (!label) return;
    const st = get();
    const id = `${kind}_user_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const patch = kind === 'printer' ? printerPatchFrom(st.settings) : materialPatchFrom(st.settings);
    const preset = { id, label, patch };
    if (kind === 'printer') {
      set({
        userPrinterPresets: [...st.userPrinterPresets, preset],
        printerPreset: id,
        recentPrinterPresets: addRecentPrinter(st.recentPrinterPresets, id),
      });
    } else set({ userMaterialPresets: [...st.userMaterialPresets, preset], materialPreset: id });
  };
  /** Remove a user preset; the active preset becomes empty when it was that preset. */
  const deletePreset = (kind: 'printer' | 'material', id: string) => {
    const st = get();
    if (kind === 'printer') {
      set({
        userPrinterPresets: st.userPrinterPresets.filter((p) => p.id !== id),
        printerPreset: st.printerPreset === id ? '' : st.printerPreset,
        recentPrinterPresets: st.recentPrinterPresets.filter((p) => p !== id),
      });
    } else {
      set({
        userMaterialPresets: st.userMaterialPresets.filter((p) => p.id !== id),
        materialPreset: st.materialPreset === id ? '' : st.materialPreset,
      });
    }
  };
  return {
    applyPrinterPreset: (id) => applyPreset('printer', id),

    applyMaterialPreset: (id) => applyPreset('material', id),

    savePrinterPreset: (name) => savePreset('printer', name),

    saveMaterialPreset: (name) => savePreset('material', name),

    deletePrinterPreset: (id) => deletePreset('printer', id),

    deleteMaterialPreset: (id) => deletePreset('material', id),
  };
}
