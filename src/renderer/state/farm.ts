// The queue, the G-code library, spools, maintenance and the phone.
import type { ClearingMap } from '../../core/bedClearing';
import type { BedClearMap } from '../../core/farmQueue';
import type { PrinterCare } from '../../core/maintenance';
import type { Spool } from '../../core/spools';
import type { LibraryFile, PhoneAlertSettings, PhoneInfo } from '../../shared/api';
import type { QueueJob } from '../../shared/print';

export interface FarmState {
  /** Jobs waiting in the print queue. */
  printQueue: QueueJob[];
  /** Start queued jobs by themselves when a printer becomes idle. */
  autoDispatch: boolean;
  /** Beds a person confirmed clear, by printer id. Used up by the next print and never saved. */
  bedClear: BedClearMap;
  /** Printers that are clearing their own bed after a finished print. */
  clearing: ClearingMap;
  /** Filament spools kept in MeshSlice. */
  spools: Spool[];
  /** Phone view; null until checked. */
  phone: PhoneInfo | null;
  /** Alerts on the phone; null until they are loaded. */
  phoneAlerts: PhoneAlertSettings | null;
  /** Print hours and maintenance per printer id. */
  care: Record<string, PrinterCare>;
  /** Saved G-code files in the local print library, newest first. */
  printLibrary: LibraryFile[];

  setCare: (printerId: string, change: (care: PrinterCare) => PrinterCare) => void;
  loadPhoneAlerts: () => Promise<void>;
  setPhoneAlerts: (patch: Partial<PhoneAlertSettings>) => Promise<void>;
  testPhoneAlert: () => Promise<void>;
  /** Add the sliced plate to the print queue. Empty printerId = any idle printer. */
  enqueueCurrent: (printerId?: string) => Promise<void>;
  removeQueueJob: (id: string) => void;
  clearQueue: () => void;
  /**
   * Start one queued job now, or the next job that fits an idle printer. The bed must be
   * confirmed clear: by setBedClear, or for this start by passing the printer id as bedClearOn.
   */
  dispatchQueueJob: (jobId?: string, bedClearOn?: string, onlyOn?: string) => Promise<void>;
  /** Confirm that the bed of an idle printer is clear, or take the confirmation back. */
  setBedClear: (printerId: string, clear: boolean) => void;
  setAutoDispatch: (on: boolean) => void;
  /** Add or change a spool. False when it is not valid. */
  saveSpool: (spool: Spool) => boolean;
  deleteSpool: (id: string) => void;
  /** Put a spool in a printer. Empty spoolId = no tracked spool. */
  setPrinterSpool: (printerId: string, spoolId: string) => void;
  loadPhone: () => Promise<void>;
  setPhone: (on: boolean) => Promise<void>;
  newPhoneLink: () => Promise<void>;
  /** Reload the local print library from disk. */
  loadLibrary: () => Promise<void>;
  /** Send one library file to a printer (default: the active printer). */
  sendLibraryFile: (id: string, printerId?: string) => Promise<void>;
  deleteLibraryFile: (id: string) => Promise<void>;
}
