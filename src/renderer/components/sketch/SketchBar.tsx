import type { Sketch } from '../../../core/sketch';
import type { Spot } from '../../../core/sketchEdit';
import { TOOLS, type DrawTool } from './sketch-view';

/** Drawing tools, Undo, Redo and Fit view. */
export function SketchBar({
  tool,
  setTool,
  setSpots,
  past,
  future,
  undoStep,
  redo,
  fit,
}: {
  tool: DrawTool;
  setTool: (tool: DrawTool) => void;
  setSpots: (spots: Spot[]) => void;
  past: Sketch[];
  future: Sketch[];
  undoStep: () => void;
  redo: () => void;
  fit: () => void;
}) {
  return (
    <div className="sketch-bar">
      <div className="seg compact" role="group" aria-label="Drawing tools">
        {TOOLS.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`seg-btn ${tool === t.id ? 'active' : ''}`}
            aria-pressed={tool === t.id}
            title={`${t.hint} (${t.key.toUpperCase()})`}
            onClick={() => {
              setSpots([]);
              setTool(t.id);
            }}
          >
            {t.label}
          </button>
        ))}
      </div>
      <button type="button" className="btn" disabled={!past.length} onClick={undoStep}>
        Undo
      </button>
      <button type="button" className="btn" disabled={!future.length} onClick={redo}>
        Redo
      </button>
      <button type="button" className="btn" onClick={fit}>
        Fit view
      </button>
    </div>
  );
}
