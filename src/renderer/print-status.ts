// Short printer state text for the top bar and the tray indicator.
import type { PrinterConfig, PrinterStatus, TrayStatus } from '../shared/api';
import type { AppState } from './store-types';

/** Build the tray/top-bar summary from the active printer and its last status. */
export function trayStatusOf(printer: PrinterConfig | undefined, status: PrinterStatus | null, watching: boolean): TrayStatus {
  if (!printer) return { printerName: '', text: '', watching: false, tone: 'off' };
  const pct = Math.max(0, Math.min(100, Math.round(status?.progress ?? 0)));
  if (!status) {
    return { printerName: printer.name, text: watching ? 'Connecting…' : 'Not connected', watching, tone: 'off' };
  }
  switch (status.state) {
    case 'printing':
      return { printerName: printer.name, text: `${pct}%`, watching, tone: 'busy' };
    case 'paused':
      return { printerName: printer.name, text: `Paused ${pct}%`, watching, tone: 'warn' };
    case 'idle':
      return { printerName: printer.name, text: status.busy ? 'Busy' : 'Ready', watching, tone: status.busy ? 'busy' : 'ok' };
    case 'offline':
      return { printerName: printer.name, text: watching ? 'Offline, retrying' : 'Offline', watching, tone: 'warn' };
    case 'error':
      return { printerName: printer.name, text: 'Error', watching, tone: 'warn' };
  }
}

/** Longer sentence for the top-bar tooltip. */
export function printStatusDetail(printer: PrinterConfig | undefined, status: PrinterStatus | null, watching: boolean): string {
  if (!printer) return '';
  const parts = [printer.name];
  if (!status) parts.push(watching ? 'connecting to the printer' : 'not connected');
  else {
    const pct = Math.max(0, Math.min(100, Math.round(status.progress)));
    if (status.state === 'printing') parts.push(status.fileName ? `printing ${status.fileName} (${pct}%)` : `printing (${pct}%)`);
    else if (status.state === 'paused') parts.push(`paused at ${pct}%`);
    else if (status.state === 'offline') parts.push(watching ? 'offline, retrying' : 'offline');
    else if (status.state === 'error') parts.push('error');
    else parts.push('ready');
    if (status.state === 'offline' && status.error) parts.push(status.error);
  }
  if (watching) parts.push('watched in the background');
  return parts.join(' · ');
}

/** What is on its way to the printers now, in one line, or ''. */
export function sendingText(st: Pick<AppState, 'printers' | 'sending'>): string {
  const all = Object.entries(st.sending);
  if (all.length === 0) return '';
  const names = all.map(([id]) => st.printers.find((p) => p.id === id)?.name ?? 'a printer');
  if (all.length === 1) return `Sending "${all[0][1].fileName}" to ${names[0]}`;
  return `Sending files to ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The printer prints, is paused or does something else now. */
export function isBusy(status: PrinterStatus): boolean {
  return status.state === 'printing' || status.state === 'paused' || (status.state !== 'offline' && !!status.busy);
}

type BusyState = Pick<AppState, 'printers' | 'printerStatuses' | 'seenBusy' | 'clearing' | 'printHistory'>;

/**
 * The printers that may be moving, for Emergency stop. A printer that does not answer counts as busy
 * when it was last seen busy or got a job since: only its own answer can say that it stands still.
 * After a restart nothing was seen yet, and a job that was open when the app closed counts.
 */
export function possiblyBusyPrinters(st: BusyState): PrinterConfig[] {
  return st.printers.filter((p) => {
    const phase = st.clearing[p.id]?.phase;
    if (phase === 'clearing' || phase === 'settling') return true;
    const status = st.printerStatuses[p.id];
    if (status && status.state !== 'offline') return isBusy(status);
    return st.seenBusy[p.id] ?? st.printHistory.some((j) => j.state === 'printing' && j.printerId === p.id);
  });
}

/** PrusaLink and Bambu Lab printers take no emergency stop over the network, only Cancel. */
export function hasEmergencyStop(printer: PrinterConfig): boolean {
  return printer.kind === 'octoprint' || printer.kind === 'moonraker';
}
