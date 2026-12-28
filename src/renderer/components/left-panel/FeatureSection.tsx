import { useStore } from '../../store';
import { NumField } from './controls';

/** Feature list of the selected model: change an amount or remove a step, and the model rebuilds. */
export function FeatureSection() {
  const selected = useStore((s) => s.objects.find((o) => o.id === s.selectedId) ?? null);
  const updateDirectFeature = useStore((s) => s.updateDirectFeature);
  const removeDirectFeature = useStore((s) => s.removeDirectFeature);
  const features = selected?.features ?? [];
  if (!selected || features.length === 0) return null;
  return (
    <section className="section">
      <div className="section-head">
        <h3>Features</h3>
      </div>
      {features.map((f) => {
        const label = f.kind === 'extrude' ? 'Extrude' : f.kind === 'chamfer' ? 'Chamfer' : 'Round';
        const edgeCount = f.kind === 'extrude' ? 0 : f.edges.length;
        return (
          <div className="inline-op" key={f.id}>
            <span className="row-label">
              {label}
              {edgeCount > 1 ? ` (${edgeCount} edges)` : ''}
            </span>
            <NumField
              value={f.amount}
              step={0.5}
              title={`${label} amount in mm`}
              onChange={(v) => updateDirectFeature(selected.id, f.id, v)}
            />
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
        Change an amount to rebuild the model from its base shape. Two or more steps replay in order. A change that would split the model apart is refused. Turn or size a model clears its list.
      </p>
    </section>
  );
}
