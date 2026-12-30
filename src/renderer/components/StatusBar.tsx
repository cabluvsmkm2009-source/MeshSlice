import { useStore } from '../store';
import { THEMES, type Theme } from '../theme';

/** Mouse and key help, how many models there are, and the colors. A notice takes its place while there is one. */
export function StatusBar({ onShortcuts }: { onShortcuts: () => void }) {
  const notice = useStore((s) => s.notice);
  const setNotice = useStore((s) => s.setNotice);
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const objects = useStore((s) => s.objects);
  const mode = useStore((s) => s.mode);
  const selectedId = useStore((s) => s.selectedId);
  const selectedCount = useStore((s) => s.selectedIds.length);
  const sketching = useStore((s) => !!s.cadDraft);
  if (notice) {
    return (
      <footer className={`statusbar notice ${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
        <span>{notice.text}</span>
        <button className="icon-btn" onClick={() => setNotice(null)} title="Close this message" aria-label="Close this message">
          ✕
        </button>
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
      <select
        className="recent-select theme-select"
        aria-label="Window colors"
        title="Window colors"
        value={theme}
        onChange={(e) => setTheme(e.target.value as Theme)}
      >
        {THEMES.map((t) => (
          <option key={t.id} value={t.id}>
            {t.label}
          </option>
        ))}
      </select>
    </footer>
  );
}
