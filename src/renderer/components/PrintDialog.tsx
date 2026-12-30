import { useEffect, useState } from 'react';
import type { PrinterConfig } from '../../shared/api';
import { useStore } from '../store';
import { HistorySection } from './print/HistorySection';
import { JobSection } from './print/JobSection';
import { PrinterForm } from './print/PrinterForm';
import { StatusSection } from './print/StatusSection';
import { WebcamSection } from './print/WebcamSection';
import { PrinterControls } from './PrinterControls';
import { KIND_LABEL } from './PrinterExtras';
import { SpoolPanel } from './SpoolPanel';

/** Modal to manage printers, send the sliced plate and watch the print. */
export function PrintDialog({ onClose }: { onClose: () => void }) {
  const printers = useStore((s) => s.printers);
  const activePrinterId = useStore((s) => s.activePrinterId);
  const setActivePrinter = useStore((s) => s.setActivePrinter);
  const startPrintWatch = useStore((s) => s.startPrintWatch);
  /** The printer in the form. `opened` makes every opening a fresh form. */
  const [form, setForm] = useState<{ printer: PrinterConfig; opened: number } | null>(null);

  // Watching runs at app level and continues after this dialog closes.
  useEffect(() => {
    startPrintWatch();
  }, [startPrintWatch]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const activePrinter = printers.find((p) => p.id === activePrinterId) ?? null;
  const edit = (printer: PrinterConfig) => setForm((f) => ({ printer, opened: (f?.opened ?? 0) + 1 }));

  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card print-modal" role="dialog" aria-label="Print">
        <div className="modal-head">
          <div className="modal-title">Print</div>
          <button className="icon-btn" onClick={onClose} title="Close">
            ✕
          </button>
        </div>
        <div className="modal-body">
          <div className="print-section">
            <div className="print-section-head">
              <span className="print-section-title">Printer</span>
              <button className="btn small" onClick={() => edit({ id: '', name: '', kind: 'octoprint', url: '', apiKey: '' })}>
                Add printer
              </button>
            </div>
            {printers.length === 0 && !form && (
              <p className="muted small">
                No printers yet. Add an OctoPrint server, a Klipper printer with Moonraker, a Prusa printer with PrusaLink, or a Bambu Lab
                printer.
              </p>
            )}
            {printers.length > 0 && (
              <div className="chips">
                {printers.map((p) => (
                  <button key={p.id} className={`chip ${p.id === activePrinterId ? 'active' : ''}`} onClick={() => setActivePrinter(p.id)}>
                    {p.name} · {KIND_LABEL[p.kind]}
                  </button>
                ))}
                {activePrinter && (
                  <button className="btn small" onClick={() => edit(activePrinter)}>
                    Edit
                  </button>
                )}
              </div>
            )}
            {form && <PrinterForm key={form.opened} editing={form.printer} onDone={() => setForm(null)} />}
          </div>

          <JobSection printer={activePrinter} />
          {activePrinter && (
            <>
              <StatusSection printer={activePrinter} />
              <div className="print-section">
                <div className="print-section-head">
                  <span className="print-section-title">Controls · {activePrinter.name}</span>
                </div>
                <PrinterControls printer={activePrinter} />
              </div>
              <WebcamSection printer={activePrinter} />
            </>
          )}
          <SpoolPanel printer={activePrinter} />
          <HistorySection />
        </div>
      </div>
    </div>
  );
}
