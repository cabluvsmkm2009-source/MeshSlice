import { TopBar } from './components/TopBar';
import { StatusBar } from './components/StatusBar';
import { useEffect, useRef, useState } from 'react';
import { useStore } from './store';
import { ErrorBoundary } from './components/ErrorBoundary';
import { SketchEditor } from './components/SketchEditor';
import { Viewport } from './components/Viewport';
import { LeftPanel } from './components/LeftPanel';
import { TransformOverlay } from './components/TransformOverlay';
import { RightPanel } from './components/RightPanel';
import { PreviewPanel } from './components/PreviewPanel';
import { PrintDialog } from './components/PrintDialog';
import { FarmDialog } from './components/FarmDialog';
import { RecoveryPrompt } from './components/RecoveryPrompt';
import { UpdatePrompt } from './components/UpdatePrompt';
import { SlicerSetup } from './components/SlicerSetup';
import { AboutDialog } from './components/AboutDialog';
import { UpdateDialog } from './components/UpdateDialog';
import { EmptyHint } from './components/EmptyHint';
import { ToolBar } from './components/ToolBar';
import { DropFiles } from './components/DropFiles';
import { QuestionDialog } from './components/QuestionDialog';
import { ShortcutsDialog } from './components/ShortcutsDialog';
import { useMenuActions, useShortcuts, type WindowActions } from './shortcuts';
import { applyTheme } from './theme';
import { getViewport } from './viewport/instance';

/** Below this width the menu, the preview panel and the settings leave too little room for the view. */
const NARROW = 1400;

export default function App() {
  const objects = useStore((s) => s.objects);
  const mode = useStore((s) => s.mode);
  const activeTool = useStore((s) => s.tool);
  const busyText = useStore((s) => s.busyText);
  const busy = useStore((s) => s.busy);
  const notice = useStore((s) => s.notice);
  const setNotice = useStore((s) => s.setNotice);
  const [menuOpen, setMenuOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(true);
  const [printOpen, setPrintOpen] = useState(false);
  const [farmOpen, setFarmOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [updatesOpen, setUpdatesOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const theme = useStore((s) => s.theme);
  const checkRecovery = useStore((s) => s.checkRecovery);
  const sketching = useStore((s) => !!s.cadDraft);

  useEffect(() => {
    void checkRecovery();
  }, [checkRecovery]);

  // Offer the slicer setup once. Someone who already picked PrusaSlicer keeps it without a question.
  useEffect(() => {
    const st = useStore.getState();
    if (!st.setupSeen && st.settings.engine !== 'prusaslicer') st.openSetup();
  }, []);

  // Check the update feed once at start when an address is set. The main process uses its own saved address.
  useEffect(() => {
    const t = setTimeout(() => {
      const st = useStore.getState();
      if (st.updateAutoCheck && st.updateFeedUrl.trim()) void st.checkForUpdate(true);
    }, 1500);
    return () => clearTimeout(t);
    // Only at start: typing a new address must not run a check on every key.
  }, []);

  useEffect(() => {
    // An error stays until the user closes it.
    if (!notice || notice.kind === 'error') return;
    const t = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(t);
  }, [notice, setNotice]);

  useEffect(() => applyTheme(theme, (colors) => getViewport()?.setTheme(colors)), [theme]);

  // In a narrow window the menu makes room for the preview, and comes back after it.
  const closedForPreview = useRef(false);
  useEffect(() => {
    if (mode === 'preview' && window.innerWidth < NARROW) {
      setMenuOpen((open) => {
        closedForPreview.current = open;
        return false;
      });
    } else if (mode === 'model' && closedForPreview.current) {
      closedForPreview.current = false;
      setMenuOpen(true);
    }
  }, [mode]);

  const actions: WindowActions = {
    about: () => setAboutOpen(true),
    updates: () => setUpdatesOpen(true),
    shortcuts: () => setKeysOpen(true),
    print: () => setPrintOpen(true),
    farm: () => setFarmOpen(true),
    findSetting: () => {
      setSettingsOpen(true);
      requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.settings-search')?.select());
    },
  };
  useMenuActions(actions);
  useShortcuts(actions);

  return (
    <div className="app">
      <TopBar setPrintOpen={setPrintOpen} setFarmOpen={setFarmOpen} />

      <div className="body">
        <ErrorBoundary name="The menu">
          <LeftPanel collapsed={!menuOpen} onToggle={() => setMenuOpen((v) => !v)} />
        </ErrorBoundary>
        <div className="stage-wrap">
          <main className="stage">
            <Viewport />
            {mode === 'model' && (
              <ErrorBoundary name="The Move, Rotate and Scale bar">
                <TransformOverlay />
              </ErrorBoundary>
            )}
            {mode === 'model' && objects.length === 0 && !activeTool && <EmptyHint />}
            {mode === 'model' && <ToolBar />}
            {busy && (
              <div className="busy-overlay">
                <div className="busy-card">
                  <span className="spinner big" />
                  <div>
                    <div className="busy-title">{busyText || 'Slicing the plate…'}</div>
                    {!busyText && <div className="muted small">Building layers, walls, infill and G-code.</div>}
                  </div>
                </div>
              </div>
            )}
          </main>
          {mode === 'preview' && (
            <ErrorBoundary name="The preview panel">
              <PreviewPanel />
            </ErrorBoundary>
          )}
        </div>
        <ErrorBoundary name="The slicer settings">
          <RightPanel collapsed={!settingsOpen} onToggle={() => setSettingsOpen((v) => !v)} />
        </ErrorBoundary>
        {sketching && (
          <ErrorBoundary name="The sketch editor">
            <SketchEditor />
          </ErrorBoundary>
        )}
      </div>

      {printOpen && (
        <ErrorBoundary name="The Print window">
          <PrintDialog onClose={() => setPrintOpen(false)} />
        </ErrorBoundary>
      )}
      {farmOpen && (
        <ErrorBoundary name="The Farm window">
          <FarmDialog onClose={() => setFarmOpen(false)} />
        </ErrorBoundary>
      )}
      <SlicerSetup />
      <RecoveryPrompt />
      <UpdatePrompt />
      {aboutOpen && <AboutDialog onClose={() => setAboutOpen(false)} />}
      {updatesOpen && <UpdateDialog onClose={() => setUpdatesOpen(false)} />}

      {keysOpen && <ShortcutsDialog onClose={() => setKeysOpen(false)} />}

      <QuestionDialog />
      <StatusBar onShortcuts={() => setKeysOpen(true)} />
      <DropFiles />
    </div>
  );
}
