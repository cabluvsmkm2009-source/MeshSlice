import { Icon } from '../../icons';
import { useState } from 'react';
import { useStore } from '../../store';
import { cadIsCurrent } from '../../cad-objects';
import {
  featureLabel,
  MAX_COPIES,
  type CadFeature,
  type FeatureOf,
  type HoleHead,
  type PartAxis,
  type SolidMode,
} from '../../../core/cadPart';
import { OperationFields } from '../SketchStepFields';
import { NumField } from './controls';

/** Holes for common screws: clearance hole, head width and head depth in mm. */
const SCREWS = [
  { id: 'M3', diameter: 3.4, head: 6.5, depth: 3.3 },
  { id: 'M4', diameter: 4.5, head: 8, depth: 4.4 },
  { id: 'M5', diameter: 5.5, head: 9.5, depth: 5.4 },
  { id: 'M6', diameter: 6.6, head: 11, depth: 6.5 },
];

/** Metric screw threads: size and pitch in mm. */
const THREADS = [
  { id: 'M4', pitch: 0.7 },
  { id: 'M5', pitch: 0.8 },
  { id: 'M6', pitch: 1 },
  { id: 'M8', pitch: 1.25 },
  { id: 'M10', pitch: 1.5 },
];
/** Depth of a metric thread for its pitch. */
const threadDepth = (pitch: number) => Math.round(pitch * 0.61 * 100) / 100;

const MODES: { id: SolidMode; label: string }[] = [
  { id: 'add', label: 'Join' },
  { id: 'cut', label: 'Cut out' },
  { id: 'intersect', label: 'Overlap' },
];

function ModeButtons({ mode, onChange }: { mode: SolidMode; onChange: (mode: SolidMode) => void }) {
  return (
    <div className="seg compact">
      {MODES.map((m) => (
        <button
          key={m.id}
          type="button"
          className={`seg-btn ${mode === m.id ? 'active' : ''}`}
          aria-pressed={mode === m.id}
          onClick={() => onChange(m.id)}
        >
          {m.label}
        </button>
      ))}
    </div>
  );
}

type PatternValues = Pick<FeatureOf<'pattern'>, 'how' | 'axis' | 'count' | 'spacing' | 'angle'>;

function PatternFields({ value, onChange }: { value: PatternValues; onChange: (p: Partial<PatternValues>) => void }) {
  return (
    <>
      <div className="seg compact">
        {(['row', 'circle'] as const).map((how) => (
          <button
            key={how}
            type="button"
            className={`seg-btn ${value.how === how ? 'active' : ''}`}
            aria-pressed={value.how === how}
            onClick={() => onChange({ how })}
          >
            {how === 'row' ? 'In a row' : 'In a circle'}
          </button>
        ))}
      </div>
      <label className="field">
        <span className="field-label">{value.how === 'row' ? 'Along' : 'Around'}</span>
        <select value={value.axis} onChange={(e) => onChange({ axis: e.target.value as PartAxis })}>
          <option value="X">X (across)</option>
          <option value="Y">Y (back)</option>
          <option value="Z">Z (up)</option>
        </select>
      </label>
      <NumField
        label="How many"
        value={value.count}
        min={2}
        max={MAX_COPIES}
        step={1}
        onChange={(v) => onChange({ count: Math.round(v) })}
      />
      {value.how === 'row' ? (
        <NumField label="Distance (mm)" value={value.spacing} step={1} onChange={(spacing) => onChange({ spacing })} />
      ) : (
        <NumField label="Angle (°)" value={value.angle} min={-360} max={360} step={15} onChange={(angle) => onChange({ angle })} />
      )}
    </>
  );
}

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
  if (step.kind === 'thread') {
    return (
      <>
        <NumField label="Pitch (mm)" value={step.pitch} min={0.2} step={0.1} onChange={(pitch) => patch({ pitch })} />
        <NumField label="Depth (mm)" value={step.depth} min={0.05} step={0.05} onChange={(depth) => patch({ depth })} />
        <label className="check-row">
          <input type="checkbox" checked={step.left} onChange={(e) => patch({ left: e.target.checked })} />
          <span>Left-hand thread</span>
        </label>
      </>
    );
  }
  if (step.kind === 'pattern') {
    const center = (k: 0 | 1 | 2) => (v: number) => patch({ center: step.center.map((c, j) => (j === k ? v : c)) });
    return (
      <>
        <PatternFields value={step} onChange={patch} />
        {step.how === 'circle' && (
          <div className="inline-op">
            <span className="row-label">Centre</span>
            {([0, 1, 2] as const).map((k) => (
              <NumField
                key={k}
                value={step.center[k]}
                step={1}
                title={`Centre ${'XYZ'[k]} from the zero point of the part`}
                onChange={center(k)}
              />
            ))}
          </div>
        )}
      </>
    );
  }
  if (step.kind === 'combine') {
    return (
      <>
        <ModeButtons mode={step.mode} onChange={(mode) => patch({ mode })} />
        <p className="muted small">
          Holds the {step.features.length} steps of {step.name}. Deleting this step does not put that model back on the plate.
        </p>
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

function RepeatStep() {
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

function CombineParts() {
  const objects = useStore((s) => s.objects);
  const selectedId = useStore((s) => s.selectedId);
  const add = useStore((s) => s.addCadStep);
  const [other, setOther] = useState('');
  const [mode, setMode] = useState<SolidMode>('add');
  const [keep, setKeep] = useState(false);
  const choices = objects.filter((o) => o.id !== selectedId && !o.blocker && o.visible && cadIsCurrent(o));
  const chosen = choices.find((o) => o.id === other) ?? choices[0];
  return (
    <details className="cad-more">
      <summary className="field-label">Join or cut with another part</summary>
      {!chosen ? (
        <p className="muted small">There is no other CAD part on the plate. Make or import one and move it to where it should go.</p>
      ) : (
        <>
          <label className="field">
            <span className="field-label">Other part</span>
            <select value={chosen.id} onChange={(e) => setOther(e.target.value)}>
              {choices.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
          <ModeButtons mode={mode} onChange={setMode} />
          <label className="check-row">
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
            <span>Keep the other part on the plate too</span>
          </label>
          <button type="button" className="btn wide" onClick={() => void add({ kind: 'combine', mode, otherId: chosen.id, keep })}>
            {mode === 'add'
              ? `Join with ${chosen.name}`
              : mode === 'cut'
                ? `Cut ${chosen.name} out`
                : `Keep the overlap with ${chosen.name}`}
          </button>
        </>
      )}
    </details>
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
