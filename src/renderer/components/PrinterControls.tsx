import { ask } from '../ask';
import { useState } from 'react';
import { useStore } from '../store';
import type { PrinterConfig } from '../../shared/api';

/** Parse a number field. An empty field is NaN, never 0. */
function parseNum(raw: string): number {
  const text = raw.trim().replace(',', '.');
  if (!text) return Number.NaN;
  return Number(text);
}

/** Direct printer controls: temperatures, fan, speed, jog, home, calibration and firmware. */
export function PrinterControls({ printer }: { printer: PrinterConfig }) {
  const printerControl = useStore((s) => s.printerControl);
  const status = useStore((s) => s.printerStatuses[printer.id]);
  const [nozzle, setNozzle] = useState('200');
  const [bed, setBed] = useState('60');
  const [fan, setFan] = useState('100');
  const [speed, setSpeed] = useState('100');
  const [distance, setDistance] = useState('10');
  const [feed, setFeed] = useState('3000');
  const [calibrate, setCalibrate] = useState<'bed-mesh' | 'pid-nozzle' | 'pid-bed'>('bed-mesh');

  if (printer.kind === 'prusalink') {
    return (
      <p className="muted small">
        PrusaLink supports status, upload, pause, resume and cancel here. Direct G-code controls are not part of the PrusaLink API; use the
        printer display or PrusaLink for temperatures and calibration.
      </p>
    );
  }

  if (printer.kind === 'bambu') {
    return (
      <p className="muted small">
        MeshSlice Studio can pause, resume and cancel prints on a Bambu Lab printer. Use the printer screen or Bambu Studio for
        temperatures, moves and calibration.
      </p>
    );
  }

  // Moving, homing, calibration and firmware commands are blocked while a job runs or is paused.
  const jobActive = !!status && (status.state === 'printing' || status.state === 'paused');
  const nozzleValue = parseNum(nozzle);
  const bedValue = parseNum(bed);
  const fanValue = parseNum(fan);
  const speedValue = parseNum(speed);
  const distanceValue = parseNum(distance);
  const feedValue = parseNum(feed);
  const moveOk = !jobActive && Number.isFinite(distanceValue) && distanceValue > 0 && Number.isFinite(feedValue);
  const blockTitle = jobActive ? 'Stop the print before you move, home or calibrate the printer.' : undefined;
  const jog = (axis: 'x' | 'y' | 'z', sign: 1 | -1) => {
    if (!moveOk) return;
    void printerControl({ type: 'jog', axis, distance: sign * distanceValue, feed: feedValue }, printer.id);
  };
  const current = status
    ? `Nozzle ${status.nozzleTemp !== null ? `${Math.round(status.nozzleTemp)} °C` : '—'}${
        status.nozzleTarget !== null ? ` → ${Math.round(status.nozzleTarget)} °C` : ''
      } · Bed ${status.bedTemp !== null ? `${Math.round(status.bedTemp)} °C` : '—'}${
        status.bedTarget !== null ? ` → ${Math.round(status.bedTarget)} °C` : ''
      }`
    : 'No status yet';

  return (
    <div className="printer-controls">
      <div className="muted small">{current}</div>
      {jobActive && (
        <div className="muted small">
          A print is active. Temperature, fan and speed can change; move, home, motors off, calibration and firmware are locked until the
          print ends or is cancelled. Emergency stop stays available.
        </div>
      )}
      <div className="print-actions">
        <label className="print-price">
          <span className="muted small">Nozzle °C</span>
          <input type="number" min={0} max={350} value={nozzle} onChange={(e) => setNozzle(e.target.value)} />
        </label>
        <button
          className="btn small"
          disabled={!Number.isFinite(nozzleValue)}
          onClick={() => void printerControl({ type: 'temperature', heater: 'nozzle', target: nozzleValue }, printer.id)}
        >
          Set nozzle
        </button>
        <label className="print-price">
          <span className="muted small">Bed °C</span>
          <input type="number" min={0} max={150} value={bed} onChange={(e) => setBed(e.target.value)} />
        </label>
        <button
          className="btn small"
          disabled={!Number.isFinite(bedValue)}
          onClick={() => void printerControl({ type: 'temperature', heater: 'bed', target: bedValue }, printer.id)}
        >
          Set bed
        </button>
      </div>
      <div className="print-actions">
        <label className="print-price">
          <span className="muted small">Fan %</span>
          <input type="number" min={0} max={100} value={fan} onChange={(e) => setFan(e.target.value)} />
        </label>
        <button
          className="btn small"
          disabled={!Number.isFinite(fanValue)}
          onClick={() => void printerControl({ type: 'fan', percent: fanValue }, printer.id)}
        >
          Set fan
        </button>
        <label className="print-price">
          <span className="muted small">Speed %</span>
          <input type="number" min={50} max={300} value={speed} onChange={(e) => setSpeed(e.target.value)} />
        </label>
        <button
          className="btn small"
          disabled={!Number.isFinite(speedValue)}
          onClick={() => void printerControl({ type: 'speed', percent: speedValue }, printer.id)}
        >
          Set speed
        </button>
      </div>
      <div className="print-actions">
        <label className="print-price">
          <span className="muted small">Move mm</span>
          <input type="number" min={0.1} max={100} step={1} value={distance} onChange={(e) => setDistance(e.target.value)} />
        </label>
        <label className="print-price">
          <span className="muted small">Feed mm/min</span>
          <input type="number" min={60} max={20000} step={100} value={feed} onChange={(e) => setFeed(e.target.value)} />
        </label>
        {(['x', 'y', 'z'] as const).map((axis) => (
          <span key={axis} className="jog-pair">
            <button
              className="btn small"
              disabled={!moveOk}
              title={blockTitle ?? `Move ${axis.toUpperCase()} minus`}
              onClick={() => jog(axis, -1)}
            >
              {axis.toUpperCase()}−
            </button>
            <button
              className="btn small"
              disabled={!moveOk}
              title={blockTitle ?? `Move ${axis.toUpperCase()} plus`}
              onClick={() => jog(axis, 1)}
            >
              {axis.toUpperCase()}+
            </button>
          </span>
        ))}
      </div>
      <div className="print-actions">
        <button
          className="btn small"
          disabled={jobActive}
          title={blockTitle}
          onClick={async () => {
            if (!(await ask({ title: 'Home all axes?', text: `Make sure the bed of ${printer.name} is clear.`, action: 'Home axes' })))
              return;
            void printerControl({ type: 'home' }, printer.id);
          }}
        >
          Home all axes
        </button>
        <button
          className="btn small"
          disabled={jobActive}
          title={blockTitle}
          onClick={async () => {
            if (
              !(await ask({
                title: 'Turn the motors off?',
                text: `The head and bed of ${printer.name} can then be moved by hand.`,
                action: 'Turn motors off',
              }))
            )
              return;
            void printerControl({ type: 'motors-off' }, printer.id);
          }}
        >
          Motors off
        </button>
      </div>
      <div className="print-actions">
        <select value={calibrate} onChange={(e) => setCalibrate(e.target.value as typeof calibrate)}>
          <option value="bed-mesh">Bed mesh / level</option>
          <option value="pid-nozzle">PID tune nozzle (210 °C)</option>
          <option value="pid-bed">PID tune bed (60 °C)</option>
        </select>
        <button
          className="btn small"
          disabled={jobActive}
          title={blockTitle}
          onClick={async () => {
            if (
              !(await ask({
                title: 'Run the calibration?',
                text: `Keep ${printer.name} clear and watch it while it moves.`,
                action: 'Run calibration',
              }))
            )
              return;
            void printerControl({ type: 'calibrate', target: calibrate }, printer.id);
          }}
        >
          Run calibration
        </button>
        <button
          className="btn small"
          disabled={jobActive}
          title={blockTitle}
          onClick={async () => {
            if (
              !(await ask({
                title: 'Restart the firmware?',
                text: `A running job on ${printer.name} stops.`,
                action: 'Restart firmware',
                danger: true,
              }))
            )
              return;
            void printerControl({ type: 'firmware-restart' }, printer.id);
          }}
        >
          Firmware restart
        </button>
      </div>
      <div className="print-actions estop-row">
        <button
          className="btn small danger"
          title="Stops the printer at once, without a question"
          onClick={() => void printerControl({ type: 'emergency-stop' }, printer.id)}
        >
          Emergency stop
        </button>
      </div>
    </div>
  );
}
