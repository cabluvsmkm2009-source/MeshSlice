import { Icon } from '../../icons';
import { useState } from 'react';
import { useStore } from '../../store';
import { cadIsCurrent } from '../../cad-objects';
import { featureLabel, type CadFeature, type HoleHead } from '../../../core/cadPart';
import { OperationFields } from '../SketchStepFields';
import { NumField } from './controls';

/** Holes for common screws: clearance hole, head width and head depth in mm. */
const SCREWS = [
  { id: 'M3', diameter: 3.4, head: 6.5, depth: 3.3 },
  { id: 'M4', diameter: 4.5, head: 8, depth: 4.4 },
  { id: 'M5', diameter: 5.5, head: 9.5, depth: 5.4 },
  { id: 'M6', diameter: 6.6, head: 11, depth: 6.5 },
];

function StepFields({ step }: { step: CadFeature }) {
  const change = useStore((s) => s.changeCadStep);
  const openSketch = useStore((s) => s.openSketch);
  const patch = (p: Record<string, unknown>) => void change(step.id, p);
  if (step.kind === 'import') return <p className="muted small">The solid from the STEP file. Later steps change it.</p>;
  if (step.kind === 'round' || step.kind === 'bevel') {
    return (
      <NumField
        label={
          step.kind === 'round'
            ? `Radius (mm), ${step.edges.length} edge${step.edges.length === 1 ? '' : 's'}`
            : `Size (mm), ${step.edges.length} edge${step.edges.length === 1 ? '' : 's'}`
        }
        value={step.size}
        min={0.05}
        step={0.5}
        onChange={(size) => patch({ size })}
      />
    );
  }
  if (step.kind === 'shell')
    return <NumField label="Wall (mm)" value={step.wall} min={0.2} step={0.5} onChange={(wall) => patch({ wall })} />;
  if (step.kind === 'solid') {
    return (
      <>
        <button type="button" className="btn wide" onClick={() => void openSketch({ featureId: step.id })}>
          Edit sketch
        </button>
        <OperationFields op={step.op} through={step.through} onChange={(op) => patch({ op })} />
      </>
    );
  }
  const move = (i: number, k: 0 | 1, v: number) =>
    patch({ points: step.points.map((p, j) => (j === i ? (k ? [p[0], v] : [v, p[1]]) : p)) });
  return (
    <>
      <NumField label="Diameter (mm)" value={step.diameter} min={0.2} step={0.5} onChange={(diameter) => patch({ diameter })} />
      <label className="check-row">
        <input type="checkbox" checked={step.through} onChange={(e) => patch({ through: e.target.checked })} />
        <span>Through the whole part</span>
      </label>
      {!step.through && <NumField label="Depth (mm)" value={step.depth} min={0.1} step={1} onChange={(depth) => patch({ depth })} />}
      {step.head !== 'plain' && (
        <NumField
          label="Head width (mm)"
          value={step.headDiameter}
          min={0.3}
          step={0.5}
          onChange={(headDiameter) => patch({ headDiameter })}
        />
      )}
      {step.head === 'counterbore' && (
        <NumField label="Head depth (mm)" value={step.headDepth} min={0.1} step={0.5} onChange={(headDepth) => patch({ headDepth })} />
      )}
      {step.points.map((p, i) => (
        <div className="inline-op" key={i}>
          <span className="row-label">Centre {i + 1}</span>
          <NumField value={p[0]} step={1} title="Across, from the zero point of the part" onChange={(v) => move(i, 0, v)} />
          <NumField value={p[1]} step={1} title="Up, from the zero point of the part" onChange={(v) => move(i, 1, v)} />
          {step.points.length > 1 && (
            <button type="button" className="btn" onClick={() => patch({ points: step.points.filter((_, j) => j !== i) })}>
              Remove
            </button>
          )}
        </div>
      ))}
      <button
        type="button"
        className="btn"
        onClick={() => {
          const last = step.points[step.points.length - 1];
          patch({ points: [...step.points, [last[0] + step.diameter * 3, last[1]]] });
        }}
      >
        Add a hole of this size
      </button>
    </>
  );
}

function History() {
  const selected = useStore((s) => s.objects.find((o) => o.id === s.selectedId));
  const busy = useStore((s) => s.cadBusy);
  const failed = useStore((s) => s.cadError);
  const change = useStore((s) => s.changeCadStep);
  const remove = useStore((s) => s.removeCadStep);
  const restore = useStore((s) => s.restoreCad);
  const [open, setOpen] = useState<string | null>(null);
  if (!selected?.cad)
    return <p className="muted small">Select a CAD part to see its steps, or start a new one. Parts from STEP files work too.</p>;
  const current = cadIsCurrent(selected);
  return (
    <>
      <div className="field-label">
        Steps of {selected.name} {busy && <span className="spinner" role="status" aria-label="Building" />}
      </div>
      {!current && (
        <div className="notice error small">
          Another tool changed this model, so its CAD steps do not match it now.
          <button type="button" className="btn" disabled={busy} onClick={() => void restore()}>
            Restore CAD shape
          </button>
        </div>
      )}
      <ol className="cad-steps">
        {selected.cad.features.map((f) => {
          const bad = failed?.objectId === selected.id && failed.featureId === f.id;
          return (
            <li key={f.id} className={`${f.off ? 'off' : ''} ${bad ? 'bad' : ''}`}>
              <div className="cad-step-head">
                <button
                  type="button"
                  className="cad-step-name"
                  aria-expanded={open === f.id}
                  disabled={!current}
                  onClick={() => setOpen(open === f.id ? null : f.id)}
                >
                  {featureLabel(f)}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={!current}
                  title={f.off ? 'Use this step again' : 'Skip this step without deleting it'}
                  onClick={() => void change(f.id, { off: !f.off })}
                >
                  {f.off ? 'Turn on' : 'Turn off'}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={!current}
                  title="Delete this step"
                  aria-label={`Delete ${featureLabel(f)}`}
                  onClick={() => void remove(f.id)}
                >
                  <Icon name="trash" />
                </button>
              </div>
              {bad && <p className="small cad-step-error">{failed.text}</p>}
              {open === f.id && current && (
                <div className="cad-step-body">
                  <StepFields step={f} />
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {current && <AddStep />}
    </>
  );
}

function AddStep() {
  const sel = useStore((s) => s.directSelection);
  const tool = useStore((s) => s.tool);
  const startTool = useStore((s) => s.startTool);
  const cancelTool = useStore((s) => s.cancelTool);
  const openSketch = useStore((s) => s.openSketch);
  const add = useStore((s) => s.addCadStep);
  const selectedId = useStore((s) => s.selectedId);
  const [size, setSize] = useState(2);
  const [wall, setWall] = useState(2);
  const [diameter, setDiameter] = useState(5);
  const [head, setHead] = useState<HoleHead>('plain');
  const [headDiameter, setHeadDiameter] = useState(10);
  const [headDepth, setHeadDepth] = useState(3);
  const [depth, setDepth] = useState(10);
  const [through, setThrough] = useState(true);
  const mine = sel?.objectId === selectedId ? sel : null;
  const picking = tool?.kind === 'direct';
  return (
    <>
      <div className="field-label">Add a step</div>
      <button
        type="button"
        className={`btn wide ${picking ? 'active' : ''}`}
        aria-pressed={picking}
        onClick={() => (picking ? cancelTool() : startTool({ kind: 'direct' }))}
      >
        {picking ? 'Stop picking' : 'Pick a face or edges'}
      </button>
      {!mine && (
        <p className="muted small">
          {picking
            ? 'Click a flat face or an edge of the part. Shift-click adds more edges.'
            : 'Pick a face to sketch, drill or open it. Pick edges to round or bevel them.'}
        </p>
      )}
      {mine?.kind === 'edge' && (
        <>
          <NumField label="Size (mm)" value={size} min={0.05} step={0.5} onChange={setSize} />
          <div className="row-actions">
            <button type="button" className="btn primary" onClick={() => void add({ kind: 'round', size })}>
              Round edges
            </button>
            <button type="button" className="btn" onClick={() => void add({ kind: 'bevel', size })}>
              Bevel edges
            </button>
          </div>
        </>
      )}
      {mine?.kind === 'face' && (
        <>
          <button type="button" className="btn primary wide" onClick={() => void openSketch('face')}>
            Sketch on this face
          </button>
          <div className="field-label">Hole where you clicked</div>
          <div className="row-actions">
            {SCREWS.map((s) => (
              <button
                key={s.id}
                type="button"
                className="btn"
                title={`${s.diameter} mm hole, ${s.head} mm head`}
                onClick={() => {
                  setDiameter(s.diameter);
                  setHeadDiameter(s.head);
                  setHeadDepth(s.depth);
                }}
              >
                {s.id}
              </button>
            ))}
          </div>
          <NumField label="Diameter (mm)" value={diameter} min={0.2} step={0.5} onChange={setDiameter} />
          <label className="field">
            <span className="field-label">Screw head</span>
            <select value={head} onChange={(e) => setHead(e.target.value as HoleHead)}>
              <option value="plain">None</option>
              <option value="counterbore">Round head, sunk in</option>
              <option value="countersink">Flat head, 90° cone</option>
            </select>
          </label>
          {head !== 'plain' && <NumField label="Head width (mm)" value={headDiameter} min={0.3} step={0.5} onChange={setHeadDiameter} />}
          {head === 'counterbore' && <NumField label="Head depth (mm)" value={headDepth} min={0.1} step={0.5} onChange={setHeadDepth} />}
          <label className="check-row">
            <input type="checkbox" checked={through} onChange={(e) => setThrough(e.target.checked)} />
            <span>Through the whole part</span>
          </label>
          {!through && <NumField label="Depth (mm)" value={depth} min={0.1} step={1} onChange={setDepth} />}
          <button
            type="button"
            className="btn wide"
            onClick={() => void add({ kind: 'hole', diameter, depth, through, head, headDiameter, headDepth })}
          >
            Add hole
          </button>
        </>
      )}
      <div className="field-label">Hollow the part</div>
      <NumField label="Wall (mm)" value={wall} min={0.2} step={0.5} onChange={setWall} />
      <div className="row-actions">
        <button
          type="button"
          className="btn"
          disabled={mine?.kind !== 'face'}
          title="Hollow the part and take the picked face away"
          onClick={() => void add({ kind: 'shell', wall, open: true })}
        >
          Open at picked face
        </button>
        <button
          type="button"
          className="btn"
          title="Hollow the part and keep it closed"
          onClick={() => void add({ kind: 'shell', wall, open: false })}
        >
          Closed
        </button>
      </div>
    </>
  );
}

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
