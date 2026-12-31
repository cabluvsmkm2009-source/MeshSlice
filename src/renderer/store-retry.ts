// Store action for retrying a history job from its saved library file.
import type { AppState } from './store-types';
import type { StoreApi } from './store-core';
import type { PrintHelpers } from './store-print-shared';

export function createRetryActions(c: StoreApi, print: PrintHelpers): Pick<AppState, 'retryPrint'> {
  const { set, get } = c;
  const { readGcode, sendDirect } = print;

  return {
    retryPrint: async (jobId, printerId) => {
      const st = get();
      if (st.busy) return;
      const job = st.printHistory.find((j) => j.id === jobId);
      if (!job) return;
      const fileId = job.fileId ?? '';
      const printer = st.printers.find((p) => p.id === (printerId ?? job.printerId));
      if (!printer) {
        set({ notice: { kind: 'error', text: `${job.printerName} is no longer set up. Send the file from the G-code library instead.` } });
        return;
      }
      const prepare = async () => {
        const gcode = await readGcode(fileId, job.id);
        if (!gcode) {
          throw new Error(`Cannot retry "${job.fileName}": the G-code is not in the print library. Slice the plate again first.`);
        }
        return { gcode, settings: st.settings, grams: job.grams, cost: job.cost, fileId };
      };
      await sendDirect(printer, job.fileName, prepare, 'Retrying', 'on');
    },
  };
}
