import { CAD_OPERATIONS, defaultCadOperation, type CadOperation } from '../../core/cad';
import type { BasePlane, SolidMode } from '../../core/cadPart';
import type { CadDraft } from '../store-types';
import { NumField } from './left-panel/controls';

const MODES: { id: SolidMode; label: string; title: string }[] = [
  { id: 'add', label: 'Add', title: 'Add material to the part' },
  { id: 'cut', label: 'Cut', title: 'Take material away' },
  { id: 'intersect', label: 'Overlap', title: 'Keep only what the part and this shape share' },
];
const PLANES: { id: BasePlane; label: string; title: string }[] = [
  { id: 'XY', label: 'Bed (XY)', title: 'Draw as seen from above' },
  { id: 'XZ', label: 'Front (XZ)', title: 'Draw as seen from the front' },
  { id: 'YZ', label: 'Side (YZ)', title: 'Draw as seen from the right side' },
];

function Choice<T extends string>(props: {
  label: string;
  value: T;
  items: { id: T; label: string; title?: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <>
      <div className="field-label">{props.label}</div>
      <div className="seg compact tool-seg" role="group" aria-label={props.label}>
        {props.items.map((o) => (
          <button
            key={o.id}
            type="button"
            className={`seg-btn ${props.value === o.id ? 'active' : ''}`}
            aria-pressed={props.value === o.id}
            title={o.title}
            onClick={() => props.onChange(o.id)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </>
  );
}

/** Numbers of one operation. Also used in the history list. */
export function OperationFields({ op, through, onChange }: { op: CadOperation; through?: boolean; onChange: (op: CadOperation) => void }) {
  if (op.kind === 'extrude') {
    return (
      <>
        {!through && (
          <NumField label="Height (mm)" value={op.height} min={0.01} step={1} onChange={(height) => onChange({ ...op, height })} />
        )}
        {!through && (
          <NumField
            label="Draft (°)"
            value={op.draftAngle}
            min={-80}
            max={80}
            step={1}
            title="Positive draft narrows the end; negative widens it"
            onChange={(draftAngle) => onChange({ ...op, draftAngle })}
          />
        )}
        {!through && (
          <NumField label="Twist (°)" value={op.twistDegrees} step={5} onChange={(twistDegrees) => onChange({ ...op, twistDegrees })} />
        )}
      </>
    );
  }
  if (op.kind === 'revolve')
    return <NumField label="Angle (°)" value={op.angle} min={1} max={360} step={5} onChange={(angle) => onChange({ ...op, angle })} />;
  if (op.kind === 'sweep') {
    const straight = op.path === 'line' || op.path === 'helix';
    return (
      <>
        <label className="field">
          <span className="field-label">Path</span>
          <select value={op.path} onChange={(e) => onChange({ ...op, path: e.target.value as typeof op.path })}>
            <option value="line">Line</option>
            <option value="arc">Arc</option>
            <option value="circle">Circle</option>
            <option value="helix">Helix</option>
          </select>
        </label>
        {straight && (
          <NumField label="Length (mm)" value={op.length} min={0.5} step={1} onChange={(length) => onChange({ ...op, length })} />
        )}
        {op.path !== 'line' && (
          <NumField label="Radius (mm)" value={op.radius} min={0.5} step={1} onChange={(radius) => onChange({ ...op, radius })} />
        )}
        {op.path === 'arc' && (
          <NumField label="Angle (°)" value={op.angle} min={1} max={360} step={5} onChange={(angle) => onChange({ ...op, angle })} />
        )}
        {op.path === 'helix' && (
          <NumField label="Turns" value={op.turns} min={0.25} step={0.25} onChange={(turns) => onChange({ ...op, turns })} />
        )}
      </>
    );
  }
  return (
    <>
      <NumField label="Height (mm)" value={op.height} min={0.1} step={1} onChange={(height) => onChange({ ...op, height })} />
      <label className="check-row">
        <input type="checkbox" checked={op.sections === 3} onChange={(e) => onChange({ ...op, sections: e.target.checked ? 3 : 2 })} />
        <span>Also shape the middle</span>
      </label>
      {op.sections === 3 && (
        <NumField
          label="Middle scale"
          value={op.midScale}
          min={0.05}
          max={3}
          step={0.05}
          onChange={(midScale) => onChange({ ...op, midScale })}
        />
      )}
      <NumField
        label="End scale"
        value={op.topScale}
        min={0.05}
        max={3}
        step={0.05}
        onChange={(topScale) => onChange({ ...op, topScale })}
      />
      <NumField label="Twist (°)" value={op.twistDegrees} step={5} onChange={(twistDegrees) => onChange({ ...op, twistDegrees })} />
    </>
  );
}

/** What the sketch becomes: plane, operation, and whether it adds or cuts. */
export function SketchStepFields({ draft, setStep }: { draft: CadDraft; setStep: (patch: Partial<CadDraft['step']>) => void }) {
  const { step } = draft;
  const { plane } = step;
  return (
    <>
      {'base' in plane && (
        <>
          <Choice label="Draw on" value={plane.base} items={PLANES} onChange={(base) => setStep({ plane: { ...plane, base } })} />
          <NumField
            label="Plane offset (mm)"
            value={plane.offset}
            step={1}
            onChange={(offset) => setStep({ plane: { ...plane, offset } })}
          />
        </>
      )}
      <Choice
        label="Make it solid"
        value={step.op.kind}
        items={CAD_OPERATIONS.map((o) => ({ id: o.id, label: o.label, title: o.hint }))}
        onChange={(kind) =>
          setStep({
            op: defaultCadOperation(kind),
            through: false,
            // Turning a profile around an upright line is what people expect of a new part.
            ...(kind === 'revolve' && !draft.objectId && 'base' in plane ? { plane: { ...plane, base: 'XZ' as const } } : {}),
          })
        }
      />
      <p className="muted small">{CAD_OPERATIONS.find((o) => o.id === step.op.kind)!.hint}</p>
      {draft.objectId && (
        <Choice
          label="Result"
          value={step.mode}
          items={MODES}
          onChange={(mode) => setStep({ mode, ...(mode === 'add' ? { through: false } : {}) })}
        />
      )}
      {draft.objectId && step.mode !== 'add' && step.op.kind === 'extrude' && (
        <label className="check-row">
          <input type="checkbox" checked={!!step.through} onChange={(e) => setStep({ through: e.target.checked })} />
          <span>Through the whole part</span>
        </label>
      )}
      <OperationFields op={step.op} through={step.through} onChange={(op) => setStep({ op })} />
      <label className="check-row">
        <input type="checkbox" checked={!!step.flip} onChange={(e) => setStep({ flip: e.target.checked })} />
        <span>Go the other way</span>
      </label>
    </>
  );
}
