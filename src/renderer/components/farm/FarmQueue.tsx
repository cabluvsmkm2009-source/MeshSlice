// The shared print queue in the Print farm window.
import { ask } from '../../ask';
import { useState } from 'react';
import { useStore } from '../../store';
import { gramsLeft } from '../../../core/spools';
import type { QueueJob } from '../../../shared/print';
import type { PrinterConfig } from '../../../shared/api';
import { confirmedBedIds, queueWaitReason } from '../../../core/farmQueue';
import { queueStartTarget } from '../../store-queue';

/** Queued jobs, why they wait, and the switch to start them automatically. */
export function FarmQueue() {
  const printers = useStore((s) => s.printers);
  const statuses = useStore((s) => s.printerStatuses);
  const queue = useStore((s) => s.printQueue);
  const autoDispatch = useStore((s) => s.autoDispatch);
  const gcode = useStore((s) => s.gcode);
  const busy = useStore((s) => s.busy);
  const projectName = useStore((s) => s.projectName);
  const activePlateName = useStore((s) => s.activePlateName);
  const enqueueCurrent = useStore((s) => s.enqueueCurrent);
  const removeQueueJob = useStore((s) => s.removeQueueJob);
  const clearQueue = useStore((s) => s.clearQueue);
  const dispatchQueueJob = useStore((s) => s.dispatchQueueJob);
  const setAutoDispatch = useStore((s) => s.setAutoDispatch);
  const spools = useStore((s) => s.spools);
  const [target, setTarget] = useState('');
  /** Start one queued job. Ask about the bed first, unless it is already confirmed. */
  const startNow = async (job: QueueJob) => {
    const st = useStore.getState();
    const { printer } = queueStartTarget(st, job);
    if (!printer || confirmedBedIds(st.bedClear, Date.now()).includes(printer.id)) {
      void dispatchQueueJob(job.id);
      return;
    }
    if (
      await ask({
        title: 'Is the bed clear?',
        text: `"${job.fileName}" starts on ${printer.name} now.`,
        action: 'Bed is clear, start print',
      })
    ) {
      void dispatchQueueJob(job.id, printer.id);
    }
  };
  const onClear = async () => {
    if (
      await ask({
        title: 'Clear the queue?',
        text: `${queue.length === 1 ? 'The waiting job is' : `All ${queue.length} waiting jobs are`} removed. This cannot be undone. The files stay in the G-code library.`,
        action: 'Clear queue',
        danger: true,
      })
    )
      clearQueue();
  };
  const leftIn = (p: PrinterConfig) => gramsLeft(p, spools, statuses[p.id]);
  return (
    <div className="print-section">
      <div className="print-section-head">
        <span className="print-section-title">Queue ({queue.length})</span>
        {queue.length > 0 && (
          <button className="btn small" onClick={() => void onClear()}>
            Clear queue
          </button>
        )}
      </div>
      <p className="muted small">
        Queue jobs wait in the local print library. Auto-start sends a job only when its target printer (or any printer of the right model,
        when no target is picked) is idle and you clicked Bed is clear on that printer. Each click allows one job. A printer with automatic
        bed clearing confirms its own bed after a finished print.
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
          <input type="checkbox" checked={autoDispatch} onChange={(e) => setAutoDispatch(e.target.checked)} /> Start queued jobs when a
          printer is idle and its bed is confirmed clear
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
              {queueWaitReason(q, printers, leftIn) && <span className="small queue-reason">{queueWaitReason(q, printers, leftIn)}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
