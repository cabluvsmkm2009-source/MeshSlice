// Store actions for saving, opening and recovery.
import { ask } from './ask';
import type { OpenedProject } from '../shared/api';
import { parseRecoveryText, recoveryTimeText } from '../shared/recovery';
import { addRecent } from './persist';
import type { AppState } from './store-types';
import { readProject } from './mesh-client';
import { clearRecoveryCopy, currentProjectBytes, projectChanged } from './recovery';
import type { StoreApi } from './store-core';
import { ipcMessage } from './store-helpers';

export function createProjectActions(
  c: StoreApi,
): Pick<AppState, 'saveProject' | 'openProject' | 'openProjectPath' | 'checkRecovery' | 'recoverUnsaved' | 'discardRecovery'> {
  const { set, get, applyLoaded } = c;
  /** Open project text as the current project and drop the old recovery copy. */
  const loadProject = async (res: OpenedProject): Promise<void> => {
    const loaded = await readProject(res.content);
    applyLoaded(loaded, {
      projectName: res.name.replace(/\.(meshslice|json)$/i, ''),
      dirty: false,
      recentPath: res.path,
      notice: `Opened project: ${res.name} (${loaded.objects.length} object${loaded.objects.length === 1 ? '' : 's'})`,
    });
    // The old unsaved work is gone (the user confirmed), so the recovery copy goes too.
    clearRecoveryCopy();
  };
  /** Move a recovery copy that cannot be opened out of the way of the next one, and say where it is. */
  const keepFailedCopy = async (reason: string, path = ''): Promise<void> => {
    const kept = await window.api.recoveryKeepFailed().catch(() => path);
    const where = kept ? ` The copy is kept at ${kept}.` : '';
    set({ notice: { kind: 'error', text: `Could not recover the unsaved work: ${reason}${where}` } });
  };
  return {
    saveProject: async () => {
      const st = get();
      try {
        const text = await currentProjectBytes(st);
        const saved = await window.api.saveProject(st.projectName, text);
        if (!saved) return;
        const base = saved.replace(/^.*[\\/]/, '').replace(/\.(meshslice|json)$/i, '');
        // The file holds the project as it was when the save began. An edit since then is still unsaved work.
        const cur = get();
        const edited = projectChanged(cur, st);
        set({
          projectName: cur.projectName === st.projectName ? base : cur.projectName,
          dirty: edited && cur.dirty,
          recentProjects: addRecent(cur.recentProjects, saved),
          notice: {
            kind: 'info',
            text: `Saved project: ${saved}${edited && cur.dirty ? '. What you changed during the save is not in the file. Save again to keep it.' : ''}`,
          },
        });
        if (!edited) clearRecoveryCopy();
      } catch (err) {
        set({ notice: { kind: 'error', text: `The project was not saved. ${ipcMessage(err)}` } });
      }
    },

    openProject: async () => {
      try {
        const st = get();
        if (
          st.dirty &&
          !(await ask({
            title: 'Lose the unsaved changes?',
            text: 'Another project takes the place of this one. The changes since the last save cannot be restored.',
            action: 'Open without saving',
            danger: true,
          }))
        )
          return;
        const res = await window.api.openProject();
        if (!res) return;
        await loadProject(res);
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : String(err) } });
      }
    },

    openProjectPath: async (filePath) => {
      try {
        const st = get();
        if (
          st.dirty &&
          !(await ask({
            title: 'Lose the unsaved changes?',
            text: 'Another project takes the place of this one. The changes since the last save cannot be restored.',
            action: 'Open without saving',
            danger: true,
          }))
        )
          return;
        const res = await window.api.openProjectPath(filePath);
        await loadProject(res);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set({
          notice: { kind: 'error', text: `Could not open ${filePath}: ${msg}` },
          recentProjects: get().recentProjects.filter((p) => p !== filePath),
        });
      }
    },

    checkRecovery: async () => {
      try {
        if (typeof window === 'undefined' || !window.api || typeof window.api.recoveryPeek !== 'function') return;
        const res = await window.api.recoveryPeek();
        if (!res) return;
        const info = parseRecoveryText(res.content);
        if (!info) {
          await keepFailedCopy('it is damaged or from another version.', res.path);
          return;
        }
        if (get().dirty) return;
        set({ recovery: info });
      } catch {
        // Recovery is optional; a failed check must not stop the app.
      }
    },

    recoverUnsaved: async () => {
      const info = get().recovery;
      if (!info) return;
      try {
        const loaded = await readProject(info.content);
        const when = recoveryTimeText(info.savedAt);
        applyLoaded(loaded, {
          projectName: info.projectName,
          dirty: true,
          notice: when
            ? `Recovered unsaved work from ${when}. Save the project to keep it.`
            : 'Recovered unsaved work from an earlier session. Save the project to keep it.',
        });
      } catch (err) {
        set({ recovery: null });
        await keepFailedCopy(ipcMessage(err));
      }
    },

    discardRecovery: async () => {
      set({ recovery: null });
      clearRecoveryCopy();
    },
  };
}
