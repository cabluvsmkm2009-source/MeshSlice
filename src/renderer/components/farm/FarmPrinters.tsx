import { ask } from '../../ask';
import { CareList } from './CareList';
import { useStore } from '../../store';
import { PrinterControls } from '../PrinterControls';
import { KIND_LABEL } from '../PrinterExtras';
import { FailureNoteBox } from '../FailureNoteBox';
import { gramsLeft } from '../../../core/spools';
import type { PrinterConfig } from '../../../shared/api';
import { confirmedBedIds } from '../../../core/farmQueue';

const STATE_LABEL: Record<string, string> = {
  idle: 'Idle',
  printing: 'Printing',
  paused: 'Paused',
  error: 'Error',
  offline: 'Offline',
};

/** One card for each printer: what it does now, its alerts and its buttons. */
export function FarmPrinters() {
  const printers = useStore((s) => s.printers);
  const activePrinterId = useStore((s) => s.activePrinterId);
  const statuses = useStore((s) => s.printerStatuses);
  const alerts = useStore((s) => s.printAlerts);
  const setActivePrinter = useStore((s) => s.setActivePrinter);
  const refreshPrinterStatus = useStore((s) => s.refreshPrinterStatus);
  const printerAction = useStore((s) => s.printerAction);
  const bedClear = useStore((s) => s.bedClear);
  const setBedClear = useStore((s) => s.setBedClear);
  const clearing = useStore((s) => s.clearing);
  const sending = useStore((s) => s.sending);
  const spools = useStore((s) => s.spools);
  const clearBeds = new Set(confirmedBedIds(bedClear, Date.now()));
  const leftIn = (p: PrinterConfig) => gramsLeft(p, spools, statuses[p.id]);
  const spoolLine = (p: PrinterConfig) => {
    const left = leftIn(p);
    return left === null ? '' : `Filament: ${left.toFixed(0)} g left`;
  };
  return (
    <div className="print-section">
      <div className="print-section-head">
        <span className="print-section-title">Printers ({printers.length})</span>
        <button className="btn small" onClick={() => void refreshPrinterStatus()}>
          Refresh all
        </button>
      </div>
      {printers.length === 0 && <p className="muted small">No printers yet. Add one in the Print dialog.</p>}
      <div className="farm-grid">
        {printers.map((p) => {
          const st = statuses[p.id];
          const alert = alerts[p.id];
          const activeJob = st && (st.state === 'printing' || st.state === 'paused');
          return (
            <div key={p.id} className={`farm-card ${p.id === activePrinterId ? 'active' : ''}`}>
              <div className="farm-card-head">
                <strong>{p.name}</strong>
                <span className="muted small">{KIND_LABEL[p.kind]}</span>
              </div>
              <div className="print-status-line">
                <span className={`print-state ${st?.busy ? 'paused' : (st?.state ?? 'offline')}`}>
                  {st ? (st.busy ? 'Busy' : (STATE_LABEL[st.state] ?? st.state)) : 'Not checked'}
                </span>
                {st && activeJob && <span className="print-file">{st.fileName}</span>}
              </div>
              {st && activeJob && (
                <>
                  <div className="progress">
                    <div className="progress-fill" style={{ width: `${Math.max(0, Math.min(100, st.progress))}%` }} />
                  </div>
                  <div className="muted small">
                    {st.progress.toFixed(0)} % · Nozzle {st.nozzleTemp !== null ? `${Math.round(st.nozzleTemp)} °C` : '—'} · Bed{' '}
                    {st.bedTemp !== null ? `${Math.round(st.bedTemp)} °C` : '—'}
                  </div>
                </>
              )}
              {st?.state === 'offline' && st.error && <div className="print-result err">{st.error}</div>}
              {alert && <div className="print-result err">Built-in check: {alert}</div>}
              <FailureNoteBox printerId={p.id} />
              {sending[p.id] && <div className="muted small">Sending "{sending[p.id].fileName}"…</div>}
              {clearing[p.id] && (
                <div className="muted small">
                  {clearing[p.id].phase === 'cooling' ? 'Waiting for the bed to cool down before it clears itself.' : 'Clearing the bed.'}
                </div>
              )}
              {spoolLine(p) && <div className="muted small">{spoolLine(p)}</div>}
              <div className="print-actions">
                {p.id !== activePrinterId && (
                  <button className="btn small" onClick={() => setActivePrinter(p.id)}>
                    Make active
                  </button>
                )}
                {st?.state === 'idle' && !st.busy && !sending[p.id] && (
                  <button
                    className="btn small"
                    title={
                      clearBeds.has(p.id)
                        ? 'The next queued job can start on this printer. Click to take this back.'
                        : 'Click after you removed the last print. It lets one queued job start on this printer.'
                    }
                    onClick={() => setBedClear(p.id, !clearBeds.has(p.id))}
                  >
                    {clearBeds.has(p.id) ? '✓ Bed confirmed clear' : 'Bed is clear'}
                  </button>
                )}
                {activeJob && st?.state === 'printing' && (
                  <button className="btn small" onClick={() => void printerAction('pause', p.id)}>
                    Pause
                  </button>
                )}
                {st?.state === 'paused' && (
                  <button className="btn small" onClick={() => void printerAction('resume', p.id)}>
                    Resume
                  </button>
                )}
                {activeJob && (
                  <button
                    className="btn small danger"
                    onClick={async () => {
                      if (
                        await ask({
                          title: 'Stop the print?',
                          text: `The print on ${p.name} ends. This cannot be undone.`,
                          action: 'Stop print',
                          danger: true,
                        })
                      ) {
                        void printerAction('cancel', p.id);
                      }
                    }}
                  >
                    Cancel
                  </button>
                )}
              </div>
              <CareList printer={p} />
              <details className="controls">
                <summary className="small">Controls</summary>
                <PrinterControls printer={p} />
              </details>
            </div>
          );
        })}
      </div>
    </div>
  );
}
