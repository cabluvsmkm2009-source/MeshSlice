import { useStore } from '../store';

/** Mouse and key help, and how many models there are. */
export function StatusBar() {
  const objects = useStore((s) => s.objects);
  const mode = useStore((s) => s.mode);
  const selectedId = useStore((s) => s.selectedId);
  const selectedCount = useStore((s) => s.selectedIds.length);
  const sketching = useStore((s) => !!s.cadDraft);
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
    </footer>
  );
}
