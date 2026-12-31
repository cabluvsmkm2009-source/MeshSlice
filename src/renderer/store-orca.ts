// Store actions for OrcaSlicer's own printer, filament and process profiles and the setup window.
import { bedOrigin, readOrcaBase, type OrcaProfileSet } from '../core/orcaCatalog';
import { settingsFromOrca } from '../core/profile';
import { isStockEndGcode, isStockStartGcode } from '../core/presets';
import { FLAVOR_END_GCODE, FLAVOR_START_GCODE, type PrintSettings } from '../core/types';
import type { OrcaReply } from '../shared/api';
import { ipcMessage, staleSlice, withLayerClamp } from './store-helpers';
import type { AppState } from './store-types';
import type { StoreApi } from './store-core';

export const NO_ORCA_PROFILE = { orcaVendor: '', orcaMachine: '', orcaProcess: '', orcaFilament: '', orcaBase: '', orcaExtra: {} };

type Part = 'all' | 'process' | 'filament';

/** Keep the changed flag as it is during the first setup: its choices belong to no project yet. */
const keepDirty = (st: Pick<AppState, 'setupOpen' | 'setupSeen' | 'dirty'>): Partial<AppState> =>
  st.setupOpen && !st.setupSeen ? { dirty: st.dirty } : {};

export function createOrcaActions(
  c: StoreApi,
): Pick<
  AppState,
  | 'openSetup'
  | 'finishSetup'
  | 'loadOrcaPrinters'
  | 'loadOrcaOptions'
  | 'pickOrcaPrinter'
  | 'pickOrcaProcess'
  | 'pickOrcaFilament'
  | 'clearOrcaProfile'
  | 'setOrcaExtra'
  | 'setShowAllSettings'
  | 'loadOrcaSettings'
> {
  const { set, get, hist } = c;

  /** Only the newest request may change the state: a slow answer must not undo a later pick. */
  let ticket = 0;
  const run = async (job: (fresh: () => boolean) => Promise<void>): Promise<void> => {
    const mine = ++ticket;
    set({ orcaBusy: true, orcaError: '' });
    try {
      await job(() => mine === ticket);
    } catch (err) {
      if (mine === ticket) set({ orcaError: ipcMessage(err) });
    } finally {
      if (mine === ticket) set({ orcaBusy: false });
    }
  };
  const need = <T>(r: OrcaReply<T>): T => {
    if (!r.ok || r.data === undefined) throw new Error(r.error || 'The OrcaSlicer profiles could not be read.');
    return r.data;
  };

  /** Fill the settings from the profiles. Picking only a process or a filament keeps the other settings. */
  const apply = (set3: OrcaProfileSet, vendor: string, names: { machine: string; process: string; filament: string }, part: Part) => {
    const machine = settingsFromOrca(set3.machine);
    if (machine.retractLength !== undefined) machine.retract = machine.retractLength > 0;
    const patches = { process: settingsFromOrca(set3.process), filament: settingsFromOrca(set3.filament) };
    const all: Partial<PrintSettings> = { ...machine, ...patches.process, ...patches.filament };
    const st = get();
    const cur = st.settings;
    if (part === 'all') {
      Object.assign(all, { extruderTemps: [], extruderFlows: [], extruderRetractions: [] });
      if (all.flavor && isStockStartGcode(cur.startGcode)) all.startGcode = FLAVOR_START_GCODE[all.flavor];
      if (all.flavor && isStockEndGcode(cur.endGcode)) all.endGcode = FLAVOR_END_GCODE[all.flavor];
    }
    const next = withLayerClamp({ ...cur, ...(part === 'all' ? all : patches[part]) });
    const before = part === 'all' ? next : { ...cur, ...readOrcaBase(cur.orcaBase)?.settings, ...patches[part] };
    // Keep only print settings: the program, its path and the profile names are not part of the comparison.
    const base: Record<string, unknown> = { ...before };
    for (const k of ['engine', 'externalPath', ...Object.keys(NO_ORCA_PROFILE)]) delete base[k];
    set({
      ...hist(st),
      ...staleSlice(st),
      ...keepDirty(st),
      printerPreset: part === 'all' ? '' : st.printerPreset,
      materialPreset: part === 'process' ? st.materialPreset : '',
      settings: {
        ...next,
        orcaVendor: vendor,
        orcaMachine: names.machine,
        orcaProcess: names.process,
        orcaFilament: names.filament,
        orcaBase: JSON.stringify({ settings: base, origin: bedOrigin(set3.machine) }),
        orcaExtra: part === 'all' ? {} : cur.orcaExtra,
      },
    });
  };

  const repick = (part: 'process' | 'filament', name: string) =>
    run(async (fresh) => {
      const s = get().settings;
      if (!s.orcaMachine) return;
      const names = { machine: s.orcaMachine, process: s.orcaProcess, filament: s.orcaFilament, [part]: name };
      const data = need(await window.api.orcaProfileSet(s.orcaVendor, names.machine, names.process, names.filament));
      if (fresh()) apply(data, s.orcaVendor, names, part);
    });

  let asked = '';

  return {
    setOrcaExtra: (key, value) => {
      const { [key]: _old, ...rest } = get().settings.orcaExtra;
      get().setSettings({ orcaExtra: value === null ? rest : { ...rest, [key]: value } });
    },
    setShowAllSettings: (on) => set({ showAllSettings: on }),

    loadOrcaSettings: async () => {
      const s = get().settings;
      if (s.engine !== 'orca' || s.printerType === 'resin' || typeof window.api?.orcaSettings !== 'function') return;
      if (!s.externalPath) {
        set({ orcaSettingsError: 'OrcaSlicer is not set up yet. Open Printer and engine to download it or find it.' });
        return;
      }
      const settings = { ...s, orcaExtra: {} };
      const key = JSON.stringify(settings);
      if (key === asked) return;
      asked = key;
      try {
        const data = need(await window.api.orcaSettings(settings));
        if (asked === key) set({ orcaSettings: data, orcaSettingsError: '' });
      } catch (err) {
        if (asked !== key) return;
        asked = '';
        set({ orcaSettingsError: ipcMessage(err) });
      }
    },

    openSetup: () => set({ setupOpen: true }),
    finishSetup: (engine) => {
      const firstRun = !get().setupSeen;
      const wasDirty = get().dirty;
      if (engine) get().selectEngine(engine);
      set({ setupOpen: false, setupSeen: true, ...(firstRun ? { dirty: wasDirty } : {}) });
    },

    loadOrcaPrinters: async () => {
      if (get().orcaPrinters) return;
      await run(async () => set({ orcaPrinters: need(await window.api.orcaPrinters()) }));
    },

    loadOrcaOptions: async () => {
      const { orcaVendor, orcaMachine } = get().settings;
      if (!orcaMachine || get().orcaOptions) return;
      await run(async (fresh) => {
        const data = need(await window.api.orcaOptions(orcaVendor, orcaMachine));
        if (fresh()) set({ orcaOptions: data });
      });
    },

    pickOrcaPrinter: ({ vendor, name }) =>
      run(async (fresh) => {
        const options = need(await window.api.orcaOptions(vendor, name));
        const names = { machine: name, process: options.defaultProcess, filament: options.defaultFilament };
        const data = need(await window.api.orcaProfileSet(vendor, name, names.process, names.filament));
        if (!fresh()) return;
        set({ orcaOptions: options });
        apply(data, vendor, names, 'all');
      }),

    pickOrcaProcess: (name) => repick('process', name),
    pickOrcaFilament: (name) => repick('filament', name),

    clearOrcaProfile: () =>
      set((st) => ({
        ...hist(st),
        ...staleSlice(st),
        ...keepDirty(st),
        orcaOptions: null,
        settings: { ...st.settings, ...NO_ORCA_PROFILE },
      })),
  };
}
