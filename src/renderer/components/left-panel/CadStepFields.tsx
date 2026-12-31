import type { CadFeature } from '../../../core/cadPart';
import { useStore } from '../../store';
import { OperationFields } from '../SketchStepFields';
import { ModeButtons, PatternFields } from './CadSectionParts';
import { NumField } from './controls';

export function StepFields({ step }: { step: CadFeature }) {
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
