import { useStore } from '../../store';
import { NumField } from './controls';

const LABELS: Record<string, string> = {
  extrude: 'Extrude',
  chamfer: 'Chamfer',
  round: 'Round',
  vround: 'Variable round',
  replaceFace: 'Replace face',
  hole: 'Hole',
};

/** Feature list of the selected model: change an amount or remove a step, and the model rebuilds. */
export function FeatureSection() {
  const selected = useStore((s) => s.objects.find((o) => o.id === s.selectedId) ?? null);
  const updateDirectFeature = useStore((s) => s.updateDirectFeature);
  const patchDirectFeature = useStore((s) => s.patchDirectFeature);
  const removeDirectFeature = useStore((s) => s.removeDirectFeature);
  const features = selected?.features ?? [];
  if (!selected || features.length === 0) return null;
  return (
    <section className="section">
      <div className="section-head">
        <h3>Features</h3>
      </div>
      {features.map((f) => {
        const label = LABELS[f.kind] ?? 'Edit';
        const edgeCount = f.kind === 'chamfer' || f.kind === 'round' || f.kind === 'vround' ? f.edges.length : 0;
        return (
          <div className="inline-op" key={f.id}>
            <span className="row-label">
              {label}
              {edgeCount > 1 ? ` (${edgeCount} edges)` : ''}
            </span>
            {f.kind === 'vround' ? (
              <>
                <NumField
                  value={f.startRadius}
                  step={0.5}
                  min={0.1}
                  title="Start radius in mm"
                  onChange={(v) => patchDirectFeature(selected.id, f.id, { startRadius: v })}
                />
                <NumField
                  value={f.amount}
                  step={0.5}
                  min={0.1}
                  title="End radius in mm"
                  onChange={(v) => updateDirectFeature(selected.id, f.id, v)}
                />
              </>
            ) : f.kind === 'replaceFace' ? (
              <>
                <NumField
                  value={f.amount}
                  step={0.5}
                  title="Offset in mm"
                  onChange={(v) => updateDirectFeature(selected.id, f.id, v)}
                />
                <NumField
                  value={f.tiltX}
                  step={1}
                  min={-75}
                  max={75}
                  title="Tilt X in degrees"
                  onChange={(v) => patchDirectFeature(selected.id, f.id, { tiltX: v })}
                />
                <NumField
                  value={f.tiltY}
                  step={1}
                  min={-75}
                  max={75}
                  title="Tilt Y in degrees"
                  onChange={(v) => patchDirectFeature(selected.id, f.id, { tiltY: v })}
                />
              </>
            ) : f.kind === 'hole' ? (
              <>
                <NumField
                  value={f.amount}
                  step={0.5}
                  min={0.3}
                  title="Hole diameter in mm"
                  onChange={(v) => updateDirectFeature(selected.id, f.id, v)}
                />
                {!f.through ? (
                  <NumField
                    value={f.depth}
                    step={1}
                    min={0.1}
                    title="Hole depth in mm"
                    onChange={(v) => patchDirectFeature(selected.id, f.id, { depth: v })}
                  />
                ) : null}
                <button
                  className="btn"
                  title="Switch between a through hole and a blind hole"
                  onClick={() => patchDirectFeature(selected.id, f.id, { through: !f.through })}
                >
                  {f.through ? 'Through' : 'Blind'}
                </button>
              </>
            ) : (
              <NumField
                value={f.amount}
                step={0.5}
                title={`${label} amount in mm`}
                onChange={(v) => updateDirectFeature(selected.id, f.id, v)}
              />
            )}
            <button
              className="btn"
              onClick={() => removeDirectFeature(selected.id, f.id)}
              title="Remove this feature and rebuild the model"
            >
              Remove
            </button>
          </div>
        );
      })}
      <p className="muted small">
        Change a value to rebuild the model from its base shape. Two or more steps replay in order. A change that would split the model apart is refused. Move, turn, size and pattern tools keep this list. Other shape edits clear it.
      </p>
    </section>
  );
}
