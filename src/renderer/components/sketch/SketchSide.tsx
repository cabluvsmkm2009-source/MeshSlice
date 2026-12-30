import { featureLabel } from '../../../core/cadPart';
import { addSketchConstraint, type Sketch } from '../../../core/sketch';
import { joinPoints } from '../../../core/sketchEdit';
import { useStore } from '../../store';
import { RULES } from './sketch-view';
import { SketchStepFields } from '../SketchStepFields';

/** `commit` puts a changed sketch in place as one undo step. */
export function SketchSide({
  lines,
  points,
  picked,
  setPicked,
  commit,
  setError,
  addSize,
  remove,
  wrong,
  closed,
}: {
  lines: string[];
  points: string[];
  picked: string[];
  setPicked: (ids: string[]) => void;
  commit: (next: Sketch) => void;
  setError: (text: string) => void;
  addSize: (kind?: 'hdistance' | 'vdistance' | 'angle') => void;
  remove: () => void;
  wrong: string | undefined;
  closed: boolean;
}) {
  const draft = useStore((s) => s.cadDraft)!;
  const setDraft = useStore((s) => s.setDraft);
  const closeSketch = useStore((s) => s.closeSketch);
  const finishSketch = useStore((s) => s.finishSketch);
  const busy = useStore((s) => s.cadBusy);
  const { sketch } = draft.step;
  const addRule = (rule: (typeof RULES)[number]) => {
    let next = sketch;
    const targets = rule.lines === 2 ? [{ entity: lines[0], other: lines[1] }] : lines.map((entity) => ({ entity }));
    for (const t of targets) {
      const res = addSketchConstraint(next, rule.kind, t);
      if (res.error) return setError(res.error);
      next = res.sketch;
    }
    commit(next);
  };
  const patchPicked = () => {
    const on = lines.every((id) => sketch.entities.find((e) => e.id === id)?.construction);
    commit({ ...sketch, entities: sketch.entities.map((e) => (lines.includes(e.id) ? { ...e, construction: !on } : e)) });
  };
  const pinPoints = () => {
    const on = points.every((id) => sketch.points.find((p) => p.id === id)?.fixed);
    commit({ ...sketch, points: sketch.points.map((p) => (points.includes(p.id) ? { ...p, fixed: !on } : p)) });
  };
  const join = () => {
    const [a, b] = points.map((id) => sketch.points.find((p) => p.id === id)!);
    const [keep, drop] = b.fixed ? [b, a] : [a, b];
    const res = joinPoints(sketch, keep.id, drop.id);
    if (res.error) return setError(res.error);
    commit(res.sketch);
    setPicked([keep.id]);
  };
  return (
    <aside className="sketch-side">
      <h3>{draft.edit ? `Edit: ${featureLabel(draft.step)}` : draft.objectId ? 'New step' : 'New CAD part'}</h3>
      {wrong && (
        <p className="notice error small" role="alert">
          {wrong}
        </p>
      )}
      <div className="field-label">Size</div>
      <div className="row-actions">
        <button
          type="button"
          className="btn"
          onClick={() => addSize()}
          title="Length of a line, radius of a circle, or distance of two points (D)"
        >
          Size
        </button>
        <button type="button" className="btn" onClick={() => addSize('hdistance')} title="Distance along X only">
          Across
        </button>
        <button type="button" className="btn" onClick={() => addSize('vdistance')} title="Distance along Y only">
          Up
        </button>
        <button
          type="button"
          className="btn"
          disabled={lines.length !== 1}
          onClick={() => addSize('angle')}
          title="Angle of a line, measured from level"
        >
          Angle
        </button>
      </div>
      <div className="field-label">Rules</div>
      <div className="row-actions">
        {RULES.map((r) => (
          <button
            key={r.kind}
            type="button"
            className="btn"
            disabled={r.lines === 2 ? lines.length !== 2 : !lines.length}
            title={r.title}
            onClick={() => addRule(r)}
          >
            {r.label}
          </button>
        ))}
        <button
          type="button"
          className="btn"
          disabled={points.length !== 2}
          title="Pick two points to make one point of them"
          onClick={join}
        >
          Join
        </button>
        <button
          type="button"
          className="btn"
          disabled={!points.length}
          title="Hold the picked points in place, or let them go"
          onClick={pinPoints}
        >
          Pin
        </button>
        <button
          type="button"
          className="btn"
          disabled={!lines.length}
          title="Use the picked lines only as a guide, not as part of the shape"
          onClick={patchPicked}
        >
          Guide
        </button>
        <button type="button" className="btn" disabled={!picked.length} onClick={remove}>
          Delete
        </button>
      </div>
      <SketchStepFields draft={draft} setStep={setDraft} />
      <div className="sketch-finish">
        <button type="button" className="btn" onClick={closeSketch}>
          Cancel
        </button>
        <button type="button" className="btn primary" disabled={busy || !closed} onClick={() => void finishSketch()}>
          {busy ? 'Building…' : 'Finish'}
        </button>
      </div>
    </aside>
  );
}
