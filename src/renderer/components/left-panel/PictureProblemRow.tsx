import { useEffect, useState } from 'react';
import type { FailureModelInfo, PictureProblem, PrintOutcome } from '../../../shared/api';
import { useStore } from '../../store';

/** What the picture shows, as the person or the image model says. 'other' means none of the known problems. */
export type Seen = PictureProblem | 'other';

const NAMES: Record<Seen, string> = {
  spaghetti: 'Loose filament',
  thin: 'Gaps or thin lines',
  other: 'Something else',
};

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Read the camera picture of a failed print and let the person correct the answer. */
export function PictureProblemRow({ outcome, seen, onSeen }: { outcome: PrintOutcome; seen: Seen | null; onSeen: (s: Seen) => void }) {
  const setNotice = useStore((s) => s.setNotice);
  const [model, setModel] = useState<FailureModelInfo | null>(null);
  const [part, setPart] = useState<number | null>(null);
  const [reading, setReading] = useState(false);
  const [found, setFound] = useState<{ id: string; problem: PictureProblem; sure: boolean } | null>(null);
  const mb = model ? Math.round(model.sizeBytes / 1_000_000) : 0;

  useEffect(() => {
    void window.api
      ?.pictureModel?.()
      .then(setModel)
      .catch(() => undefined);
  }, []);

  const read = async () => {
    setReading(true);
    try {
      const res = await window.api.pictureRead(outcome.webcamFrame ?? '');
      if (!res.ok || !res.problem) return setNotice({ kind: 'error', text: res.error ?? 'The picture could not be read.' });
      setFound({ id: outcome.id, problem: res.problem, sure: res.sure === true });
      onSeen(res.problem);
    } catch (e) {
      setNotice({ kind: 'error', text: errText(e) });
    } finally {
      setReading(false);
    }
  };

  const download = async () => {
    setPart(0);
    const stop = window.api.onPictureModelProgress(setPart);
    try {
      const res = await window.api.pictureModelDownload();
      if (!res.ok) setNotice({ kind: 'error', text: res.error ?? 'The download failed.' });
      setModel(await window.api.pictureModel());
    } catch (e) {
      setNotice({ kind: 'error', text: errText(e) });
    } finally {
      stop();
      setPart(null);
    }
  };

  const remove = async () => {
    try {
      await window.api.pictureModelDelete();
      setModel(await window.api.pictureModel());
    } catch (e) {
      setNotice({ kind: 'error', text: errText(e) });
    }
  };

  const answer = found?.id === outcome.id ? found : null;
  return (
    <div className="picture-problem">
      <label className="field">
        <span className="field-label">What the picture shows</span>
        <select value={seen ?? ''} onChange={(e) => onSeen(e.target.value as Seen)}>
          <option value="" disabled>
            Choose, or let the app look
          </option>
          {(Object.keys(NAMES) as Seen[]).map((k) => (
            <option key={k} value={k}>
              {NAMES[k]}
            </option>
          ))}
        </select>
      </label>
      {answer && (
        <p className="small" role="status">
          {answer.sure ? 'The picture looks like: ' : 'Only a guess: '}
          <strong>{NAMES[answer.problem]}</strong>. Change it above if you see something else.
        </p>
      )}
      <div className="print-actions">
        {part !== null ? (
          <span className="small">Downloading the image model: {Math.round(part * 100)} %</span>
        ) : model?.installed ? (
          <>
            <button type="button" className="btn small" onClick={() => void read()} disabled={reading}>
              {reading ? 'Reading the picture…' : 'Read the picture'}
            </button>
            <button type="button" className="btn small" onClick={() => void remove()} disabled={reading}>
              Delete the image model ({mb} MB)
            </button>
          </>
        ) : (
          model && (
            <button type="button" className="btn small" onClick={() => void download()}>
              Download the image model ({mb} MB)
            </button>
          )
        )}
      </div>
      <p className="muted small">
        The picture stays on this computer. The app knows only these two problems, and it learned them from the camera of one printer, so
        check its answer. Image model: CLIP by OpenAI. Practice pictures: SKZ, CC BY-SA 4.0.
      </p>
    </div>
  );
}
