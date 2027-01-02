import { ask, choose } from './ask';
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
import { PreferencesDialog } from './components/PreferencesDialog';
import { ReviewPanel, type ReviewTab } from './components/ReviewPanel';
import { ShortcutsDialog } from './components/ShortcutsDialog';
import { useMenuActions, useShortcuts, type WindowActions } from './shortcuts';
import { warnIfStorageIsLost } from './storage-check';
import { applyTheme } from './theme';
import { getViewport } from './viewport/instance';

const IS_MAC = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);
/** Below this width the Model panel, the preview panel and the settings leave too little room for the view. */
const NARROW = 1400;
/** At this width and below, only one side panel is open at a time. */
const ONE_PANEL = 1200;

export default function App() {
  const objects = useStore((s) => s.objects);
  const mode = useStore((s) => s.mode);
  const activeTool = useStore((s) => s.tool);
  const busyText = useStore((s) => s.busyText);
  const busy = useStore((s) => s.busy);
  const canCancel = useStore((s) => s.canCancelSlice);
  const cancelSlice = useStore((s) => s.cancelSlice);
  const sliceProgress = useStore((s) => s.sliceProgress);
  const slicePct = sliceProgress && sliceProgress.fraction !== null ? Math.round(sliceProgress.fraction * 100) : null;
  const notice = useStore((s) => s.notice);
  const setNotice = useStore((s) => s.setNotice);
  const [menuOpen, setMenuOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(true);
  const [printOpen, setPrintOpen] = useState(false);
  const [farmOpen, setFarmOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [updatesOpen, setUpdatesOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewTab, setReviewTab] = useState<ReviewTab>('checks');
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const theme = useStore((s) => s.theme);
  const checkRecovery = useStore((s) => s.checkRecovery);
  const sketching = useStore((s) => !!s.cadDraft);

  useEffect(() => {
    void checkRecovery();
  }, [checkRecovery]);

  useEffect(() => {
    if (typeof window.api.afterCrash !== 'function') return;
    void window.api.afterCrash().then((crashed) => {
      const text = 'The window stopped working and was loaded again. Models that were not saved in a project may be missing.';
      if (crashed) setNotice({ kind: 'error', text });
    });
  }, [setNotice]);

  useEffect(() => {
    if (typeof window.api.onAskClose !== 'function') return;
    return window.api.onAskClose(async (kind, id) => {
      window.api.answerClose('asking', id);
      if (kind !== 'dirty') {
        const st = useStore.getState();
        const dirty = kind === 'dirty-window';
        const watching = st.printWatching && !!st.printers.find((p) => p.id === st.activePrinterId);
        const where = IS_MAC ? 'menu bar' : 'taskbar';
        const keep = IS_MAC ? 'Keep in menu bar' : 'Send to taskbar';
        let text: string;
        if (dirty) {
          text = watching
            ? `You have unsaved changes. Send MeshSlice Studio to the ${where} to keep them and keep watching the printer, or close without saving.`
            : `You have unsaved changes. Send MeshSlice Studio to the ${where} to keep them, or close without saving.`;
        } else {
          text = watching
            ? `MeshSlice Studio keeps watching the printer while it stays in the ${where}. Close it to stop watching.`
            : `Send MeshSlice Studio to the ${where} to leave it open in the background, or close it. Click its icon there, or open the app again, to bring it back.`;
        }
        const answer = await choose({
          title: 'Close MeshSlice Studio?',
          text,
          action: keep,
          other: { label: dirty ? 'Close without saving' : 'Close', danger: dirty },
          cancel: 'Cancel',
        });
        window.api.answerClose(answer === true ? 'taskbar' : answer === 'other' ? 'close' : 'stay', id);
        return;
      }
      const close = await ask({
        title: 'Close without saving?',
        text: 'The changes since the last save cannot be restored.',
        action: 'Close without saving',
        danger: true,
      });
      window.api.answerClose(close ? 'close' : 'stay', id);
    });
  }, []);

  // Opened a second time: warn that the app is already open and ask whether to replace the window.
  useEffect(() => {
    if (typeof window.api.onSecondInstance !== 'function') return;
    return window.api.onSecondInstance(async () => {
      const open = await ask({
        title: 'MeshSlice Studio is already open',
        text: 'Do you want to close the previous window and open a new one?',
        action: 'Close it and open a new one',
        cancel: 'Keep the open window',
      });
      window.api.answerSecondInstance(open);
    });
  }, []);

  // Offer the slicer setup once. Someone who already picked PrusaSlicer keeps it without a question.
  useEffect(() => {
    const st = useStore.getState();
    if (!st.setupSeen && st.settings.engine !== 'prusaslicer') st.openSetup();
  }, []);

  useEffect(() => void warnIfStorageIsLost(), []);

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
    // Errors and warnings stay until the user closes them or the problem is fixed.
    if (notice?.kind !== 'info') return;
    const t = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(t);
  }, [notice, setNotice]);

  useEffect(() => applyTheme(theme, (colors) => getViewport()?.setTheme(colors)), [theme]);

  // A narrow window has no room for every panel: the Model panel makes way for a panel beside the view and
  // comes back after it, and at the smallest sizes the settings close too.
  const beside = mode === 'preview' || reviewOpen;
  const closedForRoom = useRef(false);
  useEffect(() => {
    const fit = () => {
      if (beside && window.innerWidth < NARROW) {
        setMenuOpen((open) => {
          closedForRoom.current = open || closedForRoom.current;
          return false;
        });
      } else if (closedForRoom.current) {
        closedForRoom.current = false;
        setMenuOpen(true);
      }
    };
    fit();
    const narrow = window.matchMedia(`(max-width: ${NARROW - 1}px)`);
    narrow.addEventListener('change', fit);
    return () => narrow.removeEventListener('change', fit);
  }, [beside]);
  useEffect(() => {
    const small = window.matchMedia(`(max-width: ${ONE_PANEL}px)`);
    const fit = () => setSettingsOpen(!small.matches);
    if (small.matches) fit();
    small.addEventListener('change', fit);
    return () => small.removeEventListener('change', fit);
  }, []);
  const toggleMenu = () => {
    if (!menuOpen && window.innerWidth <= ONE_PANEL) setSettingsOpen(false);
    setMenuOpen(!menuOpen);
  };
  const toggleSettings = () => {
    if (!settingsOpen && window.innerWidth <= ONE_PANEL) setMenuOpen(false);
    setSettingsOpen(!settingsOpen);
  };

  const actions: WindowActions = {
    about: () => setAboutOpen(true),
    updates: () => setUpdatesOpen(true),
    shortcuts: () => setKeysOpen(true),
    preferences: () => setPrefsOpen(true),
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
      <h1 className="sr-only">MeshSlice Studio</h1>
      <TopBar setPrintOpen={setPrintOpen} setFarmOpen={setFarmOpen} reviewing={reviewOpen} onReview={() => setReviewOpen((v) => !v)} />

      <div className="body">
        <ErrorBoundary name="The Model panel">
          <LeftPanel collapsed={!menuOpen} onToggle={toggleMenu} />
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
                <div className="busy-card" role="status" aria-live="polite" aria-atomic="true">
                  <div className="busy-row">
                    <span className="spinner big" />
                    <div aria-hidden="true">
                      <div className="busy-title">{busyText || 'Slicing the plate…'}</div>
                      {!busyText && !sliceProgress && <div className="muted small">Building layers, walls, infill and G-code.</div>}
                    </div>
                    {canCancel && (
                      <button className="btn" onClick={cancelSlice} title="Stop slicing (Esc)">
                        Cancel
                      </button>
                    )}
                  </div>
                  {sliceProgress && (
                    <div className="busy-progress">
                      <div
                        className={`busy-bar ${sliceProgress.fraction === null ? 'indeterminate' : ''}`}
                        role="progressbar"
                        aria-label="Slice progress"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={slicePct ?? undefined}
                      >
                        <div className="busy-bar-fill" style={slicePct === null ? undefined : { width: `${Math.max(2, slicePct)}%` }} />
                      </div>
                      <div className="busy-progress-text muted small">
                        <span>{sliceProgress.label}</span>
                        {slicePct !== null && <span>{slicePct}%</span>}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </main>
          {reviewOpen && (
            <ErrorBoundary name="The checks panel" resetKey={reviewTab}>
              <ReviewPanel tab={reviewTab} setTab={setReviewTab} onClose={() => setReviewOpen(false)} />
            </ErrorBoundary>
          )}
          {mode === 'preview' && !reviewOpen && (
            <ErrorBoundary name="The preview panel">
              <PreviewPanel />
            </ErrorBoundary>
          )}
        </div>
        <ErrorBoundary name="The slicer settings">
          <RightPanel collapsed={!settingsOpen} onToggle={toggleSettings} />
        </ErrorBoundary>
        {sketching && (
          <ErrorBoundary name="The sketch editor">
            <SketchEditor />
          </ErrorBoundary>
        )}
      </div>

      {printOpen && (
        <ErrorBoundary name="The Print window">
          <PrintDialog
            onClose={() => setPrintOpen(false)}
            onFarm={() => {
              setPrintOpen(false);
              setFarmOpen(true);
            }}
          />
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

      {prefsOpen && <PreferencesDialog onClose={() => setPrefsOpen(false)} />}
      {keysOpen && <ShortcutsDialog onClose={() => setKeysOpen(false)} />}

      <QuestionDialog />
      <StatusBar onShortcuts={() => setKeysOpen(true)} onPreferences={() => setPrefsOpen(true)} />
      <DropFiles />
    </div>
  );
}
