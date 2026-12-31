import { useState } from 'react';
import { useStore } from '../../store';
import { History } from './CadHistory';
import { NumField } from './controls';

export function CadSection() {
  const openSketch = useStore((s) => s.openSketch);
  const shellSelected = useStore((s) => s.shellSelected);
  const addThread = useStore((s) => s.addThread);
  const selected = useStore((s) => s.objects.find((o) => o.id === s.selectedId));
  const [shellWall, setShellWall] = useState(2);
  const [shellOpen, setShellOpen] = useState(true);
  const [threadDiameter, setThreadDiameter] = useState(12);
  const [threadPitch, setThreadPitch] = useState(2);
  const [threadLength, setThreadLength] = useState(20);
  const [threadDepth, setThreadDepth] = useState(1.2);
  const [threadInternal, setThreadInternal] = useState(false);
  const [threadWall, setThreadWall] = useState(3);

  return (
    <section className="section cad-section">
      <div className="section-head">
        <h3>CAD part</h3>
      </div>
      <button type="button" className="btn primary wide" onClick={() => void openSketch('new')}>
        New part from a sketch
      </button>
      <History />
      {selected && !selected.cad && !selected.blocker && (
        <>
          <div className="field-label">Shell selected model</div>
          <NumField label="Wall (mm)" value={shellWall} min={0.2} step={0.5} onChange={setShellWall} />
          <label className="check-row">
            <input type="checkbox" checked={shellOpen} onChange={(e) => setShellOpen(e.target.checked)} />
            <span>Open top (cup shape)</span>
          </label>
          <button
            type="button"
            className="btn wide"
            onClick={() => shellSelected(shellWall, shellOpen)}
            title="Hollow the selected model with a wall of this thickness"
          >
            Shell model
          </button>
        </>
      )}
      <div className="field-label">Thread rod or nut</div>
      <NumField label="Diameter (mm)" value={threadDiameter} min={1} step={0.5} onChange={setThreadDiameter} />
      <NumField label="Pitch (mm)" value={threadPitch} min={0.2} step={0.1} onChange={setThreadPitch} />
      <NumField label="Length (mm)" value={threadLength} min={1} step={1} onChange={setThreadLength} />
      <NumField label="Thread depth (mm)" value={threadDepth} min={0.1} step={0.1} onChange={setThreadDepth} />
      <div className="seg compact tool-seg">
        <button
          type="button"
          className={`seg-btn ${!threadInternal ? 'active' : ''}`}
          aria-pressed={!threadInternal}
          onClick={() => setThreadInternal(false)}
        >
          Rod (outside)
        </button>
        <button
          type="button"
          className={`seg-btn ${threadInternal ? 'active' : ''}`}
          aria-pressed={threadInternal}
          onClick={() => setThreadInternal(true)}
        >
          Nut (inside)
        </button>
      </div>
      {threadInternal && <NumField label="Nut wall (mm)" value={threadWall} min={0.5} step={0.5} onChange={setThreadWall} />}
      <button
        type="button"
        className="btn wide"
        onClick={() =>
          addThread({
            diameter: threadDiameter,
            pitch: threadPitch,
            length: threadLength,
            depth: threadDepth,
            internal: threadInternal,
            ...(threadInternal ? { wall: threadWall } : {}),
          })
        }
        title="Add a threaded rod or a threaded nut as a new model"
      >
        Add {threadInternal ? 'threaded nut' : 'threaded rod'}
      </button>
      <p className="muted small">
        CAD parts keep true curves. Change any step and the later steps follow. STEP export writes them as clean solids for other CAD
        programs.
      </p>
    </section>
  );
}
