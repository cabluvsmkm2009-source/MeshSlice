// Store actions for printers, print jobs, status, watching and history.
import { printFileName } from '../shared/print';
import { filamentGrams, jobCost } from '../core/printInfo';
import type { AppState } from './store-types';
import type { StoreApi } from './store-core';
import { forgetPrinterStatus, refreshPrinter } from './printer-status';
import { startPrintTimer, stopPrintTimer } from './store-print-runtime';
import { errText, type PrintHelpers } from './store-print-shared';
import { forgetFailureWatch } from './store-failure';

/** True while a print runs, or while auto-start holds a confirmed bed: a print started elsewhere must not go unseen. */
function anythingRuns(st: AppState): boolean {
  return (
    [st.printStatus, ...Object.values(st.printerStatuses)].some((s) => s?.state === 'printing' || s?.state === 'paused') ||
    st.printHistory.some((j) => j.state === 'printing') ||
    (st.autoDispatch && Object.keys(st.bedClear).length + Object.keys(st.clearing).length > 0)
  );
}

export function createPrintActions(
  c: StoreApi,
  print: PrintHelpers,
): Pick<
  AppState,
  | 'savePrinter'
  | 'removePrinter'
  | 'setActivePrinter'
  | 'setFilamentPricePerKg'
  | 'clearPrintHistory'
  | 'testPrinter'
  | 'obicoPrinters'
  | 'spoolmanSpools'
  | 'spoolmanUse'
  | 'obicoAction'
  | 'sendPrint'
  | 'refreshPrinterStatus'
  | 'startPrintWatch'
  | 'stopPrintWatch'
> {
  const { set, get } = c;
  const { saveToLibrary, deliver } = print;

  return {
    savePrinter: (cfg) => {
      const before = get().printers.find((p) => p.id === cfg.id);
      set((st) => {
        const exists = st.printers.some((p) => p.id === cfg.id);
        const printers = exists ? st.printers.map((p) => (p.id === cfg.id ? cfg : p)) : [...st.printers, cfg];
        const printerStatuses = { ...st.printerStatuses };
        delete printerStatuses[cfg.id];
        const bedClear = { ...st.bedClear };
        delete bedClear[cfg.id];
        const clearing = { ...st.clearing };
        delete clearing[cfg.id];
        return {
          printers,
          activePrinterId: cfg.id,
          printStatus: null,
          printerStatuses,
          bedClear,
          clearing,
          printWatching: true,
          notice: { kind: 'info', text: `Saved printer "${cfg.name}".` },
        };
      });
      // Tokens go to the OS keychain (main process), never to page storage.
      if (typeof window !== 'undefined' && window.api && typeof window.api.secretsSave === 'function') {
        // An empty key that was empty before was not cleared by a person: the keychain may have been locked at the start.
        const keys = {
          ...(cfg.apiKey || before?.apiKey ? { apiKey: cfg.apiKey } : {}),
          ...(cfg.obicoToken || before?.obicoToken ? { obicoToken: cfg.obicoToken ?? '' } : {}),
        };
        void window.api
          .secretsSave(cfg.id, keys)
          .then((res) => {
            if (res && !res.ok) {
              set({
                notice: {
                  kind: 'error',
                  text: res.error ?? 'The printer token was not saved in the operating system keychain.',
                },
              });
            }
          })
          .catch(() => undefined);
      }
      startPrintTimer();
      void get().refreshPrinterStatus();
    },

    removePrinter: (id) => {
      set((st) => {
        const printers = st.printers.filter((p) => p.id !== id);
        const active = st.activePrinterId === id ? (printers[0]?.id ?? '') : st.activePrinterId;
        const printerStatuses = { ...st.printerStatuses };
        delete printerStatuses[id];
        const seenBusy = { ...st.seenBusy };
        delete seenBusy[id];
        const printAlerts = { ...st.printAlerts };
        delete printAlerts[id];
        const bedClear = { ...st.bedClear };
        delete bedClear[id];
        const clearing = { ...st.clearing };
        delete clearing[id];
        const failureNotes = { ...st.failureNotes };
        delete failureNotes[id];
        forgetFailureWatch(id);
        forgetPrinterStatus(id);
        return {
          printers,
          activePrinterId: active,
          printStatus: st.activePrinterId === active ? st.printStatus : null,
          printerStatuses,
          seenBusy,
          printAlerts,
          bedClear,
          clearing,
          failureNotes,
          printWatching: active ? st.printWatching : false,
        };
      });
      if (typeof window !== 'undefined' && window.api && typeof window.api.secretsDelete === 'function') {
        void window.api.secretsDelete(id).catch(() => undefined);
      }
      const st = get();
      if (st.activePrinterId) {
        startPrintTimer();
        void st.refreshPrinterStatus();
      } else {
        stopPrintTimer();
      }
    },

    setActivePrinter: (id) => {
      if (!get().printers.some((p) => p.id === id)) return;
      set((st) => ({
        activePrinterId: id,
        printStatus: st.printerStatuses[id] ?? null,
        printWatching: true,
      }));
      startPrintTimer();
      void get().refreshPrinterStatus();
    },

    setFilamentPricePerKg: (v) => {
      if (!Number.isFinite(v)) return;
      set({ filamentPricePerKg: Math.max(0, Math.min(100000, v)) });
    },

    clearPrintHistory: () => set({ printHistory: [] }),

    testPrinter: async (cfg) => {
      try {
        // The same rules as Save: a token without a picked Obico printer, or a Spoolman server without a spool, is not a complete link.
        if (cfg.obicoToken?.trim() && !cfg.obicoPrinterId?.trim()) {
          return { ok: false, error: 'Pick an Obico printer from the list, or clear the Obico token.' };
        }
        if (cfg.spoolmanUrl?.trim() && !cfg.spoolmanSpoolId?.trim()) {
          return { ok: false, error: 'Pick a Spoolman spool from the list, or clear the Spoolman server address.' };
        }
        const res = await window.api.printerTest(cfg);
        const parts: string[] = res.ok ? [res.version ?? ''] : [];
        let failure: string | null = res.ok ? null : (res.error ?? 'The printer did not answer.');
        // Linked services are checked too, so a wrong token or address shows up before saving.
        if (cfg.obicoToken?.trim()) {
          const o = await window.api.obicoTest(cfg.obicoUrl ?? '', cfg.obicoToken);
          if (o.ok) parts.push(o.version ?? '');
          else if (!failure) failure = `The printer answers, but Obico failed: ${o.error ?? 'Obico did not answer.'}`;
        }
        if (cfg.spoolmanUrl?.trim() || cfg.spoolmanSpoolId?.trim()) {
          const s = await window.api.spoolmanTest(cfg.spoolmanUrl ?? '');
          if (s.ok) parts.push(s.version ?? '');
          else if (!failure) failure = `The printer answers, but Spoolman failed: ${s.error ?? 'Spoolman did not answer.'}`;
        }
        if (failure) return { ok: false, error: failure };
        return { ok: true, version: parts.filter(Boolean).join(' \u00b7 ') };
      } catch (err) {
        return { ok: false, error: errText(err) };
      }
    },

    obicoPrinters: async (url, token) => {
      try {
        return await window.api.obicoPrinters(url, token);
      } catch (err) {
        return { ok: false, error: errText(err) };
      }
    },

    spoolmanSpools: async (url) => {
      try {
        return await window.api.spoolmanSpools(url);
      } catch (err) {
        return { ok: false, error: errText(err) };
      }
    },

    spoolmanUse: async (grams) => {
      const st = get();
      const printer = st.printers.find((p) => p.id === st.activePrinterId);
      const spoolId = printer?.spoolmanSpoolId?.trim() ?? '';
      if (!printer || !spoolId) return;
      try {
        const res = await window.api.spoolmanUse(printer.spoolmanUrl ?? '', spoolId, grams);
        if (!res.ok) {
          set({ notice: { kind: 'error', text: res.error ?? 'Spoolman did not save the filament use.' } });
          return;
        }
        const left = typeof res.remainingWeight === 'number' ? ` ${res.remainingWeight.toFixed(1)} g left.` : '';
        set({
          notice: {
            kind: 'info',
            text: `Spoolman: used ${grams.toFixed(1)} g from spool #${spoolId}.${left}`,
          },
        });
        await get().refreshPrinterStatus(printer.id);
      } catch (err) {
        set({ notice: { kind: 'error', text: errText(err) } });
      }
    },

    obicoAction: async (action) => {
      const st = get();
      const printer = st.printers.find((p) => p.id === st.activePrinterId);
      if (!printer) return;
      try {
        const res = await window.api.obicoAction(printer, action);
        if (!res.ok) {
          set({ notice: { kind: 'error', text: res.error ?? 'Obico refused the command.' } });
          return;
        }
        await get().refreshPrinterStatus(printer.id);
        set({
          notice: {
            kind: 'info',
            text: action === 'mute' ? 'Alerts are muted for the rest of this print.' : 'The Obico alert was acknowledged.',
          },
        });
      } catch (err) {
        set({ notice: { kind: 'error', text: errText(err) } });
      }
    },

    sendPrint: async () => {
      const st = get();
      if (st.busy) return;
      const printer = st.printers.find((p) => p.id === st.activePrinterId);
      if (!printer) {
        set({ notice: { kind: 'error', text: 'Add a printer first.' } });
        return;
      }
      const gcode = st.gcode;
      if (!gcode) {
        set({
          notice: { kind: 'error', text: 'Slice the plate first. Then MeshSlice Studio can send the G-code to the printer.' },
        });
        return;
      }
      const fileName = printFileName(st.projectName, st.activePlateName);
      set({ busy: true, busyText: `Sending to ${printer.name}\u2026`, notice: null });
      try {
        const grams = filamentGrams(gcode, st.sliceStats, st.settings.filamentDiameter);
        const cost = jobCost(grams, st.filamentPricePerKg);
        const saved = await saveToLibrary(fileName, gcode, grams, cost);
        const res = await deliver(printer, fileName, gcode, st.settings, grams, cost, saved.fileId);
        if (!res.ok) throw new Error(res.error ?? 'The printer refused the upload.');
        const warn = saved.error ? ` (${saved.error})` : '';
        set({
          busy: false,
          busyText: '',
          notice: {
            kind: 'info',
            text: res.handedOff
              ? `Opened "${fileName}" in Bambu Connect. Start the print there.${warn}`
              : `Sent "${fileName}" to ${printer.name}. The print is starting.${warn}`,
          },
        });
        await get().refreshPrinterStatus(printer.id);
      } catch (err) {
        set({
          busy: false,
          busyText: '',
          notice: { kind: 'error', text: errText(err) },
        });
      }
    },

    refreshPrinterStatus: async (printerId) => {
      const printers = get().printers.filter((p) => !printerId || p.id === printerId);
      if (get().printers.length === 0) {
        stopPrintTimer();
        set({ printStatus: null, printerStatuses: {}, printAlerts: {}, bedClear: {} });
        return;
      }
      await Promise.all(printers.map((p) => refreshPrinter(c, print, p)));
      // Every printer has answered once: stop asking when nothing is going on.
      if (!printerId && !get().printWatching && !anythingRuns(get())) stopPrintTimer();
    },

    startPrintWatch: () => {
      set({ printWatching: true });
      startPrintTimer();
      void get().refreshPrinterStatus();
    },

    stopPrintWatch: () => {
      set({ printWatching: false });
      if (!anythingRuns(get())) stopPrintTimer();
    },
  };
}
