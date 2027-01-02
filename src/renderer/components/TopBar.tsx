import { pickAndImportModels } from '../actions';
import { withMod } from '../shortcut-list';
import { useStore } from '../store';
import { EmergencyStop } from './EmergencyStop';
import { printStatusDetail, trayStatusOf } from '../print-status';

const IS_MAC = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);

/** Undo, projects, Model and Preview, printers and Slice. */
export function TopBar(props: {
  setPrintOpen: (open: boolean) => void;
  setFarmOpen: (open: boolean) => void;
  reviewing: boolean;
  onReview: () => void;
}) {
  const { setPrintOpen, setFarmOpen, reviewing, onReview } = props;
  const saveProject = useStore((s) => s.saveProject);
  const objects = useStore((s) => s.objects);
  const mode = useStore((s) => s.mode);
  const busyText = useStore((s) => s.busyText);
  const setMode = useStore((s) => s.setMode);
  const preview = useStore((s) => s.preview);
  const busy = useStore((s) => s.busy);
  const slicing = useStore((s) => s.sliceProgress !== null);
  const printers = useStore((s) => s.printers);
  const activePrinterId = useStore((s) => s.activePrinterId);
  const printStatus = useStore((s) => s.printStatus);
  const printWatching = useStore((s) => s.printWatching);
  const activePrinter = printers.find((p) => p.id === activePrinterId);
  const printChip = trayStatusOf(activePrinter, printStatus, printWatching && !!activePrinter);
  const sliceNow = useStore((s) => s.sliceNow);
  const engine = useStore((s) => s.settings.engine);
  const openProjectPath = useStore((s) => s.openProjectPath);
  const recentProjects = useStore((s) => s.recentProjects);
  const undo = useStore((s) => s.undo);
  const redo = useStore((s) => s.redo);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const sketching = useStore((s) => !!s.cadDraft);
  return (
    <header className={`topbar ${IS_MAC ? 'mac' : ''}`}>
      <div className="brand">
        <img className="brand-mark" src="./icon.png" alt="" draggable={false} />
        <span className="brand-name">MeshSlice Studio</span>
      </div>
      <div className="topbar-group">
        <button
          className="btn"
          onClick={() => void pickAndImportModels()}
          disabled={busy || sketching}
          title={`Import models (${withMod('I')}). You can also drop files on the window.`}
        >
          Import
        </button>
        <button
          className="btn"
          onClick={() => void saveProject()}
          disabled={busy || sketching}
          title={`Save the project (${withMod('S')})`}
        >
          Save
        </button>
        <button className="btn" onClick={undo} disabled={!canUndo || sketching} title={`Undo the last change (${withMod('Z')})`}>
          Undo
        </button>
        <button className="btn" onClick={redo} disabled={!canRedo || sketching} title={`Redo the change (${withMod('Shift+Z')})`}>
          Redo
        </button>
        {recentProjects.length > 0 && (
          <select
            className="recent-select"
            value=""
            onChange={(e) => {
              const p = e.target.value;
              if (p) openProjectPath(p);
            }}
            title="Open a recent project"
          >
            <option value="">Recent…</option>
            {recentProjects.map((p) => (
              <option key={p} value={p} title={p}>
                {p.split(/[\\/]/).pop()}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="spacer" />
      <div className="seg tabs">
        <button className={`seg-btn ${mode === 'model' ? 'active' : ''}`} aria-pressed={mode === 'model'} onClick={() => setMode('model')}>
          Model
        </button>
        <button
          className={`seg-btn ${mode === 'preview' ? 'active' : ''}`}
          aria-pressed={mode === 'preview'}
          onClick={() => preview && setMode('preview')}
          disabled={!preview}
          title={preview ? 'Show toolpaths' : 'Slice first'}
        >
          Preview
        </button>
      </div>
      <EmergencyStop />
      {activePrinter && (
        <button
          className={`btn print-chip ${printChip.tone}`}
          onClick={() => setPrintOpen(true)}
          title={printStatusDetail(activePrinter, printStatus, printWatching)}
        >
          <span className="print-dot" />
          <span className="print-chip-name">{activePrinter.name}</span>
          <span>{printChip.text}</span>
        </button>
      )}
      <button className="btn" onClick={() => setFarmOpen(true)} title="All printers, queue, scheduling and G-code library">
        Farm…
      </button>
      <button className="btn" onClick={() => setPrintOpen(true)} disabled={busy} title="Connect a printer and send the sliced plate">
        Print…
      </button>
      <button className="btn" aria-pressed={reviewing} onClick={onReview} title="Checks before slicing, Compare, and Fix this print">
        Checks
      </button>
      {engine !== 'builtin' && (
        <button
          className="btn"
          onClick={() => sliceNow('builtin')}
          disabled={busy || objects.length === 0}
          title="Fast look at the layers with the built-in slicer. Use Slice for the real print."
        >
          Quick preview
        </button>
      )}
      <button
        className="btn primary slice-btn"
        onClick={() => sliceNow()}
        disabled={busy || objects.length === 0}
        title={`Slice the plate (${withMod('Enter')})`}
      >
        {busy ? (
          <>
            <span className="spinner" /> {slicing || !busyText ? 'Slicing…' : 'Working…'}
          </>
        ) : (
          'Slice'
        )}
      </button>
    </header>
  );
}
