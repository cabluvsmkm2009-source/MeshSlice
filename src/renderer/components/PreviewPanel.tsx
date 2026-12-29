import { useEffect, useRef, useState } from 'react';
import { FEATURES, FEATURE_COLORS, FEATURE_LABELS } from '../../core/types';
import { getPrintTimeline, SIM_SPEEDS } from '../../core/simulate';
import { clampLayerIndex, layerStartPoint, parseLayerJump } from '../../core/layers';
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

/** Clock text for the simulation: h:mm:ss or m:ss. */
function fmtClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const ss = String(r).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

type SimIconName = 'start' | 'rewind' | 'play' | 'pause' | 'forward' | 'end';

const SIM_ICONS: Record<SimIconName, JSX.Element> = {
  start: (
    <>
      <path d="M3 2.5h2.2v11H3z" />
      <path d="M13 2.5v11L6 8z" />
    </>
  ),
  rewind: (
    <>
      <path d="M7.6 3v10L1.8 8z" />
      <path d="M14 3v10L8.2 8z" />
    </>
  ),
  play: <path d="M4 2.5v11L13.5 8z" />,
  pause: (
    <>
      <path d="M4 2.5h3v11H4z" />
      <path d="M9 2.5h3v11H9z" />
    </>
  ),
  forward: (
    <>
      <path d="M2 3v10L7.8 8z" />
      <path d="M8.4 3v10L14.2 8z" />
    </>
  ),
  end: (
    <>
      <path d="M10.8 2.5H13v11h-2.2z" />
      <path d="M3 2.5v11L10 8z" />
    </>
  ),
};

function SimIcon({ name }: { name: SimIconName }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      {SIM_ICONS[name]}
    </svg>
  );
}

export function PreviewPanel() {
  const preview = useStore((s) => s.preview);
  const layer = useStore((s) => s.previewLayer);
  const setLayer = useStore((s) => s.setPreviewLayer);
  const hiddenFeatures = useStore((s) => s.hiddenFeatures);
  const toggleFeature = useStore((s) => s.toggleFeature);
  const showGhost = useStore((s) => s.showGhost);
  const setShowGhost = useStore((s) => s.setShowGhost);
  const stats = useStore((s) => s.sliceStats);
  const source = useStore((s) => s.sliceSource);
  const warnings = useStore((s) => s.sliceWarnings);
  const showSeams = useStore((s) => s.showSeams);
  const setShowSeams = useStore((s) => s.setShowSeams);
  const simulating = useStore((s) => s.simulating);
  const simPlaying = useStore((s) => s.simPlaying);
  const simTime = useStore((s) => s.simTime);
  const simTotal = useStore((s) => s.simTotal);
  const simSpeed = useStore((s) => s.simSpeed);
  const startSimulation = useStore((s) => s.startSimulation);
  const stopSimulation = useStore((s) => s.stopSimulation);
  const setSimPlaying = useStore((s) => s.setSimPlaying);
  const setSimSpeed = useStore((s) => s.setSimSpeed);
  const seekSimulation = useStore((s) => s.seekSimulation);
  const stepSimulation = useStore((s) => s.stepSimulation);
  const [layerInput, setLayerInput] = useState('1');
  const layerInputRef = useRef<HTMLInputElement>(null);
  const layerCount = preview ? preview.layers.length : 0;
  const curIdx = clampLayerIndex(layer, layerCount);
  // Layer numbers are list positions (1..count), so the header, the box and the simulation always agree.
  const shownLayer = layerCount > 0 ? curIdx + 1 : 1;

  // Keep the layer number box in step with the slider and the simulation, except while typing in it.
  useEffect(() => {
    if (document.activeElement !== layerInputRef.current) setLayerInput(String(shownLayer));
  }, [shownLayer]);

  // Playback loop: advances the simulated print time while the simulation plays.
  useEffect(() => {
    if (!simulating || !simPlaying) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;
      useStore.getState().advanceSimulation(dt);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [simulating, simPlaying]);

  if (!preview || preview.layers.length === 0) return null;
  const layers = preview.layers;
  const cur = layers[curIdx];
  const maxLayer = layers.length - 1;
  const startPoint = layerStartPoint(preview, curIdx);
  const startPos = startPoint ? `X ${startPoint[0].toFixed(1)}, Y ${startPoint[1].toFixed(1)} mm` : '';
  const jumpToLayer = () => {
    const target = parseLayerJump(layerInput, layers.length);
    if (target === null) {
      setLayerInput(String(curIdx + 1));
    } else {
      setLayer(target);
      setLayerInput(String(target + 1));
    }
    // Leave the box after a jump so Space and the arrow keys work on the preview again.
    layerInputRef.current?.blur();
  };
  const timelineSec = getPrintTimeline(preview, stats?.timeSec).totalSec;
  const total = simTotal > 0 ? simTotal : timelineSec;
  const step = Math.max(0.1, total * 0.05);

  return (
    <div className="preview-panel">
      <div className="panel-title">Preview</div>
      {warnings.length > 0 && (
        <ul className="slice-warnings" aria-label="Slicer warnings">
          {warnings.map((w) => (
            <li key={w}>⚠ {w}</li>
          ))}
        </ul>
      )}
      <div className="layer-head">
        <span>
          Layer <b>{curIdx + 1}</b> / {layers.length}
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
        aria-label="Preview layer"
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
      <div className="layer-jump">
        <label htmlFor="layer-jump-input">Go to layer</label>
        <input
          id="layer-jump-input"
          ref={layerInputRef}
          type="number"
          min={1}
          max={layers.length}
          step={1}
          value={layerInput}
          onChange={(e) => setLayerInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              jumpToLayer();
            }
          }}
          onBlur={jumpToLayer}
          title={`Type a layer number from 1 to ${layers.length} and press Enter`}
        />
        <button className="btn small" onClick={jumpToLayer} title="Go to this layer">
          Go
        </button>
      </div>
      <p className="muted small layer-start-hint">
        <span className="start-dot" />
        Green dot: where the nozzle starts this layer{startPos ? ` (${startPos})` : ''}.
      </p>

      {simulating ? (
        <div className="sim-box">
          <div className="sim-head">
            <span className="sim-title">Print simulation</span>
            <span className="sim-clock">
              {fmtClock(simTime)} / {fmtClock(total)}
            </span>
          </div>
          <input
            className="slider sim-slider"
            type="range"
            min={0}
            max={Math.max(0.01, total)}
            step={0.05}
            value={Math.min(total, simTime)}
            onChange={(e) => seekSimulation(Number(e.target.value))}
            aria-label="Simulated print time"
          />
          <div className="sim-btns">
            <button className="sim-btn" onClick={() => seekSimulation(0)} title="Go to the start" aria-label="Go to the start">
              <SimIcon name="start" />
            </button>
            <button
              className="sim-btn"
              onClick={() => stepSimulation(-step)}
              title="Rewind 5% of the print"
              aria-label="Rewind"
            >
              <SimIcon name="rewind" />
            </button>
            <button
              className="sim-btn primary"
              onClick={() => setSimPlaying(!simPlaying)}
              title={simPlaying ? 'Pause (Space)' : 'Play (Space)'}
              aria-label={simPlaying ? 'Pause' : 'Play'}
            >
              <SimIcon name={simPlaying ? 'pause' : 'play'} />
              <span>{simPlaying ? 'Pause' : 'Play'}</span>
            </button>
            <button
              className="sim-btn"
              onClick={() => stepSimulation(step)}
              title="Fast forward 5% of the print"
              aria-label="Fast forward"
            >
              <SimIcon name="forward" />
            </button>
            <button
              className="sim-btn"
              onClick={() => seekSimulation(total)}
              title="Go to the end"
              aria-label="Go to the end"
            >
              <SimIcon name="end" />
            </button>
          </div>
          <div className="sim-row">
            <label>
              Speed{' '}
              <select
                value={simSpeed}
                onChange={(e) => setSimSpeed(Number(e.target.value))}
                title="How fast the simulated print plays"
              >
                {(SIM_SPEEDS.includes(simSpeed) ? SIM_SPEEDS : [...SIM_SPEEDS, simSpeed]).map((sp) => (
                  <option key={sp} value={sp}>
                    {sp}×
                  </option>
                ))}
              </select>
            </label>
            <button className="btn small" onClick={stopSimulation} title="Stop the simulation and show the full preview">
              Stop
            </button>
          </div>
          <label className="check-line">
            <input type="checkbox" checked={showGhost} onChange={(e) => setShowGhost(e.target.checked)} />
            Show unprinted outline (dim)
          </label>
          <p className="muted small sim-hint">
            Orange dot: nozzle. Green dot: layer start.{showGhost ? ' Dim lines are not printed yet.' : ' Only printed lines are shown.'}
          </p>
        </div>
      ) : (
        <div className="sim-box sim-idle">
          <button
            className="btn wide primary sim-start"
            onClick={startSimulation}
            disabled={total <= 0}
            title="Play the toolpath over time. Pause, rewind and fast forward while it runs."
          >
            <SimIcon name="play" />
            Simulate print
          </button>
          <p className="muted small">
            Plays the print layer by layer. Pause, rewind or fast forward at any time.
          </p>
        </div>
      )}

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
              <svg className="legend-eye" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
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
