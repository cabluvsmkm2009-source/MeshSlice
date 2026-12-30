import { useEffect, useState } from 'react';
import { useStore } from '../store';
import { PrinterControls } from './PrinterControls';
import { printJobStats } from '../../core/printStats';
import { formatDuration } from '../../core/printInfo';
import { KIND_LABEL } from './PrinterExtras';
import { FailureNoteBox } from './FailureNoteBox';
import { PhonePanel } from './PhonePanel';
import { gramsLeft } from '../../core/spools';
import type { QueueJob } from '../../shared/print';
import type { PrinterConfig } from '../../shared/api';
import { confirmedBedIds, queueWaitReason } from '../../core/farmQueue';
import { queueStartTarget } from '../store-queue';

const STATE_LABEL: Record<string, string> = {
  idle: 'Idle',
  printing: 'Printing',
  paused: 'Paused',
  error: 'Error',
  offline: 'Offline',
};

/** Print farm view: every printer, the shared queue, the G-code library and built-in checks. */
export function FarmDialog({ onClose }: { onClose: () => void }) {
  const printers = useStore((s) => s.printers);
  const activePrinterId = useStore((s) => s.activePrinterId);
  const statuses = useStore((s) => s.printerStatuses);
  const alerts = useStore((s) => s.printAlerts);
  const queue = useStore((s) => s.printQueue);
  const autoDispatch = useStore((s) => s.autoDispatch);
  const library = useStore((s) => s.printLibrary);
  const history = useStore((s) => s.printHistory);
  const gcode = useStore((s) => s.gcode);
  const busy = useStore((s) => s.busy);
  const projectName = useStore((s) => s.projectName);
  const activePlateName = useStore((s) => s.activePlateName);

  const setActivePrinter = useStore((s) => s.setActivePrinter);
  const refreshPrinterStatus = useStore((s) => s.refreshPrinterStatus);
  const printerAction = useStore((s) => s.printerAction);
  const enqueueCurrent = useStore((s) => s.enqueueCurrent);
  const removeQueueJob = useStore((s) => s.removeQueueJob);
  const clearQueue = useStore((s) => s.clearQueue);
  const dispatchQueueJob = useStore((s) => s.dispatchQueueJob);
  const setAutoDispatch = useStore((s) => s.setAutoDispatch);
  const bedClear = useStore((s) => s.bedClear);
  const setBedClear = useStore((s) => s.setBedClear);
  const clearing = useStore((s) => s.clearing);
  const spools = useStore((s) => s.spools);
  const loadLibrary = useStore((s) => s.loadLibrary);
  const sendLibraryFile = useStore((s) => s.sendLibraryFile);
  const deleteLibraryFile = useStore((s) => s.deleteLibraryFile);

  const [target, setTarget] = useState('');
  const stats = printJobStats(history);
  const clearBeds = new Set(confirmedBedIds(bedClear, Date.now()));

  /** Start one queued job. Ask about the bed first, unless it is already confirmed. */
  const startNow = (job: QueueJob) => {
    const st = useStore.getState();
    const { printer } = queueStartTarget(st, job);
    if (!printer || confirmedBedIds(st.bedClear, Date.now()).includes(printer.id)) {
      void dispatchQueueJob(job.id);
      return;
    }
    if (window.confirm(`Is the bed of ${printer.name} clear? "${job.fileName}" starts there now.`)) {
      void dispatchQueueJob(job.id, printer.id);
    }
  };
  const leftIn = (p: PrinterConfig) => gramsLeft(p, spools, statuses[p.id]);
  const spoolLine = (p: PrinterConfig) => {
    const left = leftIn(p);
    return left === null ? '' : `Filament: ${left.toFixed(0)} g left`;
  };
  const queuedFileIds = new Set(queue.map((q) => q.fileId));

  useEffect(() => {
    void loadLibrary();
    void refreshPrinterStatus();
  }, [loadLibrary, refreshPrinterStatus]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card print-modal farm-modal" role="dialog" aria-label="Print farm">
        <div className="modal-head">
          <div className="modal-title">Print farm</div>
          <button className="icon-btn" onClick={onClose} title="Close">
            ✕
          </button>
        </div>
        <div className="modal-body">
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
                    {clearing[p.id] && (
                      <div className="muted small">
                        {clearing[p.id].phase === 'cooling'
                          ? 'Waiting for the bed to cool down before it clears itself.'
                          : 'Clearing the bed.'}
                      </div>
                    )}
                    {spoolLine(p) && <div className="muted small">{spoolLine(p)}</div>}
                    <div className="print-actions">
                      {p.id !== activePrinterId && (
                        <button className="btn small" onClick={() => setActivePrinter(p.id)}>
                          Make active
                        </button>
                      )}
                      {st?.state === 'idle' && !st.busy && (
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
                          onClick={() => {
                            if (window.confirm(`Stop the print on ${p.name}? This cannot be undone.`)) {
                              void printerAction('cancel', p.id);
                            }
                          }}
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                    <details>
                      <summary className="small">Controls</summary>
                      <PrinterControls printer={p} />
                    </details>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="print-section">
            <div className="print-section-head">
              <span className="print-section-title">Queue ({queue.length})</span>
              {queue.length > 0 && (
                <button className="btn small" onClick={clearQueue}>
                  Clear queue
                </button>
              )}
            </div>
            <p className="muted small">
              Queue jobs wait in the local print library. Auto-start sends a job only when its target printer (or any printer of the right
              model, when no target is picked) is idle and you clicked Bed is clear on that printer. Each click allows one job. A printer
              with automatic bed clearing confirms its own bed after a finished print.
            </p>
            <div className="print-actions">
              <select value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="">Any idle printer</option>
                {printers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <button className="btn small" disabled={!gcode || busy} onClick={() => void enqueueCurrent(target)}>
                Add current plate ({projectName.replace(/\.meshslice$/i, '')}-{activePlateName})
              </button>
              <label className="small">
                <input type="checkbox" checked={autoDispatch} onChange={(e) => setAutoDispatch(e.target.checked)} /> Start queued jobs when
                a printer is idle and its bed is confirmed clear
              </label>
            </div>
            {queue.length === 0 ? (
              <p className="muted small">The queue is empty. Slice a plate and add it here.</p>
            ) : (
              <div className="history-list">
                {queue.map((q, i) => (
                  <div key={q.id} className="history-row queue-row">
                    <span className="muted small">{i + 1}</span>
                    <span className="history-name" title={q.madeFor ? `${q.fileName}, sliced for ${q.madeFor}` : q.fileName}>
                      {q.fileName}
                    </span>
                    <span className="muted small">
                      {q.printerId ? (printers.find((p) => p.id === q.printerId)?.name ?? 'Missing printer') : 'Any idle printer'}
                    </span>
                    <span className="muted small queue-meta" title={q.error || undefined}>
                      {q.grams !== null ? `${q.grams.toFixed(1)} g` : '—'}
                      {q.error ? ` · ${q.error}` : ''}
                    </span>
                    <button className="btn small" onClick={() => startNow(q)}>
                      Start now
                    </button>
                    <button className="btn small" onClick={() => removeQueueJob(q.id)}>
                      Remove
                    </button>
                    {queueWaitReason(q, printers, leftIn) && (
                      <span className="small queue-reason">{queueWaitReason(q, printers, leftIn)}</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <PhonePanel />

          <div className="print-section">
            <div className="print-section-head">
              <span className="print-section-title">G-code library ({library.length})</span>
              <button className="btn small" onClick={() => void loadLibrary()}>
                Refresh
              </button>
            </div>
            <p className="muted small">
              Every G-code sent from MeshSlice Studio is saved in the app data folder. Library files stay on this computer and can be sent
              again or used to retry a history job.
            </p>
            {library.length === 0 ? (
              <p className="muted small">No saved G-code yet. Send or queue a sliced plate once.</p>
            ) : (
              <div className="history-list">
                {library.map((f) => (
                  <div key={f.id} className="history-row library-row">
                    <span className="history-name" title={f.name}>
                      {f.name}
                    </span>
                    <span className="muted small">{new Date(f.savedAt).toLocaleString()}</span>
                    <span className="muted small">
                      {(f.size / 1024).toFixed(0)} kB · {f.grams !== null ? `${f.grams.toFixed(1)} g` : '—'} ·{' '}
                      {f.cost !== null ? `$${f.cost.toFixed(2)}` : '—'}
                    </span>
                    <button
                      className="btn small"
                      disabled={busy || printers.length === 0}
                      onClick={() => void sendLibraryFile(f.id, activePrinterId || printers[0]?.id)}
                    >
                      Send
                    </button>
                    <button
                      className="btn small"
                      disabled={queuedFileIds.has(f.id)}
                      title={queuedFileIds.has(f.id) ? 'Remove the queued job before deleting this file.' : undefined}
                      onClick={() => {
                        if (!window.confirm(`Delete "${f.name}" from the print library? History retry for this file will stop working.`))
                          return;
                        void deleteLibraryFile(f.id);
                      }}
                    >
                      Delete
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="print-section">
            <div className="print-section-head">
              <span className="print-section-title">Statistics</span>
            </div>
            <div className="print-grid farm-stats">
              <div>
                <span className="muted">Success rate</span>
                <span>{stats.successRate !== null ? `${Math.round(stats.successRate * 100)} %` : '—'}</span>
              </div>
              <div>
                <span className="muted">Finished / failed / stopped</span>
                <span>
                  {stats.completed} / {stats.error} / {stats.cancelled}
                </span>
              </div>
              <div>
                <span className="muted">Filament</span>
                <span>{stats.grams !== null ? `${stats.grams.toFixed(1)} g` : '—'}</span>
              </div>
              <div>
                <span className="muted">Cost</span>
                <span>{stats.cost !== null ? `$${stats.cost.toFixed(2)}` : '—'}</span>
              </div>
              <div>
                <span className="muted">Print time</span>
                <span>{formatDuration(stats.timeSec)}</span>
              </div>
            </div>
            {stats.byPrinter.length > 0 && (
              <p className="muted small">
                {stats.byPrinter.map((p) => `${p.printerName}: ${p.completed}/${p.total} finished`).join(' · ')}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
