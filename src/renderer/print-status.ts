// Short printer state text for the top bar and the tray indicator.
import type { PrinterConfig, PrinterStatus, TrayStatus } from '../shared/api';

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

/** The printers that print, are paused or do something else now. */
export function busyPrinters(printers: PrinterConfig[], statuses: Record<string, PrinterStatus>): PrinterConfig[] {
  return printers.filter((p) => {
    const st = statuses[p.id];
    return !!st && (st.state === 'printing' || st.state === 'paused' || (st.state !== 'offline' && !!st.busy));
  });
}

/** PrusaLink and Bambu Lab printers take no emergency stop over the network, only Cancel. */
export function hasEmergencyStop(printer: PrinterConfig): boolean {
  return printer.kind === 'octoprint' || printer.kind === 'moonraker';
}
