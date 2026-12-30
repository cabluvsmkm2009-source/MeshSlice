import { pickAndImportModels } from '../actions';
import { useStore } from '../store';

/** Shown on an empty plate: how to start. */
export function EmptyHint() {
  const addShape = useStore((s) => s.addShape);
  return (
    <div className="empty">
      <div className="empty-card">
        <div className="empty-title">Start with a model</div>
        <p className="muted small">
          Drop an STL, OBJ, 3MF, STEP or OpenSCAD file anywhere on this window, import one, or add a shape on the plate. Edit it, then slice
          and preview the toolpaths.
        </p>
        <div className="empty-actions">
          <button className="btn primary" onClick={() => void pickAndImportModels()}>
            Import model
          </button>
          <button className="btn" onClick={() => addShape('box')}>
            Add box
          </button>
          <button className="btn" onClick={() => addShape('cylinder')}>
            Add cylinder
          </button>
        </div>
      </div>
    </div>
  );
}
