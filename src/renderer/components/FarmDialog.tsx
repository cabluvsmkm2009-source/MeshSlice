import { FarmPrinters } from './farm/FarmPrinters';
import { FarmQueue } from './farm/FarmQueue';
import { FarmLibrary } from './farm/FarmLibrary';
import { FarmStats } from './farm/FarmStats';
import { useEffect } from 'react';
import { useStore } from '../store';
import { PhonePanel } from './PhonePanel';

/** Print farm view: every printer, the shared queue, the G-code library and built-in checks. */
export function FarmDialog({ onClose }: { onClose: () => void }) {
  const refreshPrinterStatus = useStore((s) => s.refreshPrinterStatus);
  const loadLibrary = useStore((s) => s.loadLibrary);

  useEffect(() => {
    void loadLibrary();
    void refreshPrinterStatus();
  }, [loadLibrary, refreshPrinterStatus]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card print-modal farm-modal" role="dialog" aria-label="Print farm">
        <div className="modal-head">
          <div className="modal-title">Print farm</div>
          <button className="icon-btn" onClick={onClose} title="Close">
            ✕
          </button>
        </div>
        <div className="modal-body">
          <FarmPrinters />

          <FarmQueue />

          <PhonePanel />

          <FarmLibrary />

          <FarmStats />
        </div>
      </div>
    </div>
  );
}
