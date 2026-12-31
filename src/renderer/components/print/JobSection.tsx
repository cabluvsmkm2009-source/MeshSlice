// The sliced plate in the Print window: its file, filament and cost, and sending it.
import { ask } from '../../ask';
import { filamentGrams, formatDuration, jobCost } from '../../../core/printInfo';
import { gramsLeft, spoolProblem } from '../../../core/spools';
import type { PrinterConfig } from '../../../shared/api';
import { printFileName } from '../../../shared/print';
import { useStore } from '../../store';

export function JobSection({ printer: activePrinter }: { printer: PrinterConfig | null }) {
  const projectName = useStore((s) => s.projectName);
  const activePlateName = useStore((s) => s.activePlateName);
  const gcode = useStore((s) => s.gcode);
  const sliceStats = useStore((s) => s.sliceStats);
  const filamentDiameter = useStore((s) => s.settings.filamentDiameter);
  const filamentPricePerKg = useStore((s) => s.filamentPricePerKg);
  const busy = useStore((s) => s.busy);
  const sending = useStore((s) => (activePrinter ? s.sending[activePrinter.id] : undefined));
  const spools = useStore((s) => s.spools);
  const printStatus = useStore((s) => s.printStatus);
  const enqueueCurrent = useStore((s) => s.enqueueCurrent);
  const sendPrint = useStore((s) => s.sendPrint);

  const fileName = printFileName(projectName, activePlateName);
  const grams = gcode ? filamentGrams(gcode, sliceStats, filamentDiameter) : null;
  const cost = jobCost(grams, filamentPricePerKg);

  const onSend = async () => {
    if (!gcode || !activePrinter) return;
    const short = spoolProblem(activePrinter, gramsLeft(activePrinter, spools, printStatus), grams);
    const handOff = activePrinter.kind === 'bambu' && activePrinter.bambuMode !== 'developer';
    const text = handOff
      ? `"${fileName}" opens in Bambu Connect for ${activePrinter.name}.`
      : `"${fileName}" is sent to ${activePrinter.name} and starts there. Make sure the bed is clear.`;
    const yes = await ask({
      title: handOff ? 'Open in Bambu Connect?' : 'Start the print?',
      text: short ? `${short} ${text}` : text,
      action: handOff ? 'Open Bambu Connect' : 'Start print',
    });
    if (!yes) return;
    await sendPrint();
  };

  return (
    <div className="print-section">
      <div className="print-section-head">
        <span className="print-section-title">Job</span>
      </div>
      {!gcode ? (
        <p className="muted small">No G-code yet. Slice the plate first, then come back here to print.</p>
      ) : (
        <>
          <div className="print-grid">
            <div>
              <span className="muted">File</span>
              <span>{fileName}</span>
            </div>
            <div>
              <span className="muted">Print time</span>
              <span>{formatDuration(sliceStats?.timeSec ?? null)}</span>
            </div>
            <div>
              <span className="muted">Filament</span>
              <span>{grams !== null ? `${grams.toFixed(1)} g` : 'Unknown'}</span>
            </div>
            <div>
              <span className="muted">Cost</span>
              <span>{cost !== null ? `$${cost.toFixed(2)}` : '—'}</span>
            </div>
          </div>
          <div className="print-actions">
            <button className="btn primary" disabled={!activePrinter || busy || !!sending} onClick={() => void onSend()}>
              Upload and print
            </button>
            <button className="btn" disabled={!activePrinter || busy} onClick={() => void enqueueCurrent(activePrinter?.id)}>
              Add to queue
            </button>
            <span className="muted small">
              {sending && activePrinter
                ? `Sending "${sending.fileName}" to ${activePrinter.name}… You can pick another printer meanwhile.`
                : 'MeshSlice Studio asks you before the print starts, directly or from the queue.'}
            </span>
          </div>
        </>
      )}
    </div>
  );
}
