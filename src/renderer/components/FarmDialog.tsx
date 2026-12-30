import { Modal, ModalTabs } from './Modal';
import { FarmPrinters } from './farm/FarmPrinters';
import { FarmQueue } from './farm/FarmQueue';
import { FarmLibrary } from './farm/FarmLibrary';
import { FarmStats } from './farm/FarmStats';
import { useEffect, useState } from 'react';
import { useStore } from '../store';
import { HistorySection } from './print/HistorySection';
import { SpoolPanel } from './SpoolPanel';
import { PhoneAlertsPanel } from './PhoneAlertsPanel';
import { PhonePanel } from './PhonePanel';

type FarmTab = 'printers' | 'queue' | 'library' | 'spools' | 'history' | 'stats' | 'phone';

/** Print farm view: every printer with its controls, the queue, the files, spools and past prints. */
export function FarmDialog({ onClose }: { onClose: () => void }) {
  const refreshPrinterStatus = useStore((s) => s.refreshPrinterStatus);
  const loadLibrary = useStore((s) => s.loadLibrary);
  const printers = useStore((s) => s.printers.length);
  const activePrinter = useStore((s) => s.printers.find((p) => p.id === s.activePrinterId) ?? null);
  const queued = useStore((s) => s.printQueue.length);
  const files = useStore((s) => s.printLibrary.length);
  const [tab, setTab] = useState<FarmTab>('printers');

  useEffect(() => {
    void loadLibrary();
    void refreshPrinterStatus();
  }, [loadLibrary, refreshPrinterStatus]);

  const tabs = (
    <ModalTabs<FarmTab>
      label="Sections of the Farm window"
      value={tab}
      onChange={setTab}
      tabs={[
        { id: 'printers', label: 'Printers', count: printers },
        { id: 'queue', label: 'Queue', count: queued },
        { id: 'library', label: 'G-code library', count: files },
        { id: 'spools', label: 'Spools' },
        { id: 'history', label: 'History' },
        { id: 'stats', label: 'Statistics' },
        { id: 'phone', label: 'Phone' },
      ]}
    />
  );

  return (
    <Modal title="Print farm" label="Print farm" className="print-modal farm-modal" onClose={onClose} tabs={tabs}>
      {tab === 'printers' && <FarmPrinters />}
      {tab === 'queue' && <FarmQueue />}
      {tab === 'library' && <FarmLibrary />}
      {tab === 'spools' && <SpoolPanel printer={activePrinter} />}
      {tab === 'history' && <HistorySection />}
      {tab === 'stats' && <FarmStats />}
      {tab === 'phone' && (
        <>
          <PhonePanel />
          <PhoneAlertsPanel />
        </>
      )}
    </Modal>
  );
}
