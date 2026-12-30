import { useStore } from '../../store';
import { printJobStats } from '../../../core/printStats';
import { formatDuration } from '../../../core/printInfo';

/** Success rate, filament, cost and time of all prints. */
export function FarmStats() {
  const history = useStore((s) => s.printHistory);
  const stats = printJobStats(history);
  return (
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
        <p className="muted small">{stats.byPrinter.map((p) => `${p.printerName}: ${p.completed}/${p.total} finished`).join(' · ')}</p>
      )}
    </div>
  );
}
