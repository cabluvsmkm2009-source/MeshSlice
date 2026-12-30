import type { Sketch } from '../../../core/sketch';
import { isDimension } from '../../../core/sketchEdit';
import { RULES, along, clean, labelAt, sizeText, type DrawTool, type Sample } from './sketch-view';

/** Small signs of the rules, beside the lines they hold. */
export function RuleSigns({
  sketch,
  samples,
  picked,
  tool,
  mm,
  pick,
}: {
  sketch: Sketch;
  samples: Sample[];
  picked: string[];
  tool: DrawTool;
  mm: number;
  pick: (id: string, more: boolean) => void;
}) {
  return (
    <>
      {sketch.constraints.map((c) => {
        if (isDimension(c)) return null;
        const rule = RULES.find((r) => r.kind === c.kind);
        if (!rule || !('entity' in c)) return null;
        return ['other' in c ? c.other : null, c.entity].map((id) => {
          if (!id) return null;
          // Several signs on one line stand next to each other.
          const before = sketch.constraints
            .slice(0, sketch.constraints.indexOf(c))
            .filter((x) => !isDimension(x) && 'entity' in x && (x.entity === id || ('other' in x && x.other === id))).length;
          const m = along(samples, id, 0.25);
          return (
            <text
              key={c.id + id}
              x={m[0] + (9 + before * 12) * mm}
              y={-m[1] + 14 * mm}
              fontSize={11 * mm}
              className={`sketch-sign ${picked.includes(c.id) ? 'picked' : ''}`}
              onPointerDown={(ev) => {
                if (tool !== 'select') return;
                ev.stopPropagation();
                pick(c.id, ev.shiftKey);
              }}
            >
              {rule.sign}
              <title>{`${rule.label}. Click it and press Delete to remove it.`}</title>
            </text>
          );
        });
      })}
    </>
  );
}

/** Sizes are HTML on top of the drawing, so they can be typed in place. */
export function SketchSizes({
  sketch,
  samples,
  picked,
  mm,
  box,
  sizing,
  setSizing,
  applySize,
  pick,
}: {
  sketch: Sketch;
  samples: Sample[];
  picked: string[];
  mm: number;
  box: { x: number; y: number };
  sizing: { id: string; text: string } | null;
  setSizing: (sizing: { id: string; text: string } | null) => void;
  applySize: () => void;
  pick: (id: string, more: boolean) => void;
}) {
  return (
    <div className="sketch-sizes">
      {sketch.constraints.filter(isDimension).map((c) => {
        const at = labelAt(sketch, samples, c, mm);
        const style = { left: (at[0] - box.x) / mm, top: (-at[1] - box.y) / mm };
        return sizing?.id === c.id ? (
          <input
            key={c.id}
            className="sketch-size"
            style={style}
            autoFocus
            aria-label="Size in mm or degrees"
            value={sizing.text}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setSizing({ id: c.id, text: e.target.value })}
            onBlur={applySize}
            onKeyDown={(e) => {
              if (e.key === 'Enter') applySize();
              if (e.key === 'Escape') setSizing(null);
            }}
          />
        ) : (
          <button
            key={c.id}
            type="button"
            className={`sketch-size ${picked.includes(c.id) ? 'picked' : ''}`}
            style={style}
            title="Click to change this size. Shift-click to pick it, then press Delete to remove it."
            onClick={(e) => (e.shiftKey ? pick(c.id, true) : setSizing({ id: c.id, text: String(clean(c.value)) }))}
          >
            {sizeText(c)}
          </button>
        );
      })}
    </div>
  );
}
