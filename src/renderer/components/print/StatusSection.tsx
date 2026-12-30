// What the printer in the Print window does now, with Obico and Spoolman when they are linked.
import { formatDuration } from '../../../core/printInfo';
import type { PrinterConfig } from '../../../shared/api';
import { useStore } from '../../store';
import { FailureNoteBox } from '../FailureNoteBox';

const STATE_LABEL: Record<string, string> = {
  idle: 'Idle',
  printing: 'Printing',
  paused: 'Paused',
  error: 'Error',
  offline: 'Offline',
};

function ObicoBox() {
  const obico = useStore((s) => s.printStatus?.obico);
  const obicoAction = useStore((s) => s.obicoAction);
  if (!obico) return null;
  return (
    <div className="obico-box">
      {obico.error ? (
        <div className="print-result err">{obico.error}</div>
      ) : (
        <>
          {obico.alerted && (
            <div className="print-result err">
              Obico detected a possible print failure. Look at the webcam and the print before you go on.
            </div>
          )}
          {obico.pausedByObico && <div className="print-result err">Obico paused this print because it detected a possible failure.</div>}
          <div className="print-grid">
            <div>
              <span className="muted">Obico</span>
              <span>
                {obico.watching
                  ? 'Watching the print'
                  : obico.muted
                    ? 'Alerts muted for this print'
                    : obico.notWatchingReason || (obico.printing ? 'Not watching' : 'No active print')}
              </span>
            </div>
            {obico.printing && obico.risk !== null && (
              <div>
                <span className="muted">Failure risk</span>
                <span>{Math.round(obico.risk * 100)} %</span>
              </div>
            )}
            <div>
              <span className="muted">Obico plugin</span>
              <span>{obico.agentConnected ? 'Connected' : 'Not connected'}</span>
            </div>
          </div>
          {obico.printing && obico.agentConnected && (obico.alerted || !obico.muted) && (
            <div className="print-actions">
              {obico.alerted && (
                <button className="btn" onClick={() => void obicoAction('acknowledge')}>
                  Acknowledge alert
                </button>
              )}
              {!obico.muted && (
                <button className="btn" onClick={() => void obicoAction('mute')}>
                  Mute alerts for this print
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function SpoolmanBox() {
  const spoolman = useStore((s) => s.printStatus?.spoolman);
  const spoolmanUse = useStore((s) => s.spoolmanUse);
  if (!spoolman) return null;

  const onUseFilament = () => {
    const text = window.prompt('How many grams of filament did you use from this spool?', '');
    if (text === null || text.trim() === '') return;
    void spoolmanUse(Number(text.trim().replace(',', '.')));
  };

  return (
    <div className="spoolman-box">
      {spoolman.error ? (
        <div className="print-result err">{spoolman.error}</div>
      ) : (
        <div className="spoolman-line">
          <span className="muted">Spoolman</span>
          {spoolman.colorHex && (
            <span className="spool-dot" style={{ background: `#${spoolman.colorHex}` }} title={`#${spoolman.colorHex}`} />
          )}
          <span>
            #{spoolman.spoolId} · {spoolman.name}
          </span>
          <span className="muted small">
            {spoolman.remainingWeight !== null ? `${spoolman.remainingWeight.toFixed(1)} g left` : 'Weight unknown'}
          </span>
          <button className="btn small" onClick={onUseFilament} title="Subtract filament you used from the linked Spoolman spool">
            Use filament…
          </button>
        </div>
      )}
    </div>
  );
}

export function StatusSection({ printer }: { printer: PrinterConfig }) {
  const st = useStore((s) => s.printStatus);
  const activeAlert = useStore((s) => s.printAlerts[printer.id]);
  const refreshPrinterStatus = useStore((s) => s.refreshPrinterStatus);
  const printerAction = useStore((s) => s.printerAction);
  const onCancelJob = () => {
    if (!window.confirm('Stop the print on the printer? This cannot be undone.')) return;
    void printerAction('cancel');
  };

  const jobActive = !!st && (st.state === 'printing' || st.state === 'paused');

  return (
    <div className="print-section">
      <div className="print-section-head">
        <span className="print-section-title">Status · {printer.name}</span>
        <button className="btn small" onClick={() => void refreshPrinterStatus()}>
          Refresh
        </button>
      </div>
      {!st && <p className="muted small">Checking the printer…</p>}
      {st && (
        <>
          <div className="print-status-line">
            <span className={`print-state ${st.state}`}>
              {st.obico?.pausedByObico && st.state === 'paused'
                ? 'Paused by Obico'
                : st.busy
                  ? 'Busy'
                  : (STATE_LABEL[st.state] ?? st.state)}
            </span>
            {st.stateText && <span className="muted small">{st.stateText}</span>}
            {st.fileName && <span className="print-file">{st.fileName}</span>}
          </div>
          {st.state === 'offline' && st.error && <div className="print-result err">{st.error}</div>}
          {activeAlert && <div className="print-result err">Built-in check: {activeAlert}</div>}
          <FailureNoteBox printerId={printer.id} />
          {jobActive && (
            <div className="progress">
              <div className="progress-fill" style={{ width: `${Math.max(0, Math.min(100, st.progress))}%` }} />
            </div>
          )}
          {st.state !== 'offline' && (
            <div className="print-grid">
              <div>
                <span className="muted">Progress</span>
                <span>{jobActive ? `${st.progress.toFixed(0)} %` : '—'}</span>
              </div>
              {st.layer !== null && (
                <div>
                  <span className="muted">Layer</span>
                  <span>
                    {st.layer}
                    {st.layers ? ` / ${st.layers}` : ''}
                  </span>
                </div>
              )}
              <div>
                <span className="muted">Nozzle</span>
                <span>
                  {st.nozzleTemp !== null ? `${Math.round(st.nozzleTemp)} °C` : '—'}
                  {st.nozzleTarget !== null ? ` → ${Math.round(st.nozzleTarget)} °C` : ''}
                </span>
              </div>
              <div>
                <span className="muted">Bed</span>
                <span>
                  {st.bedTemp !== null ? `${Math.round(st.bedTemp)} °C` : '—'}
                  {st.bedTarget !== null ? ` → ${Math.round(st.bedTarget)} °C` : ''}
                </span>
              </div>
              <div>
                <span className="muted">Elapsed</span>
                <span>{formatDuration(st.timeElapsed)}</span>
              </div>
              <div>
                <span className="muted">Remaining</span>
                <span>{formatDuration(st.timeRemaining)}</span>
              </div>
            </div>
          )}
          {jobActive && (
            <div className="print-actions">
              {st.state === 'printing' && (
                <button className="btn" onClick={() => void printerAction('pause')}>
                  Pause
                </button>
              )}
              {st.state === 'paused' && (
                <button className="btn" onClick={() => void printerAction('resume')}>
                  Resume
                </button>
              )}
              <button className="btn danger" onClick={onCancelJob}>
                Cancel print
              </button>
            </div>
          )}
          <ObicoBox />
          <SpoolmanBox />
        </>
      )}
    </div>
  );
}
