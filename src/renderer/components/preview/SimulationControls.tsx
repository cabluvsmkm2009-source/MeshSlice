import type { JSX } from 'react';
import { SIM_SPEEDS } from '../../../core/simulate';
import { useStore } from '../../store';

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

/** `total` is the print time in seconds; `step` is how far rewind and fast forward go. */
export function SimulationControls({ total, step }: { total: number; step: number }) {
  const showGhost = useStore((s) => s.showGhost);
  const setShowGhost = useStore((s) => s.setShowGhost);
  const simPlaying = useStore((s) => s.simPlaying);
  const simTime = useStore((s) => s.simTime);
  const simSpeed = useStore((s) => s.simSpeed);
  const stopSimulation = useStore((s) => s.stopSimulation);
  const setSimPlaying = useStore((s) => s.setSimPlaying);
  const setSimSpeed = useStore((s) => s.setSimSpeed);
  const seekSimulation = useStore((s) => s.seekSimulation);
  const stepSimulation = useStore((s) => s.stepSimulation);
  return (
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
        <button className="sim-btn" onClick={() => stepSimulation(-step)} title="Rewind 5% of the print" aria-label="Rewind">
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
        <button className="sim-btn" onClick={() => stepSimulation(step)} title="Fast forward 5% of the print" aria-label="Fast forward">
          <SimIcon name="forward" />
        </button>
        <button className="sim-btn" onClick={() => seekSimulation(total)} title="Go to the end" aria-label="Go to the end">
          <SimIcon name="end" />
        </button>
      </div>
      <div className="sim-row">
        <label>
          Speed{' '}
          <select value={simSpeed} onChange={(e) => setSimSpeed(Number(e.target.value))} title="How fast the simulated print plays">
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
  );
}
