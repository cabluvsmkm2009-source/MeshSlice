import { ask } from '../../ask';
import type { LibraryFile } from '../../../shared/api';
import { confirmStart } from '../../confirm-start';
import { useStore } from '../../store';

/** Every sent file, to send it again or delete it. */
export function FarmLibrary() {
  const printers = useStore((s) => s.printers);
  const activePrinterId = useStore((s) => s.activePrinterId);
  const queue = useStore((s) => s.printQueue);
  const library = useStore((s) => s.printLibrary);
  const busy = useStore((s) => s.busy);
  const sending = useStore((s) => s.sending);
  const loadLibrary = useStore((s) => s.loadLibrary);
  const sendLibraryFile = useStore((s) => s.sendLibraryFile);
  const deleteLibraryFile = useStore((s) => s.deleteLibraryFile);
  const printer = printers.find((p) => p.id === activePrinterId) ?? printers[0];
  const onSend = async (file: LibraryFile) => {
    if (printer && (await confirmStart(printer, file.name))) await sendLibraryFile(file.id, printer.id);
  };
  const queuedFileIds = new Set(queue.map((q) => q.fileId));
  return (
    <div className="print-section">
      <div className="print-section-head">
        <span className="print-section-title">G-code library ({library.length})</span>
        <button className="btn small" onClick={() => void loadLibrary()}>
          Refresh
        </button>
      </div>
      <p className="muted small">
        Every G-code sent from MeshSlice Studio is saved in the app data folder. Library files stay on this computer and can be sent again
        or used to retry a history job.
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
              <button className="btn small" disabled={busy || !printer || !!sending[printer.id]} onClick={() => void onSend(f)}>
                Send
              </button>
              <button
                className="btn small"
                disabled={queuedFileIds.has(f.id)}
                title={queuedFileIds.has(f.id) ? 'Remove the queued job before deleting this file.' : undefined}
                onClick={async () => {
                  if (
                    !(await ask({
                      title: 'Delete the file?',
                      text: `"${f.name}" leaves the print library, and a print of it cannot be repeated from the history.`,
                      action: 'Delete file',
                      danger: true,
                    }))
                  )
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
  );
}
