// Store action for retrying a history job from its saved library file.
import type { AppState } from './store-types';
import type { StoreApi } from './store-core';
import { errText, type PrintHelpers } from './store-print-shared';

export function createRetryActions(c: StoreApi, print: PrintHelpers): Pick<AppState, 'retryPrint'> {
  const { set, get } = c;
  const { readGcode, deliver } = print;

  return {
    retryPrint: async (jobId, printerId) => {
      const st = get();
      if (st.busy) return;
      const job = st.printHistory.find((j) => j.id === jobId);
      if (!job) return;
      const fileId = job.fileId ?? '';
      const gcode = await readGcode(fileId, job.id);
      if (!gcode) {
        set({
          notice: {
            kind: 'error',
            text: `Cannot retry "${job.fileName}": the G-code is not in the print library. Slice the plate again first.`,
          },
        });
        return;
      }
      const printer =
        (printerId ? st.printers.find((p) => p.id === printerId) : undefined) ??
        st.printers.find((p) => p.id === job.printerId) ??
        st.printers.find((p) => p.id === st.activePrinterId) ??
        st.printers[0];
      if (!printer) {
        set({ notice: { kind: 'error', text: 'Add a printer first.' } });
        return;
      }
      set({ busy: true, busyText: `Sending ${job.fileName} to ${printer.name}\u2026`, notice: null });
      try {
        const sent = await deliver(printer, job.fileName, gcode, st.settings, job.grams, job.cost, fileId);
        if (!sent.ok) throw new Error(sent.error ?? 'The printer refused the upload.');
        set({
          busy: false,
          busyText: '',
          notice: {
            kind: 'info',
            text: sent.handedOff
              ? `Opened "${job.fileName}" in Bambu Connect. Start the print there.`
              : `Retrying "${job.fileName}" on ${printer.name}. The print is starting.`,
          },
        });
        await get().refreshPrinterStatus(printer.id);
      } catch (err) {
        set({ busy: false, busyText: '', notice: { kind: 'error', text: errText(err) } });
      }
    },
  };
}
