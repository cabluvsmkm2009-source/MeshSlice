// The question before a file from the history or the library starts a print.
import type { PrinterConfig } from '../shared/api';
import { ask } from './ask';

export function confirmStart(printer: PrinterConfig, fileName: string): Promise<boolean> {
  if (printer.kind === 'bambu' && printer.bambuMode !== 'developer') {
    return ask({
      title: 'Is the bed clear?',
      text: `"${fileName}" opens in Bambu Connect for ${printer.name}. Take the last print off the bed before you start it there.`,
      action: 'Open Bambu Connect',
    });
  }
  return ask({
    title: 'Is the bed clear?',
    text: `"${fileName}" is sent to ${printer.name} and starts there. Take the last print off the bed first.`,
    action: 'Bed is clear, start print',
  });
}
