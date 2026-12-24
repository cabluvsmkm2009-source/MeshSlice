import { FEATURES, FEATURE_COLORS, FEATURE_LABELS } from '../../core/types';
import { useStore } from '../store';

function fmtTime(sec: number): string {
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${r}s`;
  return `${r}s`;
}

export function PreviewPanel() {
  const preview = useStore((s) => s.preview);
  const layer = useStore((s) => s.previewLayer);
  const setLayer = useStore((s) => s.setPreviewLayer);
  const showTravel = useStore((s) => s.showTravel);
  const setShowTravel = useStore((s) => s.setShowTravel);
  const stats = useStore((s) => s.sliceStats);
  const source = useStore((s) => s.sliceSource);

  if (!preview || preview.layers.length === 0) return null;
  const layers = preview.layers;
  const cur = layers[Math.min(layers.length - 1, Math.max(0, layer))];
  const maxLayer = layers.length - 1;

  return (
    <div className="preview-panel">
      <div className="panel-title">Preview</div>
      <div className="layer-head">
        <span>
          Layer <b>{cur.index + 1}</b> / {layers.length}
        </span>
        <span className="muted">Z {cur.z.toFixed(2)} mm</span>
      </div>
      <input
        className="slider"
        type="range"
        min={0}
        max={maxLayer}
        step={1}
        value={Math.min(maxLayer, layer)}
        onChange={(e) => setLayer(Number(e.target.value))}
      />
      <div className="layer-btns">
        <button className="btn small" onClick={() => setLayer(0)}>
          First
        </button>
        <button className="btn small" onClick={() => setLayer(Math.max(0, layer - 1))}>
          −
        </button>
        <button className="btn small" onClick={() => setLayer(Math.min(maxLayer, layer + 1))}>
          +
        </button>
        <button className="btn small" onClick={() => setLayer(maxLayer)}>
          Last
        </button>
      </div>
      <label className="check-line">
        <input type="checkbox" checked={showTravel} onChange={(e) => setShowTravel(e.target.checked)} />
        Show travel moves
      </label>

      <div className="legend">
        {FEATURES.filter((f) => f !== 'Travel').map((f) => (
          <div key={f} className="legend-row">
            <span className="swatch" style={{ background: FEATURE_COLORS[f] }} />
            {FEATURE_LABELS[f]}
          </div>
        ))}
        {showTravel && (
          <div className="legend-row">
            <span className="swatch" style={{ background: FEATURE_COLORS.Travel }} />
            Travel
          </div>
        )}
      </div>

      <div className="stats">
        {stats && (
          <>
            <div className="stat">
              <span>Time</span>
              <b>{fmtTime(stats.timeSec)}</b>
            </div>
            <div className="stat">
              <span>Filament</span>
              <b>
                {stats.filamentMm >= 1000
                  ? `${(stats.filamentMm / 1000).toFixed(2)} m`
                  : `${Math.round(stats.filamentMm)} mm`}{' '}
                · {stats.filamentCm3.toFixed(1)} cm³
              </b>
            </div>
          </>
        )}
        <div className="stat">
          <span>Segments</span>
          <b>{preview.segCount.toLocaleString()}</b>
        </div>
        <div className="stat">
          <span>Engine</span>
          <b>{source ?? '—'}</b>
        </div>
      </div>
    </div>
  );
}
