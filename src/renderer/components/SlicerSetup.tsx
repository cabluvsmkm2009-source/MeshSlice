import { useEffect } from 'react';
import { useStore } from '../store';
import { SlicerDownload } from './right-panel/controls';
import { OrcaProfilePicker } from './OrcaProfiles';

/** First-time window: get OrcaSlicer, then choose a printer. */
export function SlicerSetup() {
  const open = useStore((s) => s.setupOpen);
  const recovery = useStore((s) => s.recovery);
  const engine = useStore((s) => s.settings.engine);
  const program = useStore((s) => s.detectedSlicers.find((d) => d.engine === 'orca'));
  const machine = useStore((s) => s.settings.orcaMachine);
  const busy = useStore((s) => s.busy);
  const finish = useStore((s) => s.finishSetup);
  const refresh = useStore((s) => s.loadSlicerDownloads);

  useEffect(() => {
    if (!open || recovery) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !useStore.getState().busy) finish();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, recovery, finish]);

  if (!open || recovery) return null;
  return (
    <div className="modal-overlay">
      <div className="modal-card narrow" role="dialog" aria-label="Set up slicing">
        <div className="modal-head">
          <div className="modal-title">Set up slicing</div>
          <button className="icon-btn" onClick={() => finish()} disabled={busy} title="Close">
            ✕
          </button>
        </div>
        <div className="modal-body">
          <p className="small">
            MeshSlice Studio uses OrcaSlicer to slice your prints. You stay in this window: OrcaSlicer works in the background.
          </p>
          <section className="print-section">
            <strong>{program ? '✓ ' : ''}1. Get OrcaSlicer</strong>
            {program ? (
              <p className="muted small">{program.label} is ready.</p>
            ) : (
              <>
                <SlicerDownload engine="orca" busy={busy} />
                <button className="btn" onClick={() => void refresh()} disabled={busy}>
                  I installed it myself: look again
                </button>
              </>
            )}
          </section>
          <section className="print-section">
            <strong>{machine ? '✓ ' : ''}2. Choose your printer</strong>
            <p className="muted small">
              This loads OrcaSlicer's own printer, quality and filament settings. You need internet the first time.
            </p>
            <OrcaProfilePicker />
          </section>
          <div className="print-actions">
            <button className="btn primary" onClick={() => finish('orca')} disabled={busy || !program}>
              {machine ? 'Use OrcaSlicer' : 'Use OrcaSlicer without a printer profile'}
            </button>
            <button className="btn" onClick={() => finish('builtin')} disabled={busy}>
              {engine === 'builtin' ? 'Keep the built-in slicer' : 'Use the built-in slicer'}
            </button>
          </div>
          <p className="muted small">You can change this later under Slicing engine.</p>
        </div>
      </div>
    </div>
  );
}
