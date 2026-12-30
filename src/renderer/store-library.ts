// Store actions for the G-code library.
import type { LibraryFile } from '../shared/api';
import type { AppState } from './store-types';
import type { StoreApi } from './store-core';
import { errText, type PrintHelpers } from './store-print-shared';

export function createLibraryActions(
  c: StoreApi,
  print: PrintHelpers,
): Pick<AppState, 'loadLibrary' | 'sendLibraryFile' | 'deleteLibraryFile'> {
  const { set, get } = c;
  const { deliver } = print;

  return {
    loadLibrary: async () => {
      if (typeof window === 'undefined' || typeof window.api?.libraryList !== 'function') return;
      try {
        const res = await window.api.libraryList();
        if (res.ok) set({ printLibrary: Array.isArray(res.files) ? res.files : [] });
        else if (res.error) set({ notice: { kind: 'error', text: res.error } });
      } catch (err) {
        set({ notice: { kind: 'error', text: errText(err) } });
      }
    },

    sendLibraryFile: async (id, printerId) => {
      const st = get();
      // A named printer is the one whose bed was confirmed, so no other one takes its place.
      const printer = printerId
        ? st.printers.find((p) => p.id === printerId)
        : (st.printers.find((p) => p.id === st.activePrinterId) ?? st.printers[0]);
      if (!printer) {
        set({ notice: { kind: 'error', text: printerId ? 'That printer is no longer set up.' : 'Add a printer first.' } });
        return;
      }
      if (st.busy) return;
      if (typeof window === 'undefined' || typeof window.api?.libraryRead !== 'function') {
        set({ notice: { kind: 'error', text: 'The print library is not available in this window.' } });
        return;
      }
      const file: LibraryFile | undefined = st.printLibrary.find((f) => f.id === id);
      set({ busy: true, busyText: `Sending ${file?.name ?? 'file'} to ${printer.name}\u2026`, notice: null });
      try {
        const res = await window.api.libraryRead(id);
        if (!res.ok || !res.gcode) throw new Error(res.error ?? 'The library file could not be read.');
        const name = res.file?.name ?? file?.name ?? 'print.gcode';
        const grams = res.file?.grams ?? file?.grams ?? null;
        const cost = res.file?.cost ?? file?.cost ?? null;
        const sent = await deliver(printer, name, res.gcode, st.settings, grams, cost, id);
        if (!sent.ok) throw new Error(sent.error ?? 'The printer refused the upload.');
        set({
          busy: false,
          busyText: '',
          notice: {
            kind: 'info',
            text: sent.handedOff
              ? `Opened "${name}" in Bambu Connect. Start the print there.`
              : `Sent "${name}" to ${printer.name}. The print is starting.`,
          },
        });
        await get().refreshPrinterStatus(printer.id);
      } catch (err) {
        set({ busy: false, busyText: '', notice: { kind: 'error', text: errText(err) } });
      }
    },

    deleteLibraryFile: async (id) => {
      if (get().printQueue.some((q) => q.fileId === id)) {
        set({ notice: { kind: 'error', text: 'This file is still used by a queued job. Remove the queued job first.' } });
        return;
      }
      try {
        if (typeof window !== 'undefined' && typeof window.api?.libraryDelete === 'function') {
          await window.api.libraryDelete(id);
        }
        set((st) => ({ printLibrary: st.printLibrary.filter((f) => f.id !== id) }));
      } catch (err) {
        set({ notice: { kind: 'error', text: errText(err) } });
      }
    },
  };
}
