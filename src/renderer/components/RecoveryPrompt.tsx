import { useStore } from '../store';
import { recoveryTimeText } from '../../shared/recovery';

/** Prompt shown at start when unsaved work from an unexpected close was found. */
export function RecoveryPrompt() {
  const recovery = useStore((s) => s.recovery);
  const recoverUnsaved = useStore((s) => s.recoverUnsaved);
  const discardRecovery = useStore((s) => s.discardRecovery);
  if (!recovery) return null;
  const when = recoveryTimeText(recovery.savedAt);
  return (
    <div className="modal-overlay">
      <div className="modal-card narrow" role="dialog" aria-label="Recover unsaved work">
        <div className="modal-head">
          <div className="modal-title">Recover unsaved work?</div>
        </div>
        <div className="modal-body">
          <p className="recovery-text">
            {when
              ? `MeshSlice Studio closed before your last save. Unsaved work was found from ${when}.`
              : 'MeshSlice Studio closed before your last save. Unsaved work was found from an earlier session.'}
          </p>
          <div className="print-grid">
            <div>
              <span className="muted">Project</span>
              <span>{recovery.projectName}</span>
            </div>
            <div>
              <span className="muted">Objects</span>
              <span>{recovery.objectCount}</span>
            </div>
          </div>
          <div className="print-actions">
            <button className="btn primary" onClick={() => void recoverUnsaved()}>
              Recover work
            </button>
            <button className="btn" onClick={() => void discardRecovery()}>
              Discard
            </button>
          </div>
          <p className="muted small">
            Recovered work stays unsaved until you save the project. If you discard it, it cannot be restored.
          </p>
        </div>
      </div>
    </div>
  );
}
