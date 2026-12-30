import { useMemo } from 'react';
import { FEATURES, FEATURE_COLORS, FEATURE_LABELS } from '../../../core/types';
import { Icon } from '../../icons';
import { useStore } from '../../store';

/** Colors of the line types. A click hides or shows a type. */
export function PreviewLegend() {
  const hiddenFeatures = useStore((s) => s.hiddenFeatures);
  const toggleFeature = useStore((s) => s.toggleFeature);
  const showSeams = useStore((s) => s.showSeams);
  const setShowSeams = useStore((s) => s.setShowSeams);
  const preview = useStore((s) => s.preview);
  // Only the line types of this print.
  const used = useMemo(() => {
    if (!preview?.segFeatures) return FEATURES;
    const seen = new Set(preview.segFeatures);
    return FEATURES.filter((f, i) => seen.has(i) || (f === 'Travel' && preview.travelCount > 0));
  }, [preview]);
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
      {used.map((f) => {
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
            <Icon className="legend-eye" name={hidden ? 'eye-off' : 'eye'} />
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
