// Keys and title bar menus of the main window.
import { useEffect } from 'react';
import { pickAndImportModels } from './actions';
import { useStore } from './store';
import { getViewport } from './viewport/instance';

/** Title bar menus: File runs import and export; Help opens the About or Updates window. */
export function useMenuActions(setAboutOpen: (open: boolean) => void, setUpdatesOpen: (open: boolean) => void): void {
  useEffect(() => {
    if (typeof window.api.onMenuAction !== 'function') return;
    return window.api.onMenuAction((action) => {
      const st = useStore.getState();
      if (action === 'about') {
        setAboutOpen(true);
      } else if (action === 'check-updates') {
        setUpdatesOpen(true);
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
      } else if (action === 'export-gcode') {
        void st.exportGcode();
      }
    });
  }, [setAboutOpen, setUpdatesOpen]);
}

/** Keys of the main window. */
export function useShortcuts(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) return;
      const st = useStore.getState();
      // The sketch editor has its own keys and its own undo.
      if (st.cadDraft) return;
      const mod = e.metaKey || e.ctrlKey;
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
