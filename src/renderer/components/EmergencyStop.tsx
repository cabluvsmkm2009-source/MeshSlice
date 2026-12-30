import { useState } from 'react';
import type { PrinterConfig } from '../../shared/api';
import { busyPrinters, hasEmergencyStop } from '../print-status';
import { useStore } from '../store';

/** Red stop button. It shows as long as any printer is busy, and stops the printer the user picks. */
export function EmergencyStop() {
  const printers = useStore((s) => s.printers);
  const statuses = useStore((s) => s.printerStatuses);
  const printerControl = useStore((s) => s.printerControl);
  const printerAction = useStore((s) => s.printerAction);
  const [open, setOpen] = useState(false);
  const busy = busyPrinters(printers, statuses);
  if (busy.length === 0) return null;

  const stop = (printer: PrinterConfig) => {
    setOpen(false);
    if (hasEmergencyStop(printer)) {
      if (!window.confirm(`EMERGENCY STOP on ${printer.name}? This stops the printer now.`)) return;
      void printerControl({ type: 'emergency-stop' }, printer.id);
    } else {
      // These printers take no emergency stop over the network. Cancel is the fastest stop they offer.
      if (!window.confirm(`Cancel the print on ${printer.name}? For an instant stop, use the printer's own switch.`)) return;
      void printerAction('cancel', printer.id);
    }
  };
  const label = (p: PrinterConfig) => (hasEmergencyStop(p) ? 'Emergency stop' : 'Cancel print');

  return (
    <div className="estop">
      <button
        className="btn estop-btn"
        aria-expanded={busy.length > 1 ? open : undefined}
        onClick={() => (busy.length === 1 ? stop(busy[0]) : setOpen((v) => !v))}
        title={busy.length === 1 ? `${label(busy[0])}: ${busy[0].name}` : 'Pick the printer to stop'}
      >
        {busy.length === 1 ? label(busy[0]) : 'Emergency stop…'}
      </button>
      {open && busy.length > 1 && (
        <div className="estop-list" role="group" aria-label="Pick the printer to stop">
          {busy.map((p) => (
            <button key={p.id} className="btn estop-btn" onClick={() => stop(p)}>
              {label(p)}: {p.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
