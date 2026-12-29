// Store actions for printers, print jobs, status, watching and history.
import { printFileName, type PrintJob } from '../shared/print';
import type { PrinterConfig, PrinterStatus } from '../shared/api';
import { filamentGrams, jobCost } from '../core/printInfo';
import { evaluateWatchdog, newWatchdogState, type WatchdogState } from '../core/printWatchdog';
import { type AppState } from './store-types';
import type { StoreApi } from './store-core';
import { keepBedClear } from '../core/farmQueue';
import { isOtherFile } from '../core/machineMatch';
import { notifyUser, printRefreshOnce, startPrintTimer, stopPrintTimer } from './store-print-runtime';
import { errText, labelMachine, type JobContext, type PrintHelpers } from './store-print-shared';
import { gramsUsed, takeFromSpool } from '../core/spools';
import { beginClearing, runClearing } from './store-clearing';
import { forgetFailureWatch, pauseFailedPrint, runFailureChecks } from './store-failure';

/** Latest watchdog state per printer id. */
const watchdogs: Record<string, WatchdogState> = {};
/** Time in which a printer must show a job it was sent. */
const START_MS = 8000;
/** Last progress seen per open job, for the filament of a print that stops early. */
const lastProgress = new Map<string, number>();

/** True while auto-start holds a confirmed bed: polling must go on, or a print started elsewhere goes unseen. */
function waitingForQueue(st: Pick<AppState, 'autoDispatch' | 'bedClear' | 'clearing'>): boolean {
  return st.autoDispatch && Object.keys(st.bedClear).length + Object.keys(st.clearing).length > 0;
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
  const { saveToLibrary, deliver, claimHandOff, getJobContext, deleteJobContext } = print;

  return {
    savePrinter: (cfg) => {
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
        const printerStatuses = { ...st.printerStatuses };
        delete printerStatuses[id];
        const printAlerts = { ...st.printAlerts };
        delete printAlerts[id];
        const bedClear = { ...st.bedClear };
        delete bedClear[id];
        const clearing = { ...st.clearing };
        delete clearing[id];
        const failureNotes = { ...st.failureNotes };
        delete failureNotes[id];
        forgetFailureWatch(id);
        delete watchdogs[id];
        return {
          printers,
          activePrinterId: active,
          printStatus: st.activePrinterId === active ? st.printStatus : null,
          printerStatuses,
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
        await get().refreshPrinterStatus();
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
        await get().refreshPrinterStatus();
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
      const gcode = st.gcode && labelMachine(st, st.gcode);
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
        await get().refreshPrinterStatus();
      } catch (err) {
        set({
          busy: false,
          busyText: '',
          notice: { kind: 'error', text: errText(err) },
        });
      }
    },

    refreshPrinterStatus: () =>
      printRefreshOnce(async () => {
        const st = get();
        const printers = st.printers;
        if (printers.length === 0) {
          stopPrintTimer();
          set({ printStatus: null, printerStatuses: {}, printAlerts: {}, bedClear: {} });
          return;
        }
        const askedAt = Date.now();
        const entries = await Promise.all(
          printers.map(async (p) => {
            try {
              const status = await window.api.printerStatus(p);
              return [p.id, status] as const;
            } catch (err) {
              return [
                p.id,
                {
                  state: 'offline' as const,
                  stateText: '',
                  fileName: '',
                  progress: 0,
                  layer: null,
                  layers: null,
                  nozzleTemp: null,
                  nozzleTarget: null,
                  bedTemp: null,
                  bedTarget: null,
                  timeElapsed: null,
                  timeRemaining: null,
                  error: errText(err),
                },
              ] as const;
            }
          }),
        );
        const statuses: Record<string, PrinterStatus> = {};
        for (const [id, status] of entries) {
          const p = get().printers.find((x) => x.id === id);
          if (!p) continue;
          statuses[id] = status;
          // A print that a person started in Bambu Connect.
          const active = status.state === 'printing' || status.state === 'paused';
          if (p.kind === 'bambu' && active && !get().printHistory.some((j) => j.state === 'printing' && j.printerId === id)) {
            claimHandOff(p, status.fileName);
          }
        }
        const cur = get();
        const prevStatuses = cur.printerStatuses;
        const now = Date.now();
        let history = cur.printHistory;
        let notice: AppState['notice'] = null;
        const alerts: Record<string, string> = { ...cur.printAlerts };
        let webcamFrame = cur.printWebcamFrame;
        let activeIsActive = false;
        let activeIsPaused = false;
        const activeId = cur.activePrinterId;
        const pendingSave: { job: PrintJob; printer: PrinterConfig; ctx: JobContext; ended: 'error' | 'cancelled' | 'completed'; status: PrinterStatus; frame: string | null }[] = [];
        const finished: PrinterConfig[] = [];
        const obicoFailed: PrinterConfig[] = [];

        for (const printer of cur.printers) {
          const status = statuses[printer.id];
          if (!status) continue;
          const isActivePrinter = printer.id === activeId;
          const prev = isActivePrinter
            ? (cur.printStatus ?? prevStatuses[printer.id] ?? null)
            : (prevStatuses[printer.id] ?? null);
          const isActive = status.state === 'printing' || status.state === 'paused';
          const wasActive = prev?.state === 'printing' || prev?.state === 'paused';
          let openJob = history.find(
            (j) => j.state === 'printing' && (j.printerId ? j.printerId === printer.id : j.printerName === printer.name),
          );

          // First look at a print that ran when the app closed. The printer may have finished it, or have another file by now.
          const firstLook = openJob?.restored === true && status.state !== 'offline';
          if (openJob && firstLook) {
            const other = isOtherFile(openJob.fileName, status.fileName);
            const { restored: _, ...seen } = openJob;
            const next: PrintJob = other ? { ...seen, state: 'cancelled', endedAt: now } : seen;
            history = history.map((j) => (j.id === next.id ? next : j));
            openJob = other ? undefined : next;
          }

          // This status can be older than the job: one slow printer holds up the answers of all.
          const tooOld = !!openJob && openJob.startedAt >= askedAt;
          if (isActive && openJob && !tooOld) lastProgress.set(openJob.id, status.progress);

          // Built-in failure checks work without Obico or any account.
          const wd = watchdogs[printer.id] ?? newWatchdogState();
          const checked = evaluateWatchdog(
            wd,
            {
              key: `${printer.id}|${status.fileName}`,
              state: status.state,
              progress: Math.round(status.progress * 10) / 10,
              layer: status.layer,
              nozzleTemp: status.nozzleTemp,
              nozzleTarget: status.nozzleTarget,
              error: status.error,
            },
            now,
          );
          watchdogs[printer.id] = checked.state;
          if (checked.alert) alerts[printer.id] = checked.alert;
          else delete alerts[printer.id];
          if (checked.raised) {
            notice = { kind: 'error', text: `Built-in check on ${printer.name}: ${checked.alert}` };
            notifyUser(`Check the print on ${printer.name}`, checked.alert);
          }

          // Network loss: keep polling in the background and tell the user once when the link drops.
          if (status.state === 'offline' && prev && prev.state !== 'offline' && cur.printWatching) {
            notice = {
              kind: 'error',
              text: `Lost connection to ${printer.name}. MeshSlice Studio will reconnect when the printer is back.`,
            };
            notifyUser(`Lost connection to ${printer.name}`, 'MeshSlice Studio will keep trying in the background.');
          }

          // Obico failure detection: tell the user once when an alert or an Obico pause starts.
          const ob = status.obico;
          if (ob && !ob.error) {
            if (ob.alerted && !prev?.obico?.alerted) {
              if (printer.failureWatch && status.state === 'printing') obicoFailed.push(printer);
              notice = {
                kind: 'error',
                text: `Obico detected a possible print failure on ${printer.name}. Check the print before you go on.`,
              };
              notifyUser(
                `Possible print failure on ${printer.name}`,
                status.fileName || 'Obico detected a problem with the current print.',
              );
            } else if (ob.pausedByObico && status.state === 'paused' && !prev?.obico?.pausedByObico) {
              notice = {
                kind: 'error',
                text: `Obico paused the print on ${printer.name} because it detected a possible failure.`,
              };
              notifyUser(
                `Obico paused the print on ${printer.name}`,
                status.fileName || 'A possible print failure was detected.',
              );
            }
          }

          // A printer needs a moment to begin. Until then it can still show the end of the print before.
          const notYet = !!openJob && (tooOld || (!lastProgress.has(openJob.id) && now - openJob.startedAt <= START_MS));
          let ended: PrintJob['state'] | null = null;
          if (notYet && status.state === 'idle') {
            // Wait for the next status.
          } else if (wasActive && !isActive && status.state !== 'offline' && !status.busy) {
            ended = status.state === 'error' ? 'error' : status.progress >= 99 ? 'completed' : 'cancelled';
          } else if (openJob && status.state === 'error') {
            ended = 'error';
          } else if (openJob && status.state === 'idle' && !status.busy) {
            // Finished too fast for a poll to see it running, or it never started.
            ended = status.progress >= 99 ? 'completed' : 'cancelled';
          }
          let endFrame: string | null = null;
          if (isActivePrinter) {
            activeIsActive = isActive;
            activeIsPaused = status.state === 'paused';
          }
          if (ended) {
            const finalState = ended;
            const jobIdEnded = openJob?.id;
            history = history.map((j) =>
              j.id === jobIdEnded ? { ...j, state: finalState, endedAt: now } : j,
            );
            const label =
              finalState === 'completed'
                ? 'Print finished'
                : finalState === 'error'
                  ? 'Print stopped with an error'
                  : 'Print stopped';
            const name = status.fileName || openJob?.fileName || 'job';
            notice = {
              kind: finalState === 'completed' ? 'info' : 'error',
              text: `${label}: ${name} on ${printer.name}.${
                !cur.autoDispatch || cur.printQueue.length === 0
                  ? ''
                  : finalState === 'completed' && openJob && !firstLook && printer.autoClear
                    ? ' The printer clears its bed now.'
                    : ' Clear the bed, then click Bed is clear in Farm to start the next queued job.'
              }`,
            };
            notifyUser(`${label} on ${printer.name}`, name);
            // A print that ended while the app was closed: somebody may have been at the printer since.
            if (finalState === 'completed' && openJob && !firstLook) finished.push(printer);
          }
          // Take webcam snapshots at app level too: while printing for a fresh frame, and at the
          // end of a failed or cancelled job even when the Print dialog is closed.
          if (
            typeof window.api?.printerWebcam === 'function' &&
            ((isActivePrinter && isActive) || (ended !== null && ended !== 'completed'))
          ) {
            try {
              const shot = await window.api.printerWebcam(printer);
              if (shot.ok && shot.dataUrl) {
                endFrame = shot.dataUrl;
                if (isActivePrinter || !webcamFrame) webcamFrame = shot.dataUrl;
              }
            } catch {
              // Keep the last frame when the camera does not answer.
            }
          }
          // Fix this print: a stopped, failed or cancelled job saves its G-code, settings, layer and webcam frame.
          if (ended && ended !== 'completed' && openJob) {
            const ctx = getJobContext(openJob.id);
            if (ctx) {
              pendingSave.push({ job: openJob, printer, ctx, ended, status, frame: endFrame });
            }
          } else if (ended === 'completed' && openJob) {
            deleteJobContext(openJob.id);
          }
          // Subtract the filament once, when the print ends. A stopped print used a part of it.
          const used = ended && openJob ? gramsUsed(openJob.grams, ended, lastProgress.get(openJob.id) ?? 0) : 0;
          if (ended && openJob) lastProgress.delete(openJob.id);
          if (ended && openJob && used > 0) {
            const spoolId = (openJob.spoolId ?? '').trim();
            const localSpool = get().spools.find((s) => s.id === openJob.localSpoolId);
            const about = ended === 'completed' ? '' : 'about ';
            if (!spoolId && localSpool) {
              set((s) => ({ spools: takeFromSpool(s.spools, localSpool.id, used) }));
              history = history.map((j) => (j.id === openJob.id ? { ...j, usedGrams: used } : j));
              const left = get().spools.find((s) => s.id === localSpool.id)?.remainingGrams ?? 0;
              if (notice) notice = { ...notice, text: `${notice.text} Used ${about}${used.toFixed(1)} g of ${localSpool.name}, ${left.toFixed(0)} g left.` };
            }
            if (spoolId) {
              try {
                const result = await window.api.spoolmanUse(printer.spoolmanUrl ?? '', spoolId, used);
                if (result.ok) {
                  history = history.map((j) => (j.id === openJob.id ? { ...j, spoolId, spoolDeducted: true, usedGrams: used } : j));
                  const left = typeof result.remainingWeight === 'number' ? `, ${result.remainingWeight.toFixed(1)} g left` : '';
                  const baseText: string = notice?.text ?? `Print finished: ${status.fileName || openJob.fileName} on ${printer.name}.`;
                  notice = {
                    kind: notice?.kind ?? 'info',
                    text: `${baseText} Spoolman: used ${about}${used.toFixed(1)} g from spool #${spoolId}${left}.`,
                  };
                } else {
                  notice = {
                    kind: 'error',
                    text: `Spoolman: ${result.error ?? 'the filament use was not saved.'} The use of ${used.toFixed(1)} g was not subtracted.`,
                  };
                }
              } catch (err) {
                notice = {
                  kind: 'error',
                  text: `Spoolman: ${errText(err)} The use of ${used.toFixed(1)} g was not subtracted.`,
                };
              }
            }
          }
        }

        const activeStatus = cur.printers.some((p) => p.id === activeId) ? statuses[activeId] ?? null : null;
        const updates: Partial<AppState> = {
          printerStatuses: statuses,
          printStatus: activeStatus,
          printAlerts: alerts,
        };
        if (webcamFrame !== cur.printWebcamFrame) updates.printWebcamFrame = webcamFrame;
        if (notice) updates.notice = notice;
        // Read the confirmations now, not from the start of this check: a print may have used one up since.
        // The same goes for jobs sent since: only the jobs that changed here are replaced.
        const byId = history === cur.printHistory ? null : new Map(history.map((j) => [j.id, j]));
        set((st) => ({
          ...updates,
          ...(byId ? { printHistory: st.printHistory.map((j) => byId.get(j.id) ?? j) } : {}),
          bedClear: keepBedClear(st.bedClear, statuses, now),
        }));
        for (const printer of finished) beginClearing(c, printer, alerts[printer.id] ?? '');
        runClearing(c, statuses);
        for (const printer of obicoFailed) void pauseFailedPrint(c, printer, 'Obico sees what looks like a failed print.');
        runFailureChecks(c, statuses);

        for (const item of pendingSave) {
          deleteJobContext(item.job.id);
          const layer = typeof item.status.layer === 'number' && item.status.layer >= 0 ? item.status.layer : null;
          const lh = Math.max(0.02, item.ctx.settings.layerHeight);
          const first = Math.max(0.02, Math.min(item.ctx.settings.firstLayerHeight, 2));
          const failureHeight = layer !== null && layer > 0 ? first + (layer - 1) * lh : null;
          void get().savePrintOutcome({
            printerName: item.printer.name,
            fileName: item.status.fileName || item.job.fileName,
            state: item.ended === 'error' ? 'failed' : 'cancelled',
            failureHeight,
            failureLayer: layer,
            totalLayers: typeof item.status.layers === 'number' ? item.status.layers : null,
            gcode: item.ctx.gcode,
            settings: item.ctx.settings,
            spoolId: item.ctx.spoolId,
            webcamFrame: item.frame ?? webcamFrame,
            obicoAlert: !!(item.status.obico?.alerted || item.status.obico?.pausedByObico),
            notes: '',
          });
        }

        const stillOpen = history.some((j) => j.state === 'printing');
        const anyActive = Object.values(statuses).some((s) => s.state === 'printing' || s.state === 'paused');
        if (!activeIsActive && !activeIsPaused && !cur.printWatching && !stillOpen && !anyActive && !waitingForQueue(get())) stopPrintTimer();

        if (get().autoDispatch && get().printQueue.length > 0) {
          void get().dispatchQueueJob();
        }
      }),

    startPrintWatch: () => {
      set({ printWatching: true });
      startPrintTimer();
      void get().refreshPrinterStatus();
    },

    stopPrintWatch: () => {
      set({ printWatching: false });
      const st = get();
      const anyActive = Object.values(st.printerStatuses).some((s) => s.state === 'printing' || s.state === 'paused');
      const active = st.printStatus?.state === 'printing' || st.printStatus?.state === 'paused';
      const openJob = st.printHistory.some((j) => j.state === 'printing');
      if (!active && !anyActive && !openJob && !waitingForQueue(st)) stopPrintTimer();
    },
  };
}
