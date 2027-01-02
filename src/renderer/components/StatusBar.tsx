import { useStore } from '../store';
import { Icon } from '../icons';

/** Mouse and key help, and how many models there are. A notice takes its place while there is one. */
export function StatusBar({ onShortcuts, onPreferences }: { onShortcuts: () => void; onPreferences: () => void }) {
  const notice = useStore((s) => s.notice);
  const setNotice = useStore((s) => s.setNotice);
  const applyNoticeFix = useStore((s) => s.applyNoticeFix);
  const busy = useStore((s) => s.busy);
  const busyText = useStore((s) => s.busyText);
  const sliceProgress = useStore((s) => s.sliceProgress);
  const canCancelSlice = useStore((s) => s.canCancelSlice);
  const objects = useStore((s) => s.objects);
  const mode = useStore((s) => s.mode);
  const selectedId = useStore((s) => s.selectedId);
  const selectedCount = useStore((s) => s.selectedIds.length);
  const sketching = useStore((s) => !!s.cadDraft);
  if (notice) {
    const fix = notice.fix;
    return (
      <footer className={`statusbar notice ${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
        <span>{notice.text}</span>
        {fix && (
          <button
            type="button"
            className="btn small notice-fix"
            disabled={busy}
            onClick={() => void applyNoticeFix()}
            title={fix.slice || fix.sliceAll ? 'Fix this problem and slice again' : 'Fix this problem'}
          >
            {busy && busyText ? busyText : fix.label}
          </button>
        )}
        <button className="icon-btn" onClick={() => setNotice(null)} title="Close this message" aria-label="Close this message">
          <Icon name="close" />
        </button>
      </footer>
    );
  }
  if (busy) {
    const pct = sliceProgress && sliceProgress.fraction !== null ? Math.round(sliceProgress.fraction * 100) : null;
    return (
      <footer className="statusbar slicing" role="status" aria-live="polite">
        <span className="status-progress-label">{sliceProgress?.label || busyText || 'Slicing the plate…'}</span>
        {sliceProgress && (
          <span
            className={`status-progress-bar ${sliceProgress.fraction === null ? 'indeterminate' : ''}`}
            role="progressbar"
            aria-label="Slice progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct ?? undefined}
          >
            <span className="status-progress-fill" style={pct === null ? undefined : { width: `${Math.max(2, pct)}%` }} />
          </span>
        )}
        {pct !== null && <span className="status-progress-pct">{pct}%</span>}
        <span className="status-right">
          {canCancelSlice ? 'Esc: stop slicing' : `${objects.length} object${objects.length === 1 ? '' : 's'} on the plate`}
        </span>
      </footer>
    );
  }
  return (
    <footer className="statusbar">
      {sketching ? (
        <>
          <span>Drag the empty area: move the view</span>
          <span>Scroll: zoom</span>
          <span>Shift-click: pick more</span>
        </>
      ) : (
        <>
          <span>Left-drag: orbit</span>
          <span>Right-drag: pan</span>
          <span>Scroll: zoom</span>
          <span>Click: select</span>
          <span>Shift-click: add to selection</span>
          {mode === 'model' && selectedId && <span>Delete: remove</span>}
          {mode === 'model' && selectedId && <span>F: focus selection</span>}
        </>
      )}
      <span className="status-right">
        {selectedCount > 1 ? `${selectedCount} selected · ` : ''}
        {objects.length} object{objects.length === 1 ? '' : 's'} on the plate
      </span>
      <button className="seg-btn status-keys" onClick={onShortcuts} title="Show every keyboard shortcut (?)">
        Shortcuts
      </button>
      <button className="seg-btn status-keys" onClick={onPreferences} title="Window colors and drag speed">
        Preferences
      </button>
    </footer>
  );
}
