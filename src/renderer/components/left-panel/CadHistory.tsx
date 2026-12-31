import { useState } from 'react';
import { featureLabel, type CadFeature, type HoleHead } from '../../../core/cadPart';
import { cadIsCurrent } from '../../cad-objects';
import { Icon } from '../../icons';
import { useStore } from '../../store';
import { CombineParts } from './CadCombine';
import { PatternFields } from './CadSectionParts';
import { StepFields } from './CadStepFields';
import { SCREWS, THREADS, threadDepth, type PatternValues } from './cad-section-shared';
import { NumField } from './controls';

export function History() {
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

export function AddStep() {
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
  const [pitch, setPitch] = useState(1.25);
  const [thread, setThread] = useState(threadDepth(1.25));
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
            ? 'Click a flat or round face, or an edge of the part. Shift-click adds more edges.'
            : 'Pick a flat face to sketch, drill or open it, a round face to cut a thread, or edges to round or bevel.'}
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
      {mine?.kind === 'round' && (
        <>
          <div className="field-label">Screw thread on this round face, {Math.round(mine.radius * 200) / 100} mm across</div>
          <div className="row-actions">
            {THREADS.map((t) => (
              <button
                key={t.id}
                type="button"
                className="btn"
                title={`${t.pitch} mm pitch`}
                onClick={() => {
                  setPitch(t.pitch);
                  setThread(threadDepth(t.pitch));
                }}
              >
                {t.id}
              </button>
            ))}
          </div>
          <NumField label="Pitch (mm)" value={pitch} min={0.2} step={0.1} onChange={setPitch} />
          <NumField label="Depth (mm)" value={thread} min={0.05} step={0.05} onChange={setThread} />
          <button
            type="button"
            className="btn wide"
            title="Cut a thread into the outside of a rod or the inside of a hole"
            onClick={() => void add({ kind: 'thread', pitch, depth: thread, left: false })}
          >
            Cut thread
          </button>
          <p className="muted small">
            For a nut that fits, make the hole as wide as the rod, less two thread depths, plus about 0.4 mm of room.
          </p>
        </>
      )}
      <RepeatStep />
      <CombineParts />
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

/** Steps that a pattern can do again. */
const repeats = (f: CadFeature) =>
  !f.off && (f.kind === 'hole' || f.kind === 'thread' || ((f.kind === 'solid' || f.kind === 'combine') && f.mode !== 'intersect'));

export function RepeatStep() {
  const features = useStore((s) => s.objects.find((o) => o.id === s.selectedId)?.cad?.features);
  const add = useStore((s) => s.addCadStep);
  const [source, setSource] = useState('');
  const [value, setValue] = useState<PatternValues>({ how: 'row', axis: 'X', count: 3, spacing: 10, angle: 360 });
  const choices = (features ?? []).filter(repeats);
  if (!choices.length) return null;
  // The newest step is the likely one.
  const chosen = choices.find((f) => f.id === source) ?? choices[choices.length - 1];
  return (
    <details className="cad-more">
      <summary className="field-label">Repeat a step</summary>
      <label className="field">
        <span className="field-label">Step</span>
        <select value={chosen.id} onChange={(e) => setSource(e.target.value)}>
          {choices.map((f) => (
            <option key={f.id} value={f.id}>
              {features!.indexOf(f) + 1}. {featureLabel(f)}
            </option>
          ))}
        </select>
      </label>
      <PatternFields
        value={value}
        onChange={(p) => setValue({ ...value, ...(p.how && p.how !== value.how ? { axis: p.how === 'circle' ? 'Z' : 'X' } : {}), ...p })}
      />
      <button type="button" className="btn wide" onClick={() => void add({ kind: 'pattern', source: chosen.id, ...value })}>
        Repeat step
      </button>
    </details>
  );
}
