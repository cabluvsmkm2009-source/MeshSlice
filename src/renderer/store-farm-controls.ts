// Store actions for farm printer controls: pause, resume, cancel and direct G-code commands.
import type { PrinterControl } from '../shared/api';
import type { AppState } from './store-types';
import type { StoreApi } from './store-core';
import { errText } from './store-print-shared';

export function createFarmControlActions(c: StoreApi): Pick<AppState, 'printerAction' | 'printerControl'> {
  const { set, get } = c;

  return {
    printerAction: async (action, printerId) => {
      const st = get();
      const printer = st.printers.find((p) => p.id === (printerId ?? st.activePrinterId));
      if (!printer) return;
      try {
        const res = await window.api.printerAction(printer, action);
        if (!res.ok) {
          set({ notice: { kind: res.unconfirmed ? 'info' : 'error', text: res.error ?? 'The printer refused the command.' } });
          if (!res.unconfirmed) return;
        }
        await get().refreshPrinterStatus(printer.id);
      } catch (err) {
        set({ notice: { kind: 'error', text: errText(err) } });
      }
    },

    printerControl: async (control: PrinterControl, printerId?: string) => {
      const st = get();
      const printer = st.printers.find((p) => p.id === (printerId ?? st.activePrinterId));
      if (!printer) return;
      if (typeof window.api?.printerControl !== 'function') {
        set({ notice: { kind: 'error', text: 'Direct printer controls are not available in this window.' } });
        return;
      }
      try {
        const res = await window.api.printerControl(printer, control);
        if (!res.ok && res.unconfirmed && control.type !== 'emergency-stop') {
          set({ notice: { kind: 'info', text: res.error ?? 'The printer has not confirmed the control yet.' } });
          await get().refreshPrinterStatus(printer.id);
          return;
        }
        if (!res.ok) {
          const late = res.unconfirmed ? `${printer.name} did not confirm the emergency stop. Use its own switch now.` : '';
          set({ notice: { kind: 'error', text: late || (res.error ?? 'The printer refused the control.') } });
          return;
        }
        set({ notice: { kind: 'info', text: `Control sent to ${printer.name}.` } });
        // A stopped printer can drop its connection, and then it has no answer that says so.
        if (control.type === 'emergency-stop') set((cur) => ({ seenBusy: { ...cur.seenBusy, [printer.id]: false } }));
        await get().refreshPrinterStatus(printer.id);
      } catch (err) {
        set({ notice: { kind: 'error', text: errText(err) } });
      }
    },
  };
}
