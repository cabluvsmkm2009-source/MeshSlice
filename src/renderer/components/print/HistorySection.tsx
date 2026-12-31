// Earlier prints in the Print window.
import { formatDuration } from '../../../core/printInfo';
import { printJobStats } from '../../../core/printStats';
import type { PrintJob } from '../../../shared/print';
import { ask } from '../../ask';
import { confirmStart } from '../../confirm-start';
import { useStore } from '../../store';

const JOB_LABEL: Record<PrintJob['state'], string> = {
  printing: 'Printing',
  completed: 'Finished',
  cancelled: 'Stopped',
  error: 'Error',
};

export function HistorySection() {
  const filamentPricePerKg = useStore((s) => s.filamentPricePerKg);
  const setFilamentPricePerKg = useStore((s) => s.setFilamentPricePerKg);
  const printHistory = useStore((s) => s.printHistory);
  const clearPrintHistory = useStore((s) => s.clearPrintHistory);
  const retryPrint = useStore((s) => s.retryPrint);
  const busy = useStore((s) => s.busy);
  const sending = useStore((s) => s.sending);
  const historyStats = printJobStats(printHistory);
  const printers = useStore((s) => s.printers);
  const onRetry = async (job: PrintJob) => {
    const printer = printers.find((p) => p.id === job.printerId);
    // Without the printer the store explains what to do, and sends nothing.
    if (!printer || (await confirmStart(printer, job.fileName))) await retryPrint(job.id);
  };
  const onClear = async () => {
    if (
      await ask({
        title: 'Clear the history?',
        text: `${printHistory.length === 1 ? 'The job and its numbers are' : `All ${printHistory.length} jobs and their numbers are`} removed. This cannot be undone.`,
        action: 'Clear history',
        danger: true,
      })
    )
      clearPrintHistory();
  };

  return (
    <div className="print-section">
      <div className="print-section-head">
        <span className="print-section-title">History</span>
        <label className="print-price">
          <span className="muted small">Filament</span>
          <input
            type="number"
            min={0}
            step={1}
            value={filamentPricePerKg}
            title="Filament price per kilogram"
            onChange={(e) => {
              if (e.target.value.trim() === '') return;
              const v = Number(e.target.value);
              if (Number.isFinite(v)) setFilamentPricePerKg(v);
            }}
          />
          <span className="muted small">per kg</span>
        </label>
        {printHistory.length > 0 && (
          <button className="btn small" onClick={() => void onClear()}>
            Clear
          </button>
        )}
      </div>
      {printHistory.length > 0 && (
        <p className="muted small">
          {historyStats.successRate !== null ? `Success ${Math.round(historyStats.successRate * 100)} % · ` : ''}
          {historyStats.completed} finished, {historyStats.error} failed, {historyStats.cancelled} stopped
          {historyStats.grams !== null ? ` · ${historyStats.grams.toFixed(1)} g` : ''}
          {historyStats.cost !== null ? ` · $${historyStats.cost.toFixed(2)}` : ''}
          {historyStats.timeSec > 0 ? ` · ${formatDuration(historyStats.timeSec)}` : ''}
        </p>
      )}
      {printHistory.length === 0 ? (
        <p className="muted small">No prints yet. The newest 200 jobs stay here.</p>
      ) : (
        <div className="history-list">
          {printHistory.map((j) => (
            <div key={j.id} className="history-row job-row">
              <span className={`history-state ${j.state}`}>{JOB_LABEL[j.state]}</span>
              <span className="history-name" title={j.fileName}>
                {j.fileName}
              </span>
              <span
                className="muted small"
                title={`${j.printerName}${j.spoolDeducted && j.spoolId ? ` · Spoolman spool #${j.spoolId}` : ''}`}
              >
                {j.printerName}
                {j.spoolDeducted && j.spoolId ? ` · Spoolman #${j.spoolId}` : ''}
              </span>
              <span className="muted small">{new Date(j.startedAt).toLocaleString()}</span>
              <span className="muted small">
                {j.grams !== null ? `${(j.usedGrams ?? j.grams).toFixed(1)} g` : '—'}
                {j.cost !== null ? ` · $${j.cost.toFixed(2)}` : ''}
              </span>
              {j.fileId ? (
                <button className="btn small" disabled={busy || !!sending[j.printerId]} onClick={() => void onRetry(j)}>
                  Retry
                </button>
              ) : (
                <span className="muted small">No saved G-code</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
