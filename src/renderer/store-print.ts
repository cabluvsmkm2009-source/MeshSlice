// Store actions for printers, print jobs, status and history.
import { printFileName, type PrintJob } from '../shared/print';
import { filamentGrams, jobCost } from '../core/printInfo';
import { MAX_HISTORY } from './persist';
import { type AppState } from './store-types';
import type { StoreApi } from './store-core';
import { notifyUser, printRefreshOnce, startPrintTimer, stopPrintTimer } from './store-print-runtime';
import type { PrintSettings } from '../core/types';

/** G-code and settings of jobs sent in this session, kept for a saved failure outcome. */
interface JobContext {
  gcode: string;
  settings: PrintSettings;
  spoolId: string;
}
const jobContexts = new Map<string, JobContext>();

export function createPrintActions(c: StoreApi): Pick<AppState, 'savePrinter' | 'removePrinter' | 'setActivePrinter' | 'setFilamentPricePerKg' | 'clearPrintHistory' | 'testPrinter' | 'obicoPrinters' | 'spoolmanSpools' | 'spoolmanUse' | 'obicoAction' | 'sendPrint' | 'refreshPrinterStatus' | 'startPrintWatch' | 'stopPrintWatch' | 'printerAction'> {
  const { set, get } = c;
  return {
    savePrinter: (cfg) => {
      set((st) => {
        const exists = st.printers.some((p) => p.id === cfg.id);
        const printers = exists ? st.printers.map((p) => (p.id === cfg.id ? cfg : p)) : [...st.printers, cfg];
        return {
          printers,
          activePrinterId: cfg.id,
          printStatus: null,
          printWatching: true,
          notice: { kind: 'info', text: `Saved printer "${cfg.name}".` },
        };
      });
      // Tokens go to the OS keychain (main process), never to page storage.
      if (typeof window !== 'undefined' && window.api && typeof window.api.secretsSave === 'function') {
        void window.api
          .secretsSave(cfg.id, { apiKey: cfg.apiKey, obicoToken: cfg.obicoToken ?? '' })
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
        return {
          printers,
          activePrinterId: active,
          printStatus: st.activePrinterId === active ? st.printStatus : null,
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
      set({ activePrinterId: id, printStatus: null, printWatching: true });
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
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },

    obicoPrinters: async (url, token) => {
      try {
        return await window.api.obicoPrinters(url, token);
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },

    spoolmanSpools: async (url) => {
      try {
        return await window.api.spoolmanSpools(url);
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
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
        set({ notice: { kind: 'info', text: `Spoolman: used ${grams.toFixed(1)} g from spool #${spoolId}.${left}` } });
        await get().refreshPrinterStatus();
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : String(err) } });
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
        await get().refreshPrinterStatus();
        set({
          notice: {
            kind: 'info',
            text: action === 'mute' ? 'Alerts are muted for the rest of this print.' : 'The Obico alert was acknowledged.',
          },
        });
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : String(err) } });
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
        const res = await window.api.printerPrint(printer, fileName, gcode);
        if (!res.ok) throw new Error(res.error ?? 'The printer refused the upload.');
        const cur = get();
        const grams = filamentGrams(gcode, cur.sliceStats, cur.settings.filamentDiameter);
        const job: PrintJob = {
          id: `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          printerId: printer.id,
          printerName: printer.name,
          fileName,
          startedAt: Date.now(),
          endedAt: null,
          state: 'printing',
          grams,
          cost: jobCost(grams, cur.filamentPricePerKg),
          ...(printer.spoolmanSpoolId?.trim() ? { spoolId: printer.spoolmanSpoolId.trim() } : {}),
        };
        jobContexts.set(job.id, {
          gcode,
          settings: { ...cur.settings },
          spoolId: job.spoolId ?? '',
        });
        while (jobContexts.size > 20) {
          const oldest = jobContexts.keys().next().value;
          if (oldest === undefined) break;
          jobContexts.delete(oldest);
        }
        set({
          busy: false,
          busyText: '',
          printWatching: true,
          printHistory: [job, ...cur.printHistory].slice(0, MAX_HISTORY),
          notice: { kind: 'info', text: `Sent "${fileName}" to ${printer.name}. The print is starting.` },
        });
        startPrintTimer();
        void get().refreshPrinterStatus();
      } catch (err) {
        set({
          busy: false,
          busyText: '',
          notice: { kind: 'error', text: err instanceof Error ? err.message : String(err) },
        });
      }
    },

    refreshPrinterStatus: () =>
      printRefreshOnce(async () => {
        const st = get();
        const printer = st.printers.find((p) => p.id === st.activePrinterId);
        if (!printer) {
          stopPrintTimer();
          set({ printStatus: null });
          return;
        }
        const prev = st.printStatus;
        const status = await window.api.printerStatus(printer);
        const cur = get();
        if (cur.activePrinterId !== printer.id) return;
        const isActive = status.state === 'printing' || status.state === 'paused';
        const wasActive = prev?.state === 'printing' || prev?.state === 'paused';
        // Match by printer id: a renamed printer, or a second printer with the same name, keeps its own job.
        const openJob = cur.printHistory.find(
          (j) => j.state === 'printing' && (j.printerId ? j.printerId === printer.id : j.printerName === printer.name),
        );
        const updates: Partial<AppState> = { printStatus: status };

        // Network loss: keep polling in the background and tell the user once when the link drops.
        if (status.state === 'offline' && prev && prev.state !== 'offline' && cur.printWatching) {
          updates.notice = {
            kind: 'error',
            text: `Lost connection to ${printer.name}. MeshSlice Studio will reconnect when the printer is back.`,
          };
          notifyUser(`Lost connection to ${printer.name}`, 'MeshSlice Studio will keep trying in the background.');
        }

        // Obico failure detection: tell the user once when an alert or an Obico pause starts.
        const ob = status.obico;
        if (ob && !ob.error) {
          if (ob.alerted && !prev?.obico?.alerted) {
            updates.notice = {
              kind: 'error',
              text: `Obico detected a possible print failure on ${printer.name}. Check the print before you go on.`,
            };
            notifyUser(
              `Possible print failure on ${printer.name}`,
              status.fileName || 'Obico detected a problem with the current print.',
            );
          } else if (ob.pausedByObico && status.state === 'paused' && !prev?.obico?.pausedByObico) {
            updates.notice = {
              kind: 'error',
              text: `Obico paused the print on ${printer.name} because it detected a possible failure.`,
            };
            notifyUser(
              `Obico paused the print on ${printer.name}`,
              status.fileName || 'A possible print failure was detected.',
            );
          }
        }

        let ended: PrintJob['state'] | null = null;
        if (wasActive && !isActive && status.state !== 'offline') {
          ended = status.state === 'error' ? 'error' : status.progress >= 99 ? 'completed' : 'cancelled';
        } else if (openJob && status.state === 'error') {
          ended = 'error';
        } else if (openJob && status.state === 'idle' && (status.progress >= 99 || Date.now() - openJob.startedAt > 8000)) {
          // Finished too fast for a poll to see it running, or it never started.
          ended = status.progress >= 99 ? 'completed' : 'cancelled';
        }
        if (ended) {
          const finalState: PrintJob['state'] = ended;
          updates.printHistory = cur.printHistory.map((j) =>
            j.id === openJob?.id ? { ...j, state: finalState, endedAt: Date.now() } : j,
          );
          const label =
            finalState === 'completed'
              ? 'Print finished'
              : finalState === 'error'
                ? 'Print stopped with an error'
                : 'Print stopped';
          const name = status.fileName || openJob?.fileName || 'job';
          updates.notice = {
            kind: finalState === 'completed' ? 'info' : 'error',
            text: `${label}: ${name} on ${printer.name}.`,
          };
          notifyUser(`${label} on ${printer.name}`, name);
        }
        // Take webcam snapshots at app level too: while printing for a fresh frame, and at the
        // end of a failed or cancelled job even when the Print dialog is closed.
        let endWebcamFrame: string | null = cur.printWebcamFrame;
        if (
          typeof window.api.printerWebcam === 'function' &&
          (isActive || (ended !== null && ended !== 'completed'))
        ) {
          try {
            const shot = await window.api.printerWebcam(printer);
            if (shot.ok && shot.dataUrl) {
              endWebcamFrame = shot.dataUrl;
              updates.printWebcamFrame = shot.dataUrl;
            }
          } catch {
            // Keep the last frame when the camera does not answer.
          }
        }
        set(updates);
        // Fix this print: a stopped, failed or cancelled job saves its G-code, settings, layer and webcam frame.
        if (ended && ended !== 'completed' && openJob) {
          const ctx = jobContexts.get(openJob.id);
          jobContexts.delete(openJob.id);
          if (ctx) {
            const layer = typeof status.layer === 'number' && status.layer >= 0 ? status.layer : null;
            const lh = Math.max(0.02, ctx.settings.layerHeight);
            const first = Math.max(0.02, Math.min(ctx.settings.firstLayerHeight, 2));
            const failureHeight = layer !== null && layer > 0 ? first + (layer - 1) * lh : null;
            void get().savePrintOutcome({
              printerName: printer.name,
              fileName: status.fileName || openJob.fileName,
              state: ended === 'error' ? 'failed' : 'cancelled',
              failureHeight,
              failureLayer: layer,
              totalLayers: typeof status.layers === 'number' ? status.layers : null,
              gcode: ctx.gcode,
              settings: ctx.settings,
              spoolId: ctx.spoolId,
              webcamFrame: endWebcamFrame,
              obicoAlert: !!(status.obico?.alerted || status.obico?.pausedByObico),
              notes: '',
            });
          }
        } else if (ended === 'completed' && openJob) {
          jobContexts.delete(openJob.id);
        }
        // Spoolman: subtract the filament used from the linked spool once, when the print finishes.
        if (ended === 'completed' && openJob && openJob.grams !== null && openJob.grams > 0) {
          // Only the spool that was linked when the job was sent is charged.
          const spoolId = (openJob.spoolId ?? '').trim();
          if (spoolId) {
            const used = openJob.grams;
            const result = await window.api.spoolmanUse(printer.spoolmanUrl ?? '', spoolId, used);
            const now = get();
            if (result.ok) {
              const left =
                typeof result.remainingWeight === 'number' ? `, ${result.remainingWeight.toFixed(1)} g left` : '';
              const baseText =
                updates.notice?.text ?? `Print finished: ${status.fileName || openJob.fileName} on ${printer.name}.`;
              set({
                printHistory: now.printHistory.map((j) =>
                  j.id === openJob.id ? { ...j, spoolId, spoolDeducted: true } : j,
                ),
                notice: {
                  kind: 'info',
                  text: `${baseText} Spoolman: used ${used.toFixed(1)} g from spool #${spoolId}${left}.`,
                },
              });
            } else {
              set({
                notice: {
                  kind: 'error',
                  text: `Spoolman: ${result.error ?? 'the filament use was not saved.'} The use of ${used.toFixed(1)} g was not subtracted.`,
                },
              });
            }
          }
        }
        const stillOpen = (updates.printHistory ?? cur.printHistory).some((j) => j.state === 'printing');
        if (!isActive && !cur.printWatching && !stillOpen) stopPrintTimer();
      }),

    startPrintWatch: () => {
      set({ printWatching: true });
      startPrintTimer();
      void get().refreshPrinterStatus();
    },

    stopPrintWatch: () => {
      set({ printWatching: false });
      const st = get();
      const active = st.printStatus?.state === 'printing' || st.printStatus?.state === 'paused';
      const openJob = st.printHistory.some((j) => j.state === 'printing');
      if (!active && !openJob) stopPrintTimer();
    },

    printerAction: async (action) => {
      const st = get();
      const printer = st.printers.find((p) => p.id === st.activePrinterId);
      if (!printer) return;
      try {
        const res = await window.api.printerAction(printer, action);
        if (!res.ok) {
          set({ notice: { kind: 'error', text: res.error ?? 'The printer refused the command.' } });
          return;
        }
        await get().refreshPrinterStatus();
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : String(err) } });
      }
    }
  };
}
