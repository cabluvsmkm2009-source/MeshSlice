import { formatDims, useStore } from '../../store';
import { formatDuration } from '../../../core/printInfo';
import { allPlates, plateSliceOf } from '../../store-slice';
import { AXES } from './controls';

/** Slice and export every plate, with the time and filament of each one. */
function AllPlates() {
  const objects = useStore((s) => s.objects);
  const settings = useStore((s) => s.settings);
  const otherPlates = useStore((s) => s.otherPlates);
  const activePlateId = useStore((s) => s.activePlateId);
  const activePlateName = useStore((s) => s.activePlateName);
  const plates = allPlates({ objects, settings, otherPlates, activePlateId, activePlateName });
  const slices = useStore((s) => s.plateSlices);
  const busy = useStore((s) => s.busy);
  const toolActive = useStore((s) => s.tool !== null);
  const sliceAllPlates = useStore((s) => s.sliceAllPlates);
  const exportAllPlates = useStore((s) => s.exportAllPlates);
  return (
    <>
      <div className="btn-row">
        <button className="btn primary" onClick={() => void sliceAllPlates()} disabled={busy || toolActive}>
          Slice all plates
        </button>
        <button
          className="btn"
          onClick={() => void exportAllPlates()}
          disabled={busy || toolActive}
          title="Slice what is missing, then save one G-code file for each plate"
        >
          Export all…
        </button>
      </div>
      <ul className="plate-list">
        {plates.map((p) => {
          const s = plateSliceOf(slices, p);
          const sec = s?.stats?.timeSec ?? s?.resinJob?.stats.timeSec ?? null;
          return (
            <li key={p.id}>
              <span>{p.name.trim() || 'Plate'}</span>
              <span className="muted">
                {s ? `${formatDuration(sec)}${s.grams ? `, ${s.grams.toFixed(1)} g` : ''}` : p.objects.length ? 'Not sliced' : 'Empty'}
              </span>
            </li>
          );
        })}
      </ul>
    </>
  );
}

export function PlatesSection({ active }: { active: boolean }) {
  const objects = useStore((s) => s.objects);
  const otherPlates = useStore((s) => s.otherPlates);
  const activePlateId = useStore((s) => s.activePlateId);
  const activePlateName = useStore((s) => s.activePlateName);
  const addPlate = useStore((s) => s.addPlate);
  const switchPlate = useStore((s) => s.switchPlate);
  const renamePlate = useStore((s) => s.renamePlate);
  const deletePlate = useStore((s) => s.deletePlate);
  const toolActive = useStore((s) => s.tool !== null);
  const busy = useStore((s) => s.busy);
  const plates = 1 + otherPlates.length;
  if (!active) return null;
  return (
    <section className="section">
      <div className="section-head">
        <h3>Plates</h3>
        <span className="count">{plates}</span>
      </div>
      <label className="field">
        <span className="field-label">Current plate</span>
        <span className="field-input">
          <select
            value={activePlateId}
            onChange={(e) => switchPlate(e.target.value)}
            disabled={toolActive || busy}
            title="Switch to another plate"
          >
            <option value={activePlateId}>
              {activePlateName.trim() || 'Plate'} ({objects.length} object{objects.length === 1 ? '' : 's'})
            </option>
            {otherPlates.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name.trim() || 'Plate'} ({p.objects.length} object{p.objects.length === 1 ? '' : 's'})
              </option>
            ))}
          </select>
        </span>
      </label>
      <label className="field">
        <span className="field-label">Plate name</span>
        <span className="field-input">
          <input
            type="text"
            value={activePlateName}
            disabled={busy}
            onChange={(e) => renamePlate(e.target.value)}
            onBlur={() => {
              if (!activePlateName.trim()) renamePlate('Plate');
            }}
          />
        </span>
      </label>
      <div className="btn-row">
        <button className="btn" onClick={addPlate} disabled={toolActive || busy} title="Start a new empty plate and keep this one">
          Add plate
        </button>
        <button
          className="btn"
          onClick={() => deletePlate(activePlateId)}
          disabled={toolActive || busy || plates === 1}
          title={plates === 1 ? 'A project needs at least one plate' : 'Delete the current plate. Undo can bring it back.'}
        >
          Delete plate
        </button>
      </div>
      {plates > 1 && <AllPlates />}
      <p className="muted small">Each plate has its own objects and settings. Slice uses the plate you see. Save keeps all plates.</p>
    </section>
  );
}

export function ObjectsSection({ active }: { active: boolean }) {
  const objects = useStore((s) => s.objects);
  const selectedIds = useStore((s) => s.selectedIds);
  const select = useStore((s) => s.select);
  const toggleVisible = useStore((s) => s.toggleVisible);
  const duplicate = useStore((s) => s.duplicate);
  const remove = useStore((s) => s.remove);
  if (!active) return null;
  return (
    <section className="section">
      <div className="section-head">
        <h3>Plate objects</h3>
        <span className="count">{objects.length}</span>
      </div>
      {objects.length === 0 && <p className="muted small">No models yet. Import a file or add a shape.</p>}
      <ul className="object-list">
        {objects.map((o) => (
          <li key={o.id} className={`object-row ${selectedIds.includes(o.id) ? 'selected' : ''}`}>
            <span className="dot" style={{ background: o.color }} />
            <button
              type="button"
              className="object-meta"
              aria-pressed={selectedIds.includes(o.id)}
              onClick={(e) => select(o.id, e.shiftKey || e.metaKey || e.ctrlKey)}
            >
              <span className="object-name" title={o.name}>
                {o.name}
              </span>
              <span className="object-dims">
                {formatDims(o.manifold)}
                {o.negative ? ' · negative' : o.modifier ? ' · modifier' : o.blocker ? ' · support blocker' : ''}
                {o.paint && o.paint.length > 0 ? ` · ${o.paint.length + 1} colors` : ''}
                {o.seamPaint?.length ? ' · seam paint' : ''}
                {o.fuzzyPaint?.length ? ' · fuzzy paint' : ''}
              </span>
            </button>
            <div className="object-actions">
              <button className="icon-btn" title={o.visible ? 'Hide' : 'Show'} onClick={() => toggleVisible(o.id)}>
                {o.visible ? '◉' : '○'}
              </button>
              <button className="icon-btn" title="Duplicate" onClick={() => duplicate(o.id)}>
                ⧉
              </button>
              <button className="icon-btn danger" title="Delete" onClick={() => remove(o.id)}>
                ✕
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function SelectionSection({ active }: { active: boolean }) {
  const objects = useStore((s) => s.objects);
  const selectedIds = useStore((s) => s.selectedIds);
  const duplicateMany = useStore((s) => s.duplicateMany);
  const removeMany = useStore((s) => s.removeMany);
  const alignSelection = useStore((s) => s.alignSelection);
  const distributeSelection = useStore((s) => s.distributeSelection);
  const toolActive = useStore((s) => s.tool !== null);
  const multi = selectedIds.length > 1;
  const modelIds = selectedIds.filter((id) => objects.some((o) => o.id === id && !o.blocker));
  if (!active) return null;
  return (
    <section className="section">
      <div className="section-head">
        <h3>Selection</h3>
      </div>
      {!multi && (
        <p className="muted small">
          Select two or more objects on the plate to duplicate, delete, align or space them. Use the Move, Rotate and Scale buttons in the
          top left corner of the view to move, turn or resize a model.
        </p>
      )}
      {multi && (
        <>
          <div className="row-label">Selection ({selectedIds.length})</div>
          <p className="muted small">Drag the gizmo to move all selected objects. In Rotate mode they turn around the first one.</p>
          <div className="btn-row">
            <button className="btn" disabled={toolActive} onClick={() => duplicateMany(selectedIds)}>
              Duplicate
            </button>
            <button className="btn" disabled={toolActive} onClick={() => removeMany(selectedIds)}>
              Delete
            </button>
          </div>
          <div className="row-label">Align centers to the first selected</div>
          <div className="btn-row">
            {AXES.map((label, i) => (
              <button
                key={label}
                className="btn"
                disabled={toolActive || modelIds.length < 2}
                title={`Align the centers of the selected models on ${label}`}
                onClick={() => alignSelection(i as 0 | 1 | 2)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="row-label">Space evenly</div>
          <div className="btn-row">
            {(['X', 'Y'] as const).map((label, i) => (
              <button
                key={label}
                className="btn"
                disabled={toolActive || modelIds.length < 3}
                title={`Space the selected models evenly on ${label} (needs 3 or more models)`}
                onClick={() => distributeSelection(i as 0 | 1)}
              >
                {label}
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
