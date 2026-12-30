import { FEATURES, FEATURE_COLORS, FEATURE_LABELS } from '../../../core/types';
import { useStore } from '../../store';

/** Colors of the line types. A click hides or shows a type. */
export function PreviewLegend() {
  const hiddenFeatures = useStore((s) => s.hiddenFeatures);
  const toggleFeature = useStore((s) => s.toggleFeature);
  const showSeams = useStore((s) => s.showSeams);
  const setShowSeams = useStore((s) => s.setShowSeams);
  return (
    <div className="legend">
      <div className="legend-head">
        <span>Show in preview</span>
        {hiddenFeatures.length > 0 && (
          <button
            type="button"
            className="legend-all"
            onClick={() => hiddenFeatures.forEach((f) => toggleFeature(f))}
            title="Show all layer types again"
          >
            Show all
          </button>
        )}
      </div>
      {FEATURES.map((f) => {
        const hidden = hiddenFeatures.includes(f);
        return (
          <button
            key={f}
            type="button"
            className={`legend-row legend-toggle${hidden ? ' off' : ''}`}
            aria-pressed={!hidden}
            onClick={() => toggleFeature(f)}
            title={hidden ? `Show ${FEATURE_LABELS[f]} in the preview` : `Hide ${FEATURE_LABELS[f]} in the preview`}
          >
            <span className="swatch" style={{ background: FEATURE_COLORS[f] }} />
            <span className="legend-name">{FEATURE_LABELS[f]}</span>
            <svg
              className="legend-eye"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              {hidden ? (
                <>
                  <path d="M3 3l18 18" />
                  <path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.1" />
                  <path d="M6.6 6.6A17.4 17.4 0 0 0 2 12s4 7 10 7c1.7 0 3.2-.5 4.5-1.2" />
                </>
              ) : (
                <>
                  <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" />
                  <circle cx="12" cy="12" r="3" />
                </>
              )}
            </svg>
          </button>
        );
      })}
      <label className="check-line">
        <input type="checkbox" checked={showSeams} onChange={(e) => setShowSeams(e.target.checked)} />
        Seams (white dots where outer walls start)
      </label>
      <p className="muted small legend-hint">Click a type to hide or show it in the 3D view.</p>
    </div>
  );
}
