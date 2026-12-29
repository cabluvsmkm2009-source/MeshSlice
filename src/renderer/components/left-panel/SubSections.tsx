import { useStore } from '../../store';
import { INFILL_PATTERNS, type InfillPattern } from '../../../core/types';
import { NumField } from './controls';

export function ObjectSettingsSection({ active }: { active: boolean }) {
  const selectedId = useStore((s) => s.selectedId);
  const selectedIds = useStore((s) => s.selectedIds);
  const selected = useStore((s) => s.objects.find((o) => o.id === s.selectedId));
  const toggleObjectCustom = useStore((s) => s.toggleObjectCustom);
  const patchObjectSettings = useStore((s) => s.patchObjectSettings);
  const setObjectRole = useStore((s) => s.setObjectRole);
  const hasSelection = selectedIds.length === 1 && !!selectedId && !selected?.blocker;
  if (!active || !selected || !hasSelection) return null;
  return (
    <section className="section">
      <div className="section-head">
        <h3>Object settings</h3>
      </div>
      <div className="row-label">Part type</div>
      <div className="seg compact tool-seg">
        {(['model', 'negative', 'modifier'] as const).map((role) => {
          const current = selected.negative ? 'negative' : selected.modifier ? 'modifier' : 'model';
          return (
            <button
              key={role}
              type="button"
              className={`seg-btn ${current === role ? 'active' : ''}`}
              onClick={() => setObjectRole(selected.id, role)}
              title={
                role === 'model'
                  ? 'A normal printed model'
                  : role === 'negative'
                    ? 'Subtract this shape from the models it overlaps. It is not printed.'
                    : 'Apply this part’s settings to the model area it overlaps. It is not printed on its own.'
              }
            >
              {role === 'model' ? 'Model' : role === 'negative' ? 'Negative' : 'Modifier'}
            </button>
          );
        })}
      </div>
      <p className="muted small">
        {selected.negative
          ? 'Negative part: its shape is cut away from every model it overlaps. Move, turn or resize it like a model.'
          : selected.modifier
            ? 'Modifier part: turn on custom settings below to set the walls, solid layers and infill for the model area it overlaps.'
            : 'Models print normally. Negative parts cut material away; modifier parts give their region new settings.'}
      </p>
      <label className="field check">
        <span className="field-label">Custom for this object</span>
        <input
          type="checkbox"
          checked={!!selected.settings}
          onChange={(e) => toggleObjectCustom(selected.id, e.target.checked)}
        />
      </label>
      {selected.settings ? (
        <>
          <NumField
            label="Wall loops"
            value={selected.settings.perimeters}
            min={0}
            max={12}
            onChange={(v) => patchObjectSettings(selected.id, { perimeters: Math.round(v) })}
          />
          <NumField
            label="Top layers"
            value={selected.settings.topLayers}
            min={0}
            max={30}
            onChange={(v) => patchObjectSettings(selected.id, { topLayers: Math.round(v) })}
          />
          <NumField
            label="Bottom layers"
            value={selected.settings.bottomLayers}
            min={0}
            max={30}
            onChange={(v) => patchObjectSettings(selected.id, { bottomLayers: Math.round(v) })}
          />
          <NumField
            label="Infill density"
            value={selected.settings.infillDensity}
            min={0}
            max={100}
            step={5}
            onChange={(v) => patchObjectSettings(selected.id, { infillDensity: v })}
          />
          <label className="field">
            <span className="field-label">Infill pattern</span>
            <span className="field-input">
              <select
                value={selected.settings.infillPattern}
                onChange={(e) =>
                  patchObjectSettings(selected.id, { infillPattern: e.target.value as InfillPattern })
                }
              >
                {INFILL_PATTERNS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </span>
          </label>
          <p className="muted small">These settings apply to this object with all engines.</p>
        </>
      ) : (
        <p className="muted small">
          This object uses the plate settings. Turn this on to give it its own walls, solid layers and infill.
        </p>
      )}
    </section>
  );
}

export function HeightRangesSection({ active }: { active: boolean }) {
  const selectedId = useStore((s) => s.selectedId);
  const selectedIds = useStore((s) => s.selectedIds);
  const selected = useStore((s) => s.objects.find((o) => o.id === s.selectedId));
  const addHeightRange = useStore((s) => s.addHeightRange);
  const patchHeightRange = useStore((s) => s.patchHeightRange);
  const removeHeightRange = useStore((s) => s.removeHeightRange);
  const hasSelection = selectedIds.length === 1 && !!selectedId && !selected?.blocker;
  if (!active || !selected || !hasSelection) return null;
  return (
    <section className="section">
      <div className="section-head">
        <h3>Height range modifiers</h3>
      </div>
      {(selected.heightRanges ?? []).map((r, i) => (
        <div className="tool-settings" key={r.id}>
          <div className="tool-settings-head">
            <span className="tool-settings-title">Modifier {i + 1}</span>
            <button
              className="btn small"
              onClick={() => removeHeightRange(selected.id, r.id)}
              title="Remove this height range modifier"
            >
              Remove
            </button>
          </div>
          <NumField
            label="From Z"
            value={r.fromZ}
            min={0}
            max={1000}
            step={0.5}
            title="Bottom of the range, in mm above the bed"
            onChange={(v) => patchHeightRange(selected.id, r.id, { fromZ: v })}
          />
          <NumField
            label="To Z"
            value={r.toZ}
            min={0}
            max={1000}
            step={0.5}
            title="Top of the range, in mm above the bed"
            onChange={(v) => patchHeightRange(selected.id, r.id, { toZ: v })}
          />
          <NumField
            label="Layer height"
            value={r.layerHeight}
            min={0.02}
            max={1}
            step={0.01}
            title="Layer height inside this range, in mm"
            onChange={(v) => patchHeightRange(selected.id, r.id, { layerHeight: v })}
          />
          <NumField
            label="Wall loops"
            value={r.perimeters}
            min={0}
            max={12}
            onChange={(v) => patchHeightRange(selected.id, r.id, { perimeters: v })}
          />
          <NumField
            label="Infill density"
            value={r.infillDensity}
            min={0}
            max={100}
            step={5}
            onChange={(v) => patchHeightRange(selected.id, r.id, { infillDensity: v })}
          />
          <label className="field">
            <span className="field-label">Infill pattern</span>
            <span className="field-input">
              <select
                value={r.infillPattern}
                onChange={(e) =>
                  patchHeightRange(selected.id, r.id, { infillPattern: e.target.value as InfillPattern })
                }
              >
                {INFILL_PATTERNS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </span>
          </label>
        </div>
      ))}
      <button
        className="btn wide"
        onClick={() => addHeightRange(selected.id)}
        title="Add a height range with its own layer height, walls and infill"
      >
        Add height range modifier
      </button>
      <p className="muted small">
        A modifier changes the layer height, walls and infill of this object between two heights above the bed. The
        rest of the object keeps its settings. Built-in engine and OrcaSlicer.
      </p>
    </section>
  );
}
