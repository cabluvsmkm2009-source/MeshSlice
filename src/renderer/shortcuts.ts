// Keys and title bar menus of the main window.
import { useEffect, useRef } from 'react';
import { pickAndImportModels, pickGizmoMode } from './actions';
import { useStore } from './store';
import { getViewport } from './viewport/instance';

/** What the keys and menus open in the main window. */
export interface WindowActions {
  about: () => void;
  updates: () => void;
  shortcuts: () => void;
  preferences: () => void;
  print: () => void;
  farm: () => void;
  findSetting: () => void;
}

const windowOpen = () => document.querySelector('.modal-overlay') !== null;

/** Title bar menus: File runs import and export; Help opens the Shortcuts, About or Updates window. */
export function useMenuActions(open: WindowActions): void {
  const actions = useRef(open);
  actions.current = open;
  useEffect(() => {
    if (typeof window.api.onMenuAction !== 'function') return;
    return window.api.onMenuAction((action) => {
      const st = useStore.getState();
      if (action === 'about') {
        actions.current.about();
      } else if (action === 'shortcuts') {
        actions.current.shortcuts();
      } else if (action === 'preferences') {
        actions.current.preferences();
      } else if (action === 'check-updates') {
        actions.current.updates();
        // Keep a verified download, a running download or a running check when the window reopens.
        if (!st.downloadedUpdate && !st.updateDownloading && !st.updateChecking) void st.checkForUpdate(false);
      } else if (action === 'import') {
        void pickAndImportModels();
      } else if (action === 'open-gcode') {
        void st.openGcodeFile();
      } else if (action === 'open-project') {
        void st.openProject();
      } else if (action === 'save-project') {
        void st.saveProject();
      } else if (action === 'export-stl') {
        void st.exportModelStl();
      } else if (action === 'export-3mf') {
        void st.exportModel3mf();
      } else if (action === 'export-step') {
        void useStore.getState().exportModelStep();
      } else if (action === 'export-obj') {
        void st.exportModelObj();
      } else if (action === 'export-selected') {
        void st.exportSelectedFiles();
      } else if (action === 'export-all-plates') {
        void st.exportAllPlates();
      } else if (action === 'export-gcode') {
        void st.exportGcode();
      }
    });
  }, []);
}

/** Keys of the main window. */
export function useShortcuts(open: WindowActions): void {
  const actions = useRef(open);
  actions.current = open;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // An open window has its own keys.
      if (windowOpen()) return;
      if (e.key === 'Escape' && useStore.getState().canCancelSlice) {
        e.preventDefault();
        useStore.getState().cancelSlice();
        return;
      }
      const key = e.key.toLowerCase();
      const mod = e.metaKey || e.ctrlKey;
      // These two also work while the cursor is in a field.
      if (mod && !useStore.getState().cadDraft && (key === 'f' || key === 'enter')) {
        const st = useStore.getState();
        e.preventDefault();
        if (key === 'f') actions.current.findSetting();
        else if (!st.busy && st.objects.length > 0) void st.sliceNow();
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) return;
      const st = useStore.getState();
      // The sketch editor has its own keys and its own undo.
      if (st.cadDraft) return;
      if (mod && key === 'p') {
        e.preventDefault();
        if (e.shiftKey) actions.current.farm();
        else if (!st.busy) actions.current.print();
        return;
      }
      if (mod && key === 'a' && st.mode === 'model' && !st.tool) {
        e.preventDefault();
        st.selectMany(st.objects.map((o) => o.id));
        return;
      }
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) st.redo();
        else st.undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        st.redo();
        return;
      }
      // Ctrl/Cmd+D copies the selected models next to the original.
      if (mod && e.key.toLowerCase() === 'd' && st.selectedIds.length > 0 && st.mode === 'model' && !st.tool) {
        e.preventDefault();
        st.duplicateMany(st.selectedIds);
        return;
      }
      if (!mod && !e.altKey) {
        if (e.key === '?') {
          e.preventDefault();
          actions.current.shortcuts();
          return;
        }
        if (key === 'p' && (st.mode === 'preview' || st.preview)) {
          e.preventDefault();
          st.setMode(st.mode === 'preview' ? 'model' : 'preview');
          return;
        }
        if (e.key === 'Home') {
          e.preventDefault();
          getViewport()?.resetView();
          return;
        }
        const mode = key === 'm' ? 'translate' : key === 'r' ? 'rotate' : key === 's' ? 'scale' : null;
        if (mode && st.mode === 'model') {
          e.preventDefault();
          pickGizmoMode(mode);
          return;
        }
      }
      if (e.key === 'Escape' && st.tool) {
        e.preventDefault();
        st.cancelTool();
      }
      // Space plays and pauses the print simulation.
      if (e.key === ' ' && st.simulating && st.mode === 'preview' && !mod) {
        e.preventDefault();
        st.setSimPlaying(!st.simPlaying);
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && st.selectedIds.length > 0 && st.mode === 'model' && !st.tool) {
        st.removeMany(st.selectedIds);
      }
      // F puts the selected object in full view (the whole plate when nothing is selected).
      if ((e.key === 'f' || e.key === 'F') && !mod && !e.altKey && st.mode === 'model') {
        const vp = getViewport();
        if (vp) {
          e.preventDefault();
          vp.focusSelection();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
