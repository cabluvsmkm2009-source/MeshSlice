// Answers the window about printers: status, control, cameras, the phone view, Obico, Spoolman and saved tokens.
import { app, ipcMain, nativeImage, shell } from 'electron';
import path from 'node:path';
import { safeBambuConnectUrl } from './external-links';
import type {
  ObicoAction,
  PrinterAction,
  PrinterActionResult,
  PrinterConfig,
  PrinterControl,
  PhoneAlert,
  PhoneAlertSettings,
  PhoneInfo,
  PhoneSync,
  FailureCheckResult,
  FailureModelInfo,
  PictureReadResult,
  PrinterSecrets,
  PrinterStatus,
  PrinterTestResult,
  PrinterWebcamResult,
  SecretSaveResult,
  TrayStatus,
} from '../src/shared/api';
import {
  clearPrinterBed,
  fetchPrinterStatus,
  fetchPrinterWebcam,
  printGcode,
  runPrinterAction,
  runPrinterControl,
  testPrinter,
} from './printer';
import { setBambuHost, syncBambuPrinters } from './bambu';
import { CertPins } from './cert-pin';
import { FailureDetector } from './failure-detect';
import { PictureReader } from './picture-reader';
import { PhoneAlerts } from './alerts';
import { PhoneServer } from './phone';
import { logProblem } from './problem-log';
import { PrinterPushHub } from './printer-push';
import { listObicoPrinters, runObicoAction, testObico } from './obico';
import { listSpoolmanSpools, testSpoolman, useSpoolman } from './spoolman';
import { deletePrinterSecret, loadSecrets, savePrinterSecret, type SecretCodec } from './secrets';

/** What the printer part needs from the rest of the main process. */
export interface PrinterHost {
  /** Send a message to the window, when it is open. */
  toWindow: (channel: string, payload: unknown) => void;
  secretsFile: () => string;
  secretCodec: SecretCodec;
  updateTray: (status: TrayStatus) => void;
}

// Everything here stops at will-quit. At before-quit a person can still choose Cancel, and the app goes on.
export function registerPrinterIpc({ toWindow, secretsFile, secretCodec, updateTray }: PrinterHost): void {
  // ---- Printers (OctoPrint / Moonraker) ----

  ipcMain.handle('printer:test', async (_e, cfg: PrinterConfig): Promise<PrinterTestResult> => testPrinter(cfg));

  ipcMain.handle('printer:status', async (_e, cfg: PrinterConfig): Promise<PrinterStatus> => fetchPrinterStatus(cfg));

  ipcMain.handle('printer:webcam', async (_e, cfg: PrinterConfig): Promise<PrinterWebcamResult> => fetchPrinterWebcam(cfg));

  ipcMain.handle('printer:print', async (_e, cfg: PrinterConfig, fileName: string, gcode: string): Promise<PrinterActionResult> => {
    if (typeof gcode !== 'string' || !gcode) {
      return { ok: false, error: 'There is no G-code to send. Slice the plate first.' };
    }
    return printGcode(cfg, String(fileName ?? ''), gcode);
  });

  ipcMain.handle('printer:action', async (_e, cfg: PrinterConfig, action: PrinterAction): Promise<PrinterActionResult> => {
    if (action !== 'pause' && action !== 'resume' && action !== 'cancel') {
      return { ok: false, error: 'Unknown printer command.' };
    }
    return runPrinterAction(cfg, action);
  });

  ipcMain.handle(
    'printer:control',
    async (_e, cfg: PrinterConfig, control: PrinterControl): Promise<PrinterActionResult> => runPrinterControl(cfg, control),
  );

  // ---- Moonraker WebSocket push ----

  const pushHub = new PrinterPushHub((event) => {
    toWindow('printer:push', event);
  });
  ipcMain.on('printer:pushWatch', (_e, printers: PrinterConfig[]) => {
    const list = Array.isArray(printers) ? printers : [];
    pushHub.sync(list);
    syncBambuPrinters(list);
  });
  app.on('will-quit', () => {
    pushHub.stop();
    syncBambuPrinters([]);
  });
  const certPins = new CertPins(path.join(app.getPath('userData'), 'bambu-certs.json'));
  setBambuHost({
    folder: path.join(app.getPath('userData'), 'bambu-connect'),
    openExternal: async (url) => {
      const safe = safeBambuConnectUrl(url);
      if (!safe) throw new Error('The Bambu Connect link is not valid.');
      await shell.openExternal(safe);
    },
    pins: certPins,
  });
  ipcMain.handle('printer:clearBed', async (_e, cfg: PrinterConfig): Promise<PrinterActionResult> => clearPrinterBed(cfg));

  // ---- Failure detection from the camera ----

  const failures = new FailureDetector({
    folder: path.join(app.getPath('userData'), 'models'),
    worker: path.join(__dirname, 'failure-worker.cjs'),
    wasmDir: path.join(__dirname, '..', 'dist'),
    decode: (image, size) => {
      const img = nativeImage.createFromBuffer(image);
      // The model takes a stretched picture, not one with bars.
      return img.isEmpty() ? null : new Uint8Array(img.resize({ width: size, height: size, quality: 'good' }).toBitmap());
    },
  });
  ipcMain.handle('failure:check', async (_e, cfg: PrinterConfig): Promise<FailureCheckResult> => {
    const shot = await fetchPrinterWebcam(cfg);
    if (!shot.ok || !shot.dataUrl) return { ok: false, error: shot.error ?? 'The camera did not send a picture.' };
    return failures.check(shot.dataUrl);
  });
  ipcMain.handle('failure:model', async (): Promise<FailureModelInfo> => failures.info());
  ipcMain.handle(
    'failure:download',
    async (e): Promise<PrinterActionResult> =>
      failures.download((part) => {
        if (!e.sender.isDestroyed()) e.sender.send('failure:progress', part);
      }),
  );
  ipcMain.handle('failure:delete', async (): Promise<void> => failures.remove());
  app.on('will-quit', () => failures.stop());

  // ---- Fix this print: the problem in a saved camera picture ----

  const pictures = new PictureReader({
    folder: path.join(app.getPath('userData'), 'models'),
    worker: path.join(__dirname, 'picture-worker.cjs'),
    wasmDir: path.join(__dirname, '..', 'dist'),
    pieces: (image, columns, rows, size) => {
      const img = nativeImage.createFromBuffer(image);
      const width = Math.floor(img.getSize().width / columns);
      const height = Math.floor(img.getSize().height / rows);
      if (width < 1 || height < 1) return null;
      return Array.from({ length: columns * rows }, (_, i) => {
        const piece = img.crop({ x: (i % columns) * width, y: Math.floor(i / columns) * height, width, height });
        return new Uint8Array(piece.resize({ width: size, height: size, quality: 'good' }).toBitmap());
      });
    },
  });
  ipcMain.handle('picture:model', async (): Promise<FailureModelInfo> => pictures.info());
  ipcMain.handle(
    'picture:download',
    async (e): Promise<PrinterActionResult> =>
      pictures.download((part) => {
        if (!e.sender.isDestroyed()) e.sender.send('picture:progress', part);
      }),
  );
  ipcMain.handle('picture:delete', async (): Promise<void> => pictures.remove());
  ipcMain.handle('picture:read', async (_e, dataUrl: unknown): Promise<PictureReadResult> => pictures.read(dataUrl));
  app.on('will-quit', () => pictures.stop());

  // ---- Phone view on the local network ----

  const phone = new PhoneServer({
    file: path.join(app.getPath('userData'), 'phone.json'),
    codec: secretCodec,
    act: runPrinterAction,
    camera: fetchPrinterWebcam,
    changed: (printerId) => {
      toWindow('printer:push', { printerId });
    },
  });
  const phoneReady = phone.restore();
  ipcMain.handle('phone:info', async (): Promise<PhoneInfo> => {
    await phoneReady;
    return phone.info();
  });
  ipcMain.handle('phone:set', async (_e, on: boolean): Promise<PhoneInfo> => {
    await phoneReady;
    return phone.set(on === true);
  });
  ipcMain.handle('phone:setLan', async (_e, allow: boolean): Promise<PhoneInfo> => {
    await phoneReady;
    return phone.setLan(allow === true);
  });
  ipcMain.handle('phone:newLink', async (): Promise<PhoneInfo> => {
    await phoneReady;
    return phone.newLink();
  });
  ipcMain.on('phone:sync', (_e, state: PhoneSync) => phone.sync(state));
  app.on('will-quit', () => phone.stop());

  // ---- Phone alerts (ntfy) ----

  const alerts = new PhoneAlerts(path.join(app.getPath('userData'), 'phone-alerts.json'), secretCodec);
  const alertsReady = alerts.restore();
  ipcMain.handle('alerts:info', async (): Promise<PhoneAlertSettings> => {
    await alertsReady;
    return alerts.info();
  });
  ipcMain.handle('alerts:set', async (_e, patch: Partial<PhoneAlertSettings>) => {
    await alertsReady;
    return alerts.set(patch && typeof patch === 'object' ? patch : {});
  });
  ipcMain.handle('alerts:test', () => alerts.send({ kind: 'done', title: '', body: '' }, true));
  ipcMain.on('alerts:send', async (_e, alert: PhoneAlert) => {
    await alertsReady;
    if (!alerts.info().on || !alert) return;
    const text = (v: unknown) => (typeof v === 'string' ? v : '');
    const res = await alerts.send({
      kind: alert.kind === 'done' ? 'done' : 'trouble',
      title: text(alert.title),
      body: text(alert.body),
    });
    if (!res.ok) logProblem('phone alert', res.error);
  });

  // ---- Obico (optional failure detection link) ----

  ipcMain.handle('obico:printers', async (_e, url: string, token: string) => listObicoPrinters(String(url ?? ''), String(token ?? '')));

  ipcMain.handle(
    'obico:test',
    async (_e, url: string, token: string): Promise<PrinterTestResult> => testObico(String(url ?? ''), String(token ?? '')),
  );

  ipcMain.handle('obico:action', async (_e, cfg: PrinterConfig, action: ObicoAction): Promise<PrinterActionResult> => {
    if (action !== 'mute' && action !== 'acknowledge') {
      return { ok: false, error: 'Unknown Obico command.' };
    }
    return runObicoAction(cfg, action);
  });

  // ---- Spoolman (optional filament spool link) ----

  ipcMain.handle('spoolman:test', async (_e, url: string): Promise<PrinterTestResult> => testSpoolman(String(url ?? '')));

  ipcMain.handle('spoolman:spools', async (_e, url: string) => listSpoolmanSpools(String(url ?? '')));

  ipcMain.handle('spoolman:use', async (_e, url: string, spoolId: string, grams: number) =>
    useSpoolman(String(url ?? ''), String(spoolId ?? ''), Number(grams)),
  );

  // ---- Printer tokens in the OS keychain and the background tray indicator ----

  ipcMain.handle('secrets:load', async (): Promise<Record<string, PrinterSecrets>> => loadSecrets(secretsFile(), secretCodec));
  ipcMain.handle(
    'secrets:save',
    async (_e, id: string, secrets: PrinterSecrets): Promise<SecretSaveResult> =>
      savePrinterSecret(secretsFile(), secretCodec, String(id ?? ''), secrets),
  );
  ipcMain.handle('secrets:delete', async (_e, id: string): Promise<void> => deletePrinterSecret(secretsFile(), String(id ?? '')));
  ipcMain.on('tray:status', (_e, raw: unknown) => {
    if (!raw || typeof raw !== 'object') return;
    const s = raw as Record<string, unknown>;
    const tone = s.tone === 'ok' || s.tone === 'busy' || s.tone === 'warn' ? s.tone : 'off';
    updateTray({
      printerName: typeof s.printerName === 'string' ? s.printerName.slice(0, 80) : '',
      text: typeof s.text === 'string' ? s.text.slice(0, 80) : '',
      watching: s.watching === true,
      tone,
    });
  });
}
