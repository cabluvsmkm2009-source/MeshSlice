import { useEffect, useState } from 'react';
import { useStore } from '../../store';
import { suggestPrintFixes } from '../../../core/printOutcome';
import { PictureProblemRow, type Seen } from './PictureProblemRow';

function when(ms: number): string {
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return new Date(ms).toISOString();
  }
}

/** Fix this print: saved print outcomes with one or two concrete fixes and reslice. */
export function OutcomesSection({ active }: { active: boolean }) {
  const outcomes = useStore((s) => s.printOutcomes);
  const objects = useStore((s) => s.objects);
  const gcode = useStore((s) => s.gcode);
  const settings = useStore((s) => s.settings);
  const projectName = useStore((s) => s.projectName);
  const activePlateName = useStore((s) => s.activePlateName);
  const printers = useStore((s) => s.printers);
  const activePrinterId = useStore((s) => s.activePrinterId);
  const printStatus = useStore((s) => s.printStatus);
  const webcamFrame = useStore((s) => s.printWebcamFrame);
  const busy = useStore((s) => s.busy);
  const loadPrintOutcomes = useStore((s) => s.loadPrintOutcomes);
  const savePrintOutcome = useStore((s) => s.savePrintOutcome);
  const deletePrintOutcome = useStore((s) => s.deletePrintOutcome);
  const setSettings = useStore((s) => s.setSettings);
  const sliceNow = useStore((s) => s.sliceNow);
  const setNotice = useStore((s) => s.setNotice);
  const [openId, setOpenId] = useState<string | null>(null);
  const [failureHeight, setFailureHeight] = useState('0');
  const [notes, setNotes] = useState('');
  /** What the camera picture of each outcome shows, for this session. */
  const [seen, setSeen] = useState<Record<string, Seen>>({});

  useEffect(() => {
    if (active) void loadPrintOutcomes();
  }, [active, loadPrintOutcomes]);

  if (!active) return null;

  const printer = printers.find((p) => p.id === activePrinterId);
  const visible = objects.filter((o) => o.visible && !o.blocker);
  const open = outcomes.find((o) => o.id === openId) ?? outcomes[0] ?? null;
  const openSeen = open ? (seen[open.id] ?? null) : null;
  const fixes = open ? suggestPrintFixes(open, openSeen === 'other' ? null : openSeen) : [];
  const heightNum = Number(failureHeight);
  const layer = printStatus?.layer ?? null;
  const lh = Math.max(0.02, settings.layerHeight);
  const first = Math.max(0.02, Math.min(settings.firstLayerHeight, 2));
  const heightFromLayer = layer !== null && layer > 0 ? first + (layer - 1) * lh : null;

  const record = async () => {
    if (!gcode) {
      setNotice({ kind: 'error', text: 'Slice the plate first. The outcome keeps the exact G-code that was sent.' });
      return;
    }
    const h = Number.isFinite(heightNum) && heightNum > 0 ? heightNum : heightFromLayer;
    const saved = await savePrintOutcome({
      printerName: printer?.name ?? 'Printer',
      fileName: printStatus?.fileName || `${projectName}-${activePlateName}.gcode`,
      state: 'failed',
      failureHeight: h,
      failureLayer: layer,
      totalLayers: printStatus?.layers ?? null,
      gcode,
      settings: { ...settings },
      spoolId: printer?.spoolmanSpoolId?.trim() ?? '',
      webcamFrame,
      obicoAlert: !!(printStatus?.obico?.alerted || printStatus?.obico?.pausedByObico),
      notes: notes.trim(),
    });
    if (saved) {
      setOpenId(saved.id);
      setNotes('');
      setNotice({ kind: 'info', text: 'Print outcome saved. Pick a fix below to reslice.' });
    }
  };

  const applyFix = async (patch: Partial<typeof settings>) => {
    if (busy) return;
    setSettings(patch);
    await sliceNow();
  };

  return (
    <div className="menu-section outcomes-section">
      <p className="muted small">
        Fix this print saves what happened — exact G-code, settings, material spool, failure height and webcam frame — then suggests one or
        two concrete fixes and slices again. Failed and cancelled prints from the Print dialog are saved here automatically.
      </p>

      <div className="outcome-record">
        <strong className="small">Record the current plate as a failed outcome</strong>
        <label className="field">
          <span className="field-label">Failure height (mm)</span>
          <span className="field-input">
            <input
              type="number"
              min={0}
              step={0.1}
              value={failureHeight}
              placeholder={heightFromLayer !== null ? heightFromLayer.toFixed(1) : '0'}
              onChange={(e) => setFailureHeight(e.target.value)}
            />
          </span>
        </label>
        <label className="field">
          <span className="field-label">What happened (optional)</span>
          <span className="field-input">
            <input
              type="text"
              value={notes}
              maxLength={300}
              placeholder="For example: knocked loose"
              onChange={(e) => setNotes(e.target.value)}
            />
          </span>
        </label>
        <button
          type="button"
          className="btn small"
          onClick={() => void record()}
          disabled={!gcode || busy}
          title={gcode ? 'Save the sliced G-code and settings with the failure height' : 'Slice the plate first'}
        >
          Save failed outcome
        </button>
        {!gcode && <span className="muted small">Slice the plate first so the exact G-code can be saved.</span>}
      </div>

      {outcomes.length === 0 && <p className="muted small">No print outcomes saved yet.</p>}
      {outcomes.length > 0 && (
        <label className="field">
          <span className="field-label">Saved outcomes</span>
          <select value={open?.id ?? ''} onChange={(e) => setOpenId(e.target.value)}>
            {outcomes.map((o) => (
              <option key={o.id} value={o.id}>
                {o.state === 'failed' ? 'Failed' : o.state === 'cancelled' ? 'Stopped' : 'Finished'} · {o.fileName || 'print'} ·{' '}
                {when(o.savedAt)}
              </option>
            ))}
          </select>
        </label>
      )}

      {open && (
        <div className="outcome-card">
          <div className="outcome-meta small">
            <div>
              <strong>{open.fileName || 'print'}</strong> on {open.printerName || 'printer'}
            </div>
            <div className="muted">
              {open.state === 'failed' ? 'Failed' : open.state === 'cancelled' ? 'Stopped' : 'Finished'} · {when(open.savedAt)}
              {open.failureHeight !== null ? ` · failure at ${open.failureHeight.toFixed(1)} mm` : ''}
              {open.failureLayer !== null
                ? ` · layer ${open.failureLayer}${open.totalLayers !== null ? ` of ${open.totalLayers}` : ''}`
                : ''}
              {open.obicoAlert ? ' · Obico alert' : ''}
              {open.spoolId ? ` · spool #${open.spoolId}` : ''}
            </div>
            {open.notes && <div className="muted">Note: {open.notes}</div>}
            <div className="muted">
              Saved with {Math.round(open.gcode.length / 1024)} KB of G-code (
              {open.settings ? `${open.settings.layerHeight} mm layers, ${open.settings.infillDensity}% infill` : 'no settings'}
              {open.webcamFrame ? ', webcam frame' : ''}).
            </div>
          </div>
          {open.webcamFrame && <img className="outcome-frame" src={open.webcamFrame} alt="Webcam frame at the failure" />}
          {open.webcamFrame && open.state !== 'completed' && (
            <PictureProblemRow outcome={open} seen={openSeen} onSeen={(s) => setSeen((all) => ({ ...all, [open.id]: s }))} />
          )}
          <div className="preflight-list">
            {fixes.map((fix) => (
              <div key={fix.id} className="preflight-issue">
                <div className="preflight-head">
                  <strong>{fix.title}</strong>
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => void applyFix(fix.patch)}
                    disabled={busy || visible.length === 0 || Object.keys(fix.patch).length === 0}
                    title={visible.length === 0 ? 'Add a model to the plate first' : 'Apply these settings and slice again'}
                  >
                    Apply &amp; reslice
                  </button>
                </div>
                <div className="muted small">{fix.detail}</div>
              </div>
            ))}
          </div>
          <button type="button" className="btn small" onClick={() => void deletePrintOutcome(open.id)} title="Delete this saved outcome">
            Delete outcome
          </button>
        </div>
      )}
    </div>
  );
}
