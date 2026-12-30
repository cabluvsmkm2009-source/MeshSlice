import { useStore } from '../store';

/** What the camera check says about the running print of one printer. */
export function FailureNoteBox({ printerId }: { printerId: string }) {
  const note = useStore((s) => s.failureNotes[printerId]);
  const paused = useStore((s) => s.printerStatuses[printerId]?.state === 'paused');
  const resume = useStore((s) => s.resumeIgnoringFailure);
  if (!note) return null;
  if (note.tone === 'ok') return <div className="muted small">{note.text}</div>;
  return (
    <div className="print-result err">
      {note.text}
      {note.frame && <img className="webcam-shot" src={note.frame} alt="The possible failure, seen by the camera" />}
      {note.tone === 'fail' && paused && (
        <div className="print-actions">
          <button className="btn small" onClick={() => void resume(printerId)}>
            The print is fine, resume it
          </button>
          <span className="small">This turns the camera check off for this print.</span>
        </div>
      )}
    </div>
  );
}
