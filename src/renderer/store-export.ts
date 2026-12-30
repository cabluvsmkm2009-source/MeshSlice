// Store actions for exporting models, G-code and settings.
import { manifoldsToBinarySTL } from '../core/stl';
import { manifoldsToObj, safeExportBaseName } from '../core/exporters';
import { exportSettingsText } from '../core/profile';
import { worldManifold, worldPaint, worldSupportPaint } from './scene';
import type { AppState, SceneObject } from './store-types';
import { exportName, ipcMessage, pickExportModels } from './store-helpers';
import { allPlates, plateSliceOf } from './store-slice';
import type { StoreApi } from './store-core';

export function createExportActions(
  c: StoreApi,
): Pick<
  AppState,
  | 'exportModelObj'
  | 'exportModel3mf'
  | 'exportSelectedFiles'
  | 'exportModelStl'
  | 'exportGcode'
  | 'exportAllPlates'
  | 'exportResinJob'
  | 'exportSettingsProfile'
> {
  const { set, get } = c;
  /** Export the models from pickExportModels, then show the saved path or the error. */
  const runExport = async (
    requireSelection: boolean,
    build: (list: SceneObject[], chosen: SceneObject[], st: AppState) => Promise<string | null>,
    failText: string,
  ): Promise<void> => {
    const st = get();
    const pick = pickExportModels(st, requireSelection);
    if (pick.error) {
      set({ notice: { kind: 'error', text: pick.error } });
      return;
    }
    try {
      const text = await build(pick.list, pick.chosen, st);
      if (text) set({ notice: { kind: 'info', text } });
    } catch (err) {
      set({ notice: { kind: 'error', text: ipcMessage(err) || failText } });
    }
  };
  return {
    exportModelObj: () =>
      runExport(
        false,
        async (list, chosen) => {
          const text = manifoldsToObj(list.map((o) => ({ name: o.name, manifold: worldManifold(o), ...(o.uv ? { uv: o.uv } : {}) })));
          const saved = await window.api.saveBinary(exportName(chosen, 'obj'), text, 'obj');
          return saved ? `Saved ${saved}` : null;
        },
        'OBJ export failed.',
      ),

    exportModel3mf: () =>
      runExport(
        false,
        async (list, chosen, st) => {
          const objects = list.map((o) => ({
            name: o.name,
            stl: manifoldsToBinarySTL([worldManifold(o)]),
            settings: o.settings,
            color: o.color,
            paint: worldPaint(o),
            supportPaint: worldSupportPaint(o),
          }));
          const saved = await window.api.save3mf(exportName(chosen, '3mf'), { objects, settings: st.settings });
          return saved ? `Saved ${saved}` : null;
        },
        '3MF export failed.',
      ),

    exportSelectedFiles: () =>
      runExport(
        true,
        async (_list, chosen) => {
          const files = chosen.map((o) => ({
            name: `${safeExportBaseName(o.name)}.stl`,
            data: manifoldsToBinarySTL([worldManifold(o)]),
          }));
          const res = await window.api.saveFiles('models', files);
          return res ? `Saved ${res.count} file${res.count === 1 ? '' : 's'} to ${res.folder}` : null;
        },
        'Export failed.',
      ),

    exportModelStl: () =>
      runExport(
        false,
        async (list, chosen) => {
          const stl = manifoldsToBinarySTL(list.map(worldManifold));
          const saved = await window.api.saveBinary(exportName(chosen, 'stl'), stl, 'stl');
          return saved ? `Saved ${saved}` : null;
        },
        'Export failed.',
      ),

    exportGcode: async () => {
      const st = get();
      if (!st.gcode) {
        await get().sliceNow();
      }
      const gcode = get().gcode;
      if (!gcode) return;
      const saved = await window.api.saveGcode('model.gcode', gcode);
      if (saved) set({ notice: { kind: 'info', text: `Saved ${saved}` } });
    },

    exportAllPlates: async () => {
      if (!(await get().sliceAllPlates())) return;
      const st = get();
      const used = new Set<string>();
      const files = allPlates(st).flatMap((p) => {
        const s = plateSliceOf(st.plateSlices, p);
        if (!s) return [];
        const ext = s.resinJob ? 'zip' : 'gcode';
        const stem = safeExportBaseName(`${st.projectName || 'project'}-${p.name.trim() || 'Plate'}`);
        // Two plates can have the same name.
        let name = stem;
        for (let n = 2; used.has(name.toLowerCase()); n++) name = `${stem}-${n}`;
        used.add(name.toLowerCase());
        return [{ name: `${name}.${ext}`, data: s.resinJob?.zip ?? new TextEncoder().encode(s.gcode ?? '') }];
      });
      try {
        const res = await window.api.saveFiles('plates', files);
        if (res) set({ notice: { kind: 'info', text: `Saved ${res.count} plate${res.count === 1 ? '' : 's'} to ${res.folder}` } });
      } catch (err) {
        set({ notice: { kind: 'error', text: ipcMessage(err) || 'Export failed.' } });
      }
    },

    exportResinJob: async () => {
      const job = get().resinJob;
      if (!job) {
        set({ notice: { kind: 'error', text: 'Slice a resin job first (Resin panel or Slice).' } });
        return;
      }
      try {
        const saved = await window.api.saveBinary(job.fileName, job.zip, 'zip');
        if (saved) set({ notice: { kind: 'info', text: `Saved resin job to ${saved}` } });
      } catch (err) {
        set({ notice: { kind: 'error', text: ipcMessage(err) || 'Could not save the resin job.' } });
      }
    },

    exportSettingsProfile: async () => {
      try {
        const st = get();
        const name = `${st.projectName || 'meshslice'}-settings`;
        const saved = await window.api.exportSettings(name, exportSettingsText(st.settings));
        if (saved) set({ notice: { kind: 'info', text: `Saved settings to ${saved}` } });
      } catch (err) {
        set({ notice: { kind: 'error', text: ipcMessage(err) } });
      }
    },
  };
}
