// Store actions for OpenSCAD, updates, slicer downloads and profile import.
import { ask } from './ask';
import { FLAVOR_END_GCODE, FLAVOR_START_GCODE, type PrintSettings } from '../core/types';
import type { ExternalSlicer } from '../shared/api';
import { SLICER_NAMES } from '../shared/slicer';
import { parseProfileFile } from '../core/profile';
import { isStockEndGcode, isStockStartGcode } from '../core/presets';
import { sendingText } from './print-status';
import type { AppState } from './store-types';
import { staleSlice } from './store-helpers';
import type { StoreApi } from './store-core';

export function createAppActions(
  c: StoreApi,
): Pick<
  AppState,
  | 'setOpenScadPath'
  | 'setOpenScadParams'
  | 'detectOpenScad'
  | 'findOpenScad'
  | 'setUpdateFeedUrl'
  | 'setUpdateAutoCheck'
  | 'checkForUpdate'
  | 'downloadUpdate'
  | 'installDownloadedUpdate'
  | 'dismissUpdatePrompt'
  | 'detectSlicers'
  | 'loadSlicerDownloads'
  | 'downloadSlicer'
  | 'importSettingsProfile'
> {
  const { set, get, hist } = c;
  return {
    setOpenScadPath: (openScadPath) => set({ openScadPath, openScadVersion: '', openScadChecked: false }),
    setOpenScadParams: (openScadParams) => set({ openScadParams }),

    detectOpenScad: async () => {
      try {
        const res = await window.api.detectOpenScad(get().openScadPath);
        if (res.found) set({ openScadPath: res.path, openScadVersion: res.version, openScadChecked: true });
        else set({ openScadVersion: '', openScadChecked: true });
      } catch {
        set({ openScadVersion: '', openScadChecked: true });
      }
    },

    findOpenScad: async () => {
      await get().detectOpenScad();
      const cur = get();
      const ready = cur.openScadVersion
        ? cur.openScadVersion === 'of an unknown version'
          ? 'OpenSCAD is ready.'
          : `OpenSCAD ${cur.openScadVersion} is ready.`
        : '';
      set({
        notice: ready
          ? { kind: 'info', text: ready }
          : { kind: 'error', text: 'OpenSCAD was not found. Install it from openscad.org, or type the program path.' },
      });
    },

    setUpdateFeedUrl: (updateFeedUrl) =>
      set({ updateFeedUrl, updateInfo: null, updateProgress: null, downloadedUpdate: null, updateInstallMessage: '', updatePrompt: null }),
    setUpdateAutoCheck: (updateAutoCheck) => set({ updateAutoCheck }),

    checkForUpdate: async (silent = false) => {
      const st = get();
      if (st.updateChecking || st.updateDownloading) return;
      const url = st.updateFeedUrl.trim();
      if (!url) {
        if (!silent) set({ notice: { kind: 'error', text: 'Set the update feed address first.' } });
        return;
      }
      set({ updateChecking: true, updateInstallMessage: '', downloadedUpdate: null, updateProgress: null, updatePrompt: null });
      try {
        let savedUrl = url;
        if (!silent) {
          // The main process saves a new feed address only after the user confirms it.
          const approved = await window.api.updateFeedSet(url);
          if (!approved.ok) {
            set({ notice: { kind: 'error', text: approved.error ?? 'The update feed address was not changed.' } });
            return;
          }
          if (get().updateFeedUrl.trim() !== url) return;
          if (approved.url && approved.url !== url) {
            savedUrl = approved.url;
            set({ updateFeedUrl: approved.url });
          }
        }
        const res = await window.api.updateCheck();
        // The address may have changed while the request was running.
        if (get().updateFeedUrl.trim() !== savedUrl) return;
        set({ updateInfo: res });
        if (res.ok && res.updateAvailable) {
          if (silent && res.latestVersion) {
            // At start: ask in a prompt if the user wants to install the new version.
            set({
              updatePrompt: { version: res.latestVersion, currentVersion: res.currentVersion },
              notice: null,
            });
          } else {
            set({
              notice: {
                kind: 'info',
                text: `MeshSlice Studio ${res.latestVersion} is available. Use Help › Check for Updates… to download it.`,
              },
            });
          }
        } else if (!res.ok && !silent) {
          set({ notice: { kind: 'error', text: res.error ?? 'The update check failed.' } });
        } else if (res.ok && !silent) {
          set({ notice: { kind: 'info', text: `MeshSlice Studio ${res.currentVersion} is up to date.` } });
        }
      } catch (err) {
        if (!silent) set({ notice: { kind: 'error', text: err instanceof Error ? err.message : String(err) } });
      } finally {
        set({ updateChecking: false });
      }
    },

    dismissUpdatePrompt: () => set({ updatePrompt: null }),

    downloadUpdate: async () => {
      const st = get();
      const info = st.updateInfo;
      const asset = info?.asset;
      const version = info?.latestVersion;
      if (st.updateDownloading || !info || !info.ok || !asset || !version) return;
      set({ updateDownloading: true, updateProgress: null, updateInstallMessage: '' });
      try {
        const res = await window.api.updateDownload();
        if (!res.ok || !res.filePath) {
          set({ notice: { kind: 'error', text: res.error ?? 'The update download failed.' } });
          return;
        }
        set({
          downloadedUpdate: { filePath: res.filePath, version },
          notice: {
            kind: 'info',
            text: `MeshSlice Studio ${version} is downloaded. Open Help › Check for Updates… and click Install update.`,
          },
        });
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : String(err) } });
      } finally {
        set({ updateDownloading: false });
      }
    },

    installDownloadedUpdate: async () => {
      const d = get().downloadedUpdate;
      if (!d) return;
      try {
        // Installing closes MeshSlice Studio: ask first when a file is on its way or the plate has unsaved changes.
        const sending = sendingText(get());
        if (sending) {
          const ok = await ask({
            title: 'Stop sending?',
            text: `${sending} is not finished. MeshSlice Studio closes to install the update, and that cuts the file off.`,
            action: 'Install anyway',
            danger: true,
          });
          if (!ok) return;
        }
        if (get().dirty) {
          const ok = await ask({
            title: 'Lose the unsaved changes?',
            text: 'MeshSlice Studio closes to install the update. The changes since the last save cannot be restored.',
            action: 'Install without saving',
            danger: true,
          });
          if (!ok) return;
        }
        const res = await window.api.updateInstall();
        if (!res.ok) {
          if (res.canceled) {
            set({ updateInstallMessage: '', notice: null });
            return;
          }
          const text = res.error ?? 'The update could not be installed.';
          set({ updateInstallMessage: text, notice: { kind: 'error', text } });
          return;
        }
        set({
          updateInstallMessage: '',
          notice: { kind: 'info', text: `Installing MeshSlice Studio ${d.version}. MeshSlice Studio will close.` },
        });
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : String(err) } });
      }
    },

    detectSlicers: async () => {
      try {
        const list = await window.api.detectSlicers();
        set({ detectedSlicers: list });
        const st = get();
        if (list.length && !st.settings.externalPath) {
          const match = list.find((l) => l.engine === st.settings.engine) ?? list[0];
          set({ ...staleSlice(st), settings: { ...st.settings, externalPath: match.path } });
        }
        if (!list.length) {
          set({
            notice: {
              kind: 'info',
              text: 'No OrcaSlicer or PrusaSlicer found. Download one in Slicer settings, or set the program path by hand.',
            },
          });
        }
      } catch (err) {
        set({ notice: { kind: 'error', text: String(err) } });
      }
    },

    loadSlicerDownloads: async () => {
      try {
        set({ slicerDownloads: await window.api.slicerDownloads() });
      } catch {
        // Without the list the panel hides the download button.
      }
      try {
        // Show downloaded and installed slicers as chips without a button click.
        const detectedSlicers = await window.api.detectSlicers();
        set((st) => {
          const wantPath = st.settings.engine !== 'builtin' && !st.settings.externalPath;
          const match = wantPath ? detectedSlicers.find((d) => d.engine === st.settings.engine) : undefined;
          return match ? { detectedSlicers, settings: { ...st.settings, externalPath: match.path } } : { detectedSlicers };
        });
      } catch {
        // Detection is optional here; "Find installed app" still works.
      }
    },

    downloadSlicer: async (engine) => {
      const st = get();
      if (st.busy) return;
      const label = SLICER_NAMES[engine];
      set({
        busy: true,
        busyText: `Downloading ${label}\u2026`,
        notice: null,
        slicerProgress: { engine, phase: 'download', received: 0, total: 0 },
      });
      try {
        const res = await window.api.downloadSlicer(engine);
        if (!res.ok || !res.slicer) throw new Error(res.error ?? `The ${label} download failed.`);
        const slicer = res.slicer;
        // Refresh the full list so both downloaded programs show as chips.
        let detected: ExternalSlicer[];
        try {
          detected = await window.api.detectSlicers();
        } catch {
          detected = get().detectedSlicers;
        }
        if (!detected.some((d) => d.path === slicer.path)) detected = [...detected, slicer];
        const cur = get();
        set({
          ...staleSlice(cur),
          detectedSlicers: detected,
          settings: { ...cur.settings, engine: slicer.engine, externalPath: slicer.path },
          busy: false,
          busyText: '',
          slicerProgress: null,
          notice: { kind: 'info', text: `${label} is ready. MeshSlice Studio will use it for slicing.` },
        });
        void get().loadSlicerDownloads();
      } catch (err) {
        set({
          busy: false,
          busyText: '',
          slicerProgress: null,
          notice: { kind: 'error', text: err instanceof Error ? err.message : String(err) },
        });
      }
    },

    importSettingsProfile: async () => {
      try {
        const file = await window.api.importSettings();
        if (!file) return;
        const imported = parseProfileFile(file.content, file.name);
        const st = get();
        const patch: Partial<PrintSettings> = { ...imported.patch };
        // Stock G-code templates follow a new flavor, the same as setFlavor.
        if (patch.flavor) {
          if (isStockStartGcode(st.settings.startGcode)) {
            patch.startGcode = FLAVOR_START_GCODE[patch.flavor];
          }
          if (isStockEndGcode(st.settings.endGcode)) {
            patch.endGcode = FLAVOR_END_GCODE[patch.flavor];
          }
        }
        set((cur) => ({
          // A profile import is always its own undo step, even right after another settings edit.
          ...hist(cur),
          ...staleSlice(cur),
          settings: { ...cur.settings, ...patch },
          notice: {
            kind: 'info',
            text: `Imported ${imported.count} setting${imported.count === 1 ? '' : 's'} from ${imported.source} (${file.name}).`,
          },
        }));
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : String(err) } });
      }
    },
  };
}
