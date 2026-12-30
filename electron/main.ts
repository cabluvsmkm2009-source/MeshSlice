import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, safeStorage, session, shell, Tray } from 'electron';
import type { OpenDialogOptions, OpenDialogReturnValue } from 'electron';
import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  UpdateAsset,
  Export3mfRequest,
  ExternalSlicer,
  FontFile,
  ExternalSliceRequest,
  CadExportItem,
  MenuAction,
  ExternalSliceResponse,
  OrcaReply,
  ExportFile,
  OpenedFile,
  ObicoAction,
  OpenedProject,
  OpenScadRenderRequest,
  PrinterAction,
  PrinterActionResult,
  PrinterConfig,
  PrinterControl,
  LibraryListResult,
  LibraryReadResult,
  LibrarySaveResult,
  PrintOutcomeInput,
  PrintOutcomeListResult,
  PrintOutcomeSaveResult,
  PhoneInfo,
  PhoneSync,
  FailureCheckResult,
  FailureModelInfo,
  PrinterSecrets,
  PrinterStatus,
  PrinterTestResult,
  PrinterWebcamResult,
  SecretSaveResult,
  TrayStatus,
  SaveFilesResult,
  SlicerDownloadInfo,
  SlicerDownloadResult,
} from '../src/shared/api';
import type { ExternalEngine } from '../src/core/types';
import { detectExternalSlicers, runExternalSlicer } from './external-slicer';
import { orcaProfilesFor, type OrcaProfiles } from './orca-profiles';
import { downloadSlicer, slicerDownloadInfo } from './slicer-download';
import { deleteFont, readFont, saveFont } from './fonts';
import { parseStepInMain, setStepWasmPath } from './step';
import { detectOpenScad, renderOpenScad } from './openscad';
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
import type { CadFeature } from '../src/core/cadPart';
import { CadEngine } from './cad-host';
import { FailureDetector } from './failure-detect';
import { PhoneServer } from './phone';
import { PrinterPushHub } from './printer-push';
import { deleteLibraryFile, listLibrary, readLibraryFile, saveLibraryFile } from './library';
import { decodeProjectFile, encodeProjectFile } from '../src/shared/projectCodec';
import { listObicoPrinters, runObicoAction, testObico } from './obico';
import { listSpoolmanSpools, testSpoolman, useSpoolman } from './spoolman';
import {
  checkForUpdate,
  cleanUpdateParts,
  downloadUpdate,
  installUpdate,
  installerExtensionError,
  isAllowedUpdateUrl,
  UpdateCheckGuard,
} from './updater';
import { plateWriter } from './plate-files';
import { buildPlate3mf } from './three-mf';
import { writeFileSafe } from './safe-write';
import { clearRecovery, readRecovery, recoveryPath, saveRecovery } from './recovery';
import { isKnownProject, rememberProject } from './project-paths';
import { readUpdateFeedUrl, saveUpdateFeedUrl } from './update-feed';
import { buildMenuTemplate } from './app-menu';
import { deletePrinterSecret, loadSecrets, savePrinterSecret, type SecretCodec } from './secrets';
import { deleteOutcome, listOutcomes, saveOutcome } from './outcomes';
import { rememberSentJob, sentJobs } from './sent-jobs';

const isDev = !!process.env.VITE_DEV_SERVER_URL;
const devOrigin = isDev && process.env.VITE_DEV_SERVER_URL ? new URL(process.env.VITE_DEV_SERVER_URL).origin : '';
const indexFile = path.join(__dirname, '..', 'dist', 'index.html');

/** True only for the MeshSlice page: the dev server in development, or the built index.html. */
function isAppUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (isDev) return url.origin === devOrigin;
  if (url.protocol !== 'file:') return false;
  try {
    return path.resolve(fileURLToPath(url)) === path.resolve(indexFile);
  } catch {
    return false;
  }
}

// Set by the renderer when the plate has unsaved changes.
let dirty = false;
let forceClose = false;

// Background printer watch and tray indicator.
let mainWindow: BrowserWindow | null = null;
let appTray: Tray | null = null;
let trayStatus: TrayStatus = { printerName: '', text: '', watching: false, tone: 'off' };
let quitting = false;

// Tokens are encrypted by the OS keychain before they reach the disk. On Linux the
// basic_text backend is refused because it is not a real keyring.
const secretCodec: SecretCodec = {
  available: async () => {
    try {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) return false;
      if (process.platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function') {
        const backend = safeStorage.getSelectedStorageBackend();
        if (backend === 'basic_text' || backend === 'unknown') return false;
      }
      return true;
    } catch {
      return false;
    }
  },
  encrypt: async (text) => (await safeStorage.encryptStringAsync(text)).toString('base64'),
  decrypt: async (data) => {
    try {
      return (await safeStorage.decryptStringAsync(Buffer.from(data, 'base64'))).result;
    } catch {
      return null;
    }
  },
};

function secretsFile(): string {
  return path.join(app.getPath('userData'), 'printer-secrets.json');
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function trayMenu(): Menu {
  const state = trayStatus.watching
    ? `${trayStatus.printerName || 'Printer'}: ${trayStatus.text || 'Watching'}`
    : 'No printer set up';
  return Menu.buildFromTemplate([
    { label: state, enabled: false },
    { type: 'separator' },
    { label: 'Show MeshSlice Studio', click: () => showMainWindow() },
    { label: 'Quit MeshSlice Studio', click: () => { quitting = true; app.quit(); } },
  ]);
}

function createTray(): void {
  if (appTray) return;
  try {
    const icon = nativeImage.createFromPath(path.join(__dirname, 'icon.png')).resize({ width: 18, height: 18 });
    appTray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
    appTray.setToolTip('MeshSlice Studio');
    appTray.setContextMenu(trayMenu());
    appTray.on('click', () => showMainWindow());
  } catch {
    // A tray is not available in every desktop session; the top bar still shows the state.
    appTray = null;
  }
}

function updateTray(status: TrayStatus): void {
  trayStatus = status;
  if (!appTray) return;
  const tip = status.printerName ? `MeshSlice Studio · ${status.printerName}: ${status.text}` : 'MeshSlice Studio';
  appTray.setToolTip(tip);
  if (process.platform === 'darwin') {
    appTray.setTitle(status.watching && status.tone !== 'off' && status.text ? status.text.slice(0, 12) : '');
  }
  appTray.setContextMenu(trayMenu());
}

function createWindow(): BrowserWindow {
  // A new window starts with a clean editor; flags from an earlier window do not carry over.
  dirty = false;
  forceClose = false;
  const win = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#101319',
    title: 'MeshSlice Studio',
    icon: path.join(__dirname, 'icon.png'),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // The printer checks run in the page and must keep their pace while the window is hidden.
      backgroundThrottling: false,
    },
  });

  if (isDev) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL as string);
    win.webContents.openDevTools({ mode: 'detach' });
  } else {
    win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });

  // The window shows only the MeshSlice page. A link, redirect or frame cannot load another page.
  win.webContents.on('will-navigate', (e, url) => {
    if (!isAppUrl(url)) e.preventDefault();
  });
  win.webContents.on('will-redirect', (e, url) => {
    if (!isAppUrl(url)) e.preventDefault();
  });
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());

  mainWindow = win;
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  // Ask before a window with unsaved work is closed.
  win.on('close', (e) => {
    // With a printer set up, closing the window hides it to the tray so watching goes on.
    if (!quitting && trayStatus.watching) {
      e.preventDefault();
      win.hide();
      return;
    }
    if (forceClose || !dirty) return;
    e.preventDefault();
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Cancel', 'Close without saving'],
      defaultId: 0,
      cancelId: 0,
      title: 'MeshSlice Studio',
      message: 'You have unsaved changes.',
      detail: 'Close the window and lose your changes?',
    });
    if (choice === 1) {
      forceClose = true;
      // The user chose to drop the changes, so the recovery copy goes too.
      void clearRecovery(app.getPath('userData')).finally(() => {
        if (!win.isDestroyed()) win.close();
      });
    } else if (quitting) {
      quitting = false;
    }
  });

  return win;
}

/** Send a menu pick to the window; open one first on macOS when all windows are closed. */
function sendMenuAction(action: MenuAction): void {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? (mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined);
  if (win && !win.isDestroyed() && !win.isVisible()) win.show();
  if (win && !win.isDestroyed()) {
    win.webContents.send('menu:action', action);
    return;
  }
  if (process.platform === 'darwin') {
    const created = createWindow();
    created.webContents.once('did-finish-load', () => {
      if (!created.isDestroyed()) created.webContents.send('menu:action', action);
    });
  }
}

/** Menu bar for the title bar: File, standard menus, and Help > About MeshSlice and Check for Updates. */
function buildAppMenu(): void {
  const template = buildMenuTemplate({
    // Display name only: keep app.name ('MeshSlice') so the app data folder does not change.
    appName: 'MeshSlice Studio',
    isMac: process.platform === 'darwin',
    onAction: sendMenuAction,
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Computers without a usable graphics card (remote desktops, virtual machines, old drivers) draw the 3D view in
// software. Chromium calls this unsafe for web pages from strangers; this window only shows our own page.
app.commandLine.appendSwitch('enable-unsafe-swiftshader');

app.whenReady().then(() => {
  // Windows uses this id for desktop notifications from the background.
  app.setAppUserModelId('com.meshslice.app');
  registerIpc();
  createTray();
  // The packaged macOS app uses its bundle icon; a dev start sets the dock icon from the PNG.
  if (process.platform === 'darwin' && app.dock && !app.isPackaged) {
    const icon = nativeImage.createFromPath(path.join(__dirname, 'icon.png'));
    if (!icon.isEmpty()) app.dock.setIcon(icon);
  }
  buildAppMenu();
  createWindow();
  void cleanUpdateParts(path.join(app.getPath('userData'), 'updates'));
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
    else showMainWindow();
  });
});

app.on('before-quit', () => {
  quitting = true;
});

app.on('window-all-closed', () => {
  // Keep the app in the tray while it watches a printer in the background.
  if (trayStatus.watching && !quitting) return;
  if (process.platform !== 'darwin') app.quit();
});

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

// Electron opens file dialogs in Downloads unless told otherwise, so remember the last folder used.
let lastOpenDir: string | undefined;

async function showOpen(win: BrowserWindow | null, options: OpenDialogOptions): Promise<OpenDialogReturnValue> {
  const opts = { defaultPath: lastOpenDir, ...options };
  const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  if (!res.canceled && res.filePaths.length > 0) lastOpenDir = path.dirname(res.filePaths[0]);
  return res;
}

async function readOpenedFiles(paths: string[]): Promise<OpenedFile[]> {
  const files: OpenedFile[] = [];
  for (const p of paths) {
    const buf = await fs.readFile(p);
    files.push({
      name: path.basename(p),
      ext: path.extname(p).slice(1).toLowerCase(),
      data: new Uint8Array(buf),
      path: p,
    });
  }
  return files;
}

function registerIpc(): void {
  // ---- STEP import ----

  setStepWasmPath(path.join(__dirname, '..', 'dist', 'occt-import-js.wasm'));
  ipcMain.handle('step:parse', (_e, name: string, data: Uint8Array) => parseStepInMain(name, data));

  // ---- CAD engine ----

  const cad = new CadEngine({
    worker: path.join(__dirname, 'cad-worker.cjs'),
    wasm: path.join(__dirname, '..', 'dist', 'opencascade.wasm'),
  });
  ipcMain.handle('cad:build', (_e, features: CadFeature[]) => cad.build(features));
  ipcMain.handle('cad:import', (_e, data: Uint8Array) => cad.import(data));
  ipcMain.handle('cad:export', (_e, items: CadExportItem[]) => cad.export(items));
  app.on('before-quit', () => cad.stop());

  // ---- OpenSCAD ----

  ipcMain.handle('openscad:detect', (_e, userPath: string) => detectOpenScad(userPath));
  ipcMain.handle('openscad:render', (_e, req: OpenScadRenderRequest) => renderOpenScad(req));

  // ---- File open/save dialogs ----

  ipcMain.handle('dialog:openModels', async (): Promise<OpenedFile[]> => {
    const win = BrowserWindow.getFocusedWindow();
    const res = await showOpen(win, {
      title: 'Import models or SVG',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '3D models and SVG', extensions: ['stl', 'obj', '3mf', 'step', 'stp', 'scad', 'svg'] },
        { name: 'STL', extensions: ['stl'] },
        { name: 'OBJ', extensions: ['obj'] },
        { name: '3MF', extensions: ['3mf'] },
        { name: 'STEP', extensions: ['step', 'stp'] },
        { name: 'OpenSCAD', extensions: ['scad'] },
        { name: 'SVG logo', extensions: ['svg'] },
      ],
    });
    if (res.canceled) return [];
    return readOpenedFiles(res.filePaths);
  });

  ipcMain.handle('dialog:openGcode', async (): Promise<OpenedFile[]> => {
    const win = BrowserWindow.getFocusedWindow();
    const res = await showOpen(win, {
      title: 'Open G-code',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'G-code', extensions: ['gcode', 'gco', 'g'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    if (res.canceled) return [];
    return readOpenedFiles(res.filePaths);
  });

  ipcMain.handle('dialog:openSvg', async (): Promise<OpenedFile[]> => {
    const win = BrowserWindow.getFocusedWindow();
    const res = await showOpen(win, {
      title: 'Import SVG logo',
      properties: ['openFile'],
      filters: [{ name: 'SVG logo', extensions: ['svg'] }],
    });
    if (res.canceled) return [];
    return readOpenedFiles(res.filePaths);
  });

  ipcMain.handle('dialog:openScad', async (): Promise<OpenedFile[]> => {
    const win = BrowserWindow.getFocusedWindow();
    const res = await showOpen(win, {
      title: 'Open OpenSCAD file',
      properties: ['openFile'],
      filters: [{ name: 'OpenSCAD', extensions: ['scad'] }],
    });
    if (res.canceled) return [];
    return readOpenedFiles(res.filePaths);
  });

  ipcMain.handle('dialog:saveGcode', async (_e, defaultName: string, content: string): Promise<string | null> => {
    const win = BrowserWindow.getFocusedWindow();
    const res = await dialog.showSaveDialog(win ?? undefined!, {
      title: 'Export G-code',
      defaultPath: defaultName.endsWith('.gcode') ? defaultName : `${defaultName}.gcode`,
      filters: [{ name: 'G-code', extensions: ['gcode'] }],
    });
    if (res.canceled || !res.filePath) return null;
    await writeFileSafe(res.filePath, content);
    return res.filePath;
  });

  ipcMain.handle(
    'dialog:saveBinary',
    async (_e, defaultName: string, data: Uint8Array | string, kind: 'stl' | 'obj' | 'step' | 'svg' | 'zip'): Promise<string | null> => {
      const win = BrowserWindow.getFocusedWindow();
      const ext = kind === 'step' ? 'step' : kind;
      const label = ext === 'obj' ? 'OBJ' : ext === 'stl' ? 'STL' : ext === 'step' ? 'STEP' : ext === 'svg' ? 'SVG drawing' : 'Resin job ZIP';
      const base = String(defaultName || `plate.${ext}`).replace(/\.(stl|obj|step|stp|svg|nc|gcode|zip)$/i, '') || 'plate';
      const res = await dialog.showSaveDialog(win ?? undefined!, {
        title: `Export ${label}`,
        defaultPath: `${base}.${ext}`,
        filters: [{ name: label, extensions: [ext] }],
      });
      if (res.canceled || !res.filePath) return null;
      await writeFileSafe(res.filePath, typeof data === 'string' ? data : Buffer.from(data));
      return res.filePath;
    },
  );

  ipcMain.handle('export:3mf', async (_e, defaultName: string, req: Export3mfRequest): Promise<string | null> => {
    const win = BrowserWindow.getFocusedWindow();
    const base = String(defaultName || 'plate.3mf').replace(/\.3mf$/i, '') || 'plate';
    const res = await dialog.showSaveDialog(win ?? undefined!, {
      title: 'Export 3MF',
      defaultPath: `${base}.3mf`,
      filters: [{ name: '3MF', extensions: ['3mf'] }],
    });
    if (res.canceled || !res.filePath) return null;
    const objects = (req?.objects ?? []).map((o) => ({
      name: String(o.name || 'Object'),
      stl: o.stl,
      settings: o.settings,
      ...(typeof o.color === 'string' ? { color: o.color } : {}),
      ...(Array.isArray(o.paint) ? { paint: o.paint } : {}),
      ...(Array.isArray(o.supportPaint) ? { supportPaint: o.supportPaint } : {}),
    }));
    if (objects.length === 0) throw new Error('There is nothing to export.');
    // OrcaSlicer reads Metadata/model_settings.config; PrusaSlicer reads Slic3r_PE_model.config.
    const engine = req?.settings?.engine === 'orca' ? 'orca' : 'prusaslicer';
    const buf = buildPlate3mf({ engine, objects, blockers: [], settings: req.settings });
    await writeFileSafe(res.filePath, buf);
    return res.filePath;
  });

  ipcMain.handle(
    'dialog:saveFiles',
    async (_e, _defaultName: string, files: ExportFile[]): Promise<SaveFilesResult | null> => {
      const win = BrowserWindow.getFocusedWindow();
      const res = await showOpen(win, {
        title: 'Choose a folder for the exported files',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (res.canceled || res.filePaths.length === 0) return null;
      const folder = res.filePaths[0];
      let count = 0;
      for (const f of files ?? []) {
        const raw = path.basename(String(f.name || 'model.stl')).replace(/[\\/:*?"<>|]+/g, '_').trim() || 'model.stl';
        const name = raw.toLowerCase().endsWith('.stl') ? raw : `${raw}.stl`;
        const stem = name.replace(/\.stl$/i, '');
        let target = path.join(folder, name);
        let n = 2;
        for (;;) {
          try {
            await fs.access(target);
            target = path.join(folder, `${stem}-${n}.stl`);
            n++;
          } catch {
            break;
          }
        }
        await writeFileSafe(target, Buffer.from(f.data));
        count++;
      }
      return { folder, count };
    },
  );

  ipcMain.handle('project:save', async (_e, defaultName: string, content: string | Uint8Array): Promise<string | null> => {
    const win = BrowserWindow.getFocusedWindow();
    const base = defaultName.replace(/\.(meshslice|json)$/i, '') || 'project';
    const res = await dialog.showSaveDialog(win ?? undefined!, {
      title: 'Save project',
      defaultPath: `${base}.meshslice`,
      filters: [{ name: 'MeshSlice Studio project', extensions: ['meshslice'] }],
    });
    if (res.canceled || !res.filePath) return null;
    // Gzip compression keeps large projects with base64 meshes smaller on disk.
    await writeFileSafe(res.filePath, Buffer.from(encodeProjectFile(content)));
    await rememberProject(app.getPath('userData'), res.filePath);
    return res.filePath;
  });

  ipcMain.handle('project:open', async (): Promise<OpenedProject | null> => {
    const win = BrowserWindow.getFocusedWindow();
    const res = await showOpen(win, {
      title: 'Open project',
      properties: ['openFile'],
      filters: [{ name: 'MeshSlice Studio project', extensions: ['meshslice', 'json'] }],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const file = res.filePaths[0];
    let content: string;
    try {
      content = decodeProjectFile(new Uint8Array(await fs.readFile(file)));
    } catch {
      throw new Error('The project file could not be read. It is not valid MeshSlice project data.');
    }
    await rememberProject(app.getPath('userData'), file);
    return { name: path.basename(file), path: file, content };
  });

  ipcMain.handle('project:openPath', async (_e, filePath: string): Promise<OpenedProject> => {
    if (typeof filePath !== 'string' || !filePath) throw new Error('No project path was given.');
    if (!(await isKnownProject(app.getPath('userData'), filePath))) {
      throw new Error('MeshSlice Studio opens recent projects only after you pick them once in the Open dialog. Use Open to find the file.');
    }
    let content: string;
    try {
      content = decodeProjectFile(new Uint8Array(await fs.readFile(filePath)));
    } catch {
      throw new Error('The project file could not be read. It is not valid MeshSlice project data.');
    }
    return { name: path.basename(filePath), path: filePath, content };
  });

  ipcMain.handle('settings:import', async (): Promise<OpenedProject | null> => {
    const win = BrowserWindow.getFocusedWindow();
    const res = await showOpen(win, {
      title: 'Import slicer profile',
      properties: ['openFile'],
      filters: [{ name: 'Slicer profile', extensions: ['ini', 'json'] }],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const file = res.filePaths[0];
    const content = await fs.readFile(file, 'utf8');
    return { name: path.basename(file), path: file, content };
  });

  ipcMain.handle('settings:export', async (_e, defaultName: string, content: string): Promise<string | null> => {
    const win = BrowserWindow.getFocusedWindow();
    const base = String(defaultName || 'meshslice-settings').replace(/\.json$/i, '') || 'meshslice-settings';
    const res = await dialog.showSaveDialog(win ?? undefined!, {
      title: 'Export settings',
      defaultPath: `${base}.json`,
      filters: [{ name: 'Slicer settings', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return null;
    await writeFileSafe(res.filePath, content);
    return res.filePath;
  });

  // ---- Unsaved changes ----

  ipcMain.on('app:dirty', (_e, value: boolean) => {
    dirty = Boolean(value);
    if (!dirty) {
      forceClose = false;
      // Saved work or a newly opened project: no recovery copy is needed.
      void clearRecovery(app.getPath('userData'));
    }
  });

  ipcMain.handle('dialog:confirmDiscard', async (e, message: string): Promise<boolean> => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const res = await dialog.showMessageBox(win ?? undefined!, {
      type: 'warning',
      buttons: ['Cancel', 'Discard changes'],
      defaultId: 0,
      cancelId: 0,
      title: 'MeshSlice Studio',
      message: String(message || 'Discard the unsaved changes?'),
      detail: 'The unsaved changes cannot be restored.',
    });
    return res.response === 1;
  });

  // The page keeps the queue, history and settings in its storage, and Chromium writes that to disk
  // only now and then. Write it at once, so a crash does not lose a queued job or a running print.
  ipcMain.on('app:stored', () => session.defaultSession.flushStorageData());
  ipcMain.handle('queue:sent', async (): Promise<string[]> => sentJobs(app.getPath('userData')));
  ipcMain.handle('queue:sending', async (_e, id: unknown): Promise<void> => rememberSentJob(app.getPath('userData'), id));

  // ---- Recovery copy of unsaved work ----

  ipcMain.handle('recovery:save', async (_e, content: string | Uint8Array): Promise<boolean> =>
    saveRecovery(app.getPath('userData'), content),
  );

  ipcMain.handle('recovery:peek', async (): Promise<OpenedProject | null> => {
    const dir = app.getPath('userData');
    const content = await readRecovery(dir);
    if (content === null) return null;
    return { name: 'recovery.meshslice', path: recoveryPath(dir), content };
  });

  ipcMain.handle('recovery:clear', async (): Promise<void> => clearRecovery(app.getPath('userData')));

  // ---- External slicers (OrcaSlicer / PrusaSlicer) ----

  ipcMain.handle('slicer:detect', async (): Promise<ExternalSlicer[]> =>
    detectExternalSlicers(app.getPath('userData')),
  );

  ipcMain.handle('slicer:run', async (_e, req: ExternalSliceRequest): Promise<ExternalSliceResponse> => {
    try {
      return await runExternalSlicer(req, app.getPath('userData'), plateWriter(path.join(__dirname, 'plate-worker.cjs')));
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // ---- OrcaSlicer's own profiles ----

  const orcaReply = async <T>(job: (p: OrcaProfiles) => Promise<T>): Promise<OrcaReply<T>> => {
    try {
      return { ok: true, data: await job(orcaProfilesFor(app.getPath('userData'))) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  };
  ipcMain.handle('orca:printers', async () => orcaReply((p) => p.printers()));
  ipcMain.handle('orca:options', async (_e, vendor: unknown, printer: unknown) =>
    orcaReply((p) => p.options(String(vendor), String(printer))),
  );
  ipcMain.handle('orca:set', async (_e, vendor: unknown, printer: unknown, process: unknown, filament: unknown) =>
    orcaReply((p) => p.set(String(vendor), String(printer), String(process), String(filament))),
  );

  ipcMain.handle('slicer:downloads', async (): Promise<SlicerDownloadInfo[]> =>
    slicerDownloadInfo(app.getPath('userData')),
  );

  let slicerDownloadRunning = false;
  ipcMain.handle('slicer:download', async (e, engine: ExternalEngine): Promise<SlicerDownloadResult> => {
    if (engine !== 'orca' && engine !== 'prusaslicer') {
      return { ok: false, error: 'Unknown slicing engine.' };
    }
    if (slicerDownloadRunning) return { ok: false, error: 'A slicer download is already running.' };
    slicerDownloadRunning = true;
    const sender = e.sender;
    try {
      return await downloadSlicer(engine, {
        userDataDir: app.getPath('userData'),
        onProgress: (p) => {
          if (!sender.isDestroyed()) sender.send('slicer:progress', p);
        },
      });
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      slicerDownloadRunning = false;
    }
  });

  // ---- Fonts for the Text tool ----

  ipcMain.handle('font:open', async (): Promise<FontFile | null> => {
    const win = BrowserWindow.getFocusedWindow();
    const res = await showOpen(win, {
      title: 'Add font',
      properties: ['openFile'],
      filters: [
        { name: 'Fonts', extensions: ['ttf', 'otf', 'woff'] },
        { name: 'TrueType font', extensions: ['ttf'] },
        { name: 'OpenType font', extensions: ['otf'] },
        { name: 'WOFF web font', extensions: ['woff'] },
      ],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const p = res.filePaths[0];
    const data = await fs.readFile(p);
    return saveFont(app.getPath('userData'), path.basename(p), new Uint8Array(data));
  });

  ipcMain.handle('font:read', async (_e, font: FontFile): Promise<Uint8Array> =>
    readFont(app.getPath('userData'), font),
  );

  ipcMain.handle('font:delete', async (_e, font: FontFile): Promise<void> =>
    deleteFont(app.getPath('userData'), font),
  );

  // ---- Printers (OctoPrint / Moonraker) ----

  ipcMain.handle('printer:test', async (_e, cfg: PrinterConfig): Promise<PrinterTestResult> => testPrinter(cfg));

  ipcMain.handle('printer:status', async (_e, cfg: PrinterConfig): Promise<PrinterStatus> =>
    fetchPrinterStatus(cfg),
  );

  ipcMain.handle('printer:webcam', async (_e, cfg: PrinterConfig): Promise<PrinterWebcamResult> =>
    fetchPrinterWebcam(cfg),
  );

  ipcMain.handle(
    'printer:print',
    async (_e, cfg: PrinterConfig, fileName: string, gcode: string): Promise<PrinterActionResult> => {
      if (typeof gcode !== 'string' || !gcode) {
        return { ok: false, error: 'There is no G-code to send. Slice the plate first.' };
      }
      return printGcode(cfg, String(fileName ?? ''), gcode);
    },
  );

  ipcMain.handle(
    'printer:action',
    async (_e, cfg: PrinterConfig, action: PrinterAction): Promise<PrinterActionResult> => {
      if (action !== 'pause' && action !== 'resume' && action !== 'cancel') {
        return { ok: false, error: 'Unknown printer command.' };
      }
      return runPrinterAction(cfg, action);
    },
  );

  ipcMain.handle(
    'printer:control',
    async (_e, cfg: PrinterConfig, control: PrinterControl): Promise<PrinterActionResult> =>
      runPrinterControl(cfg, control),
  );

  // ---- Moonraker WebSocket push, print library and G-code files ----

  const pushHub = new PrinterPushHub((event) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('printer:push', event);
  });
  ipcMain.on('printer:pushWatch', (_e, printers: PrinterConfig[]) => {
    const list = Array.isArray(printers) ? printers : [];
    pushHub.sync(list);
    syncBambuPrinters(list);
  });
  app.on('before-quit', () => {
    pushHub.stop();
    syncBambuPrinters([]);
  });
  setBambuHost({
    folder: path.join(app.getPath('userData'), 'bambu-connect'),
    openExternal: (url) => shell.openExternal(url),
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
  ipcMain.handle('failure:download', async (e): Promise<PrinterActionResult> =>
    failures.download((part) => {
      if (!e.sender.isDestroyed()) e.sender.send('failure:progress', part);
    }),
  );
  ipcMain.handle('failure:delete', async (): Promise<void> => failures.remove());
  app.on('before-quit', () => failures.stop());

  // ---- Phone view on the local network ----

  const phone = new PhoneServer({
    file: path.join(app.getPath('userData'), 'phone.json'),
    codec: secretCodec,
    act: runPrinterAction,
    camera: fetchPrinterWebcam,
    changed: (printerId) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('printer:push', { printerId });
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
  ipcMain.handle('phone:newLink', async (): Promise<PhoneInfo> => {
    await phoneReady;
    return phone.newLink();
  });
  ipcMain.on('phone:sync', (_e, state: PhoneSync) => phone.sync(state));
  app.on('before-quit', () => phone.stop());

  const libraryDir = path.join(app.getPath('userData'), 'library');
  ipcMain.handle(
    'library:save',
    async (
      _e,
      name: string,
      gcode: string,
      grams: number | null,
      cost: number | null,
      protectIds?: string[],
    ): Promise<LibrarySaveResult> => {
      if (typeof gcode !== 'string' || !gcode) return { ok: false, error: 'There is no G-code to save.' };
      return saveLibraryFile(
        libraryDir,
        String(name ?? 'print.gcode'),
        gcode,
        typeof grams === 'number' ? grams : null,
        typeof cost === 'number' ? cost : null,
        Array.isArray(protectIds) ? protectIds.map(String) : [],
      );
    },
  );
  ipcMain.handle('library:list', async (): Promise<LibraryListResult> => listLibrary(libraryDir));
  ipcMain.handle('library:read', async (_e, id: string): Promise<LibraryReadResult> => readLibraryFile(libraryDir, String(id ?? '')));
  ipcMain.handle('library:delete', async (_e, id: string): Promise<void> => deleteLibraryFile(libraryDir, String(id ?? '')));

  // ---- Obico (optional failure detection link) ----

  ipcMain.handle('obico:printers', async (_e, url: string, token: string) =>
    listObicoPrinters(String(url ?? ''), String(token ?? '')),
  );

  ipcMain.handle('obico:test', async (_e, url: string, token: string): Promise<PrinterTestResult> =>
    testObico(String(url ?? ''), String(token ?? '')),
  );

  ipcMain.handle(
    'obico:action',
    async (_e, cfg: PrinterConfig, action: ObicoAction): Promise<PrinterActionResult> => {
      if (action !== 'mute' && action !== 'acknowledge') {
        return { ok: false, error: 'Unknown Obico command.' };
      }
      return runObicoAction(cfg, action);
    },
  );

  // ---- Spoolman (optional filament spool link) ----

  ipcMain.handle('spoolman:test', async (_e, url: string): Promise<PrinterTestResult> =>
    testSpoolman(String(url ?? '')),
  );

  ipcMain.handle('spoolman:spools', async (_e, url: string) => listSpoolmanSpools(String(url ?? '')));

  ipcMain.handle('spoolman:use', async (_e, url: string, spoolId: string, grams: number) =>
    useSpoolman(String(url ?? ''), String(spoolId ?? ''), Number(grams)),
  );

  // ---- Printer tokens in the OS keychain and the background tray indicator ----

  ipcMain.handle('secrets:load', async (): Promise<Record<string, PrinterSecrets>> => loadSecrets(secretsFile(), secretCodec));
  ipcMain.handle('secrets:save', async (_e, id: string, secrets: PrinterSecrets): Promise<SecretSaveResult> =>
    savePrinterSecret(secretsFile(), secretCodec, String(id ?? ''), secrets),
  );
  ipcMain.handle('secrets:delete', async (_e, id: string): Promise<void> => deletePrinterSecret(secretsFile(), String(id ?? '')));
  ipcMain.handle('outcomes:list', async (): Promise<PrintOutcomeListResult> => listOutcomes(path.join(app.getPath('userData'), 'outcomes')));
  ipcMain.handle('outcomes:save', async (_e, input: PrintOutcomeInput): Promise<PrintOutcomeSaveResult> =>
    saveOutcome(path.join(app.getPath('userData'), 'outcomes'), input),
  );
  ipcMain.handle('outcomes:delete', async (_e, id: string): Promise<void> =>
    deleteOutcome(path.join(app.getPath('userData'), 'outcomes'), String(id ?? '')),
  );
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

  // ---- App updates ----

  const updatesDir = path.join(app.getPath('userData'), 'updates');
  // The main process keeps the feed address, the checked update and the verified download.
  // The renderer cannot name another address, checksum or file.
  let checkedUpdate: { asset: UpdateAsset; version: string; host: string } | null = null;
  let verifiedDownload: { filePath: string; version: string; sha256: string; host: string } | null = null;
  const checkGuard = new UpdateCheckGuard();

  ipcMain.handle('app:version', async (): Promise<string> => app.getVersion());
  ipcMain.handle('update:feedGet', async (): Promise<string> => readUpdateFeedUrl(app.getPath('userData')));

  ipcMain.handle('update:feedSet', async (e, feedUrl: string): Promise<{ ok: boolean; url?: string; error?: string }> => {
    const raw = String(feedUrl ?? '').trim();
    if (!raw) return { ok: false, error: 'Set the update feed address first.' };
    if (!isAllowedUpdateUrl(raw)) {
      return { ok: false, error: 'The update feed address must start with https:// (http:// is allowed only for localhost).' };
    }
    // Show the parsed address, so hidden characters or line breaks cannot change the dialog text.
    const normalized = new URL(raw).href;
    const current = await readUpdateFeedUrl(app.getPath('userData'));
    if (current === normalized) return { ok: true, url: current };
    // A new feed address is a change of the update source: ask the user in a main-process dialog.
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const choice = await dialog.showMessageBox(win ?? undefined!, {
      type: 'question',
      buttons: ['Cancel', 'Use this address'],
      defaultId: 0,
      cancelId: 0,
      title: 'MeshSlice Studio',
      message: 'Use this update feed address?',
      detail: `${normalized}\n\nMeshSlice Studio will look for updates and download them from this server.`,
    });
    if (choice.response !== 1) {
      return { ok: false, error: 'The update feed address was not changed.' };
    }
    if (!(await saveUpdateFeedUrl(app.getPath('userData'), normalized))) {
      return { ok: false, error: 'The update feed address could not be saved.' };
    }
    // A check that is still running on the old feed must not store its result.
    checkGuard.changed();
    checkedUpdate = null;
    verifiedDownload = null;
    return { ok: true, url: normalized };
  });

  ipcMain.handle('update:check', async () => {
    checkedUpdate = null;
    verifiedDownload = null;
    const token = checkGuard.start();
    const feedUrl = await readUpdateFeedUrl(app.getPath('userData'));
    const res = await checkForUpdate(feedUrl, app.getVersion());
    // A confirmed feed change or a newer check makes this reply stale: keep no result.
    if (!checkGuard.isCurrent(token)) return res;
    if (res.ok && res.updateAvailable && res.asset && res.latestVersion) {
      let host = '';
      try {
        host = new URL(res.asset.url).host;
      } catch {
        host = '';
      }
      checkedUpdate = { asset: res.asset, version: res.latestVersion, host };
    }
    return res;
  });

  ipcMain.handle('update:download', async (e) => {
    const pending = checkedUpdate;
    if (!pending) return { ok: false, error: 'Check for updates first, then download the new version.' };
    verifiedDownload = null;
    const sender = e.sender;
    const res = await downloadUpdate(pending.asset, pending.version, updatesDir, (p) => {
      if (!sender.isDestroyed()) sender.send('update:progress', p);
    });
    if (res.ok && res.filePath) {
      verifiedDownload = {
        filePath: res.filePath,
        version: pending.version,
        sha256: pending.asset.sha256,
        host: pending.host,
      };
    }
    return res;
  });

  ipcMain.handle('update:install', async () => {
    const d = verifiedDownload;
    if (!d) {
      return { ok: false, error: 'Download the update first. MeshSlice Studio installs only the update it downloaded and checked.' };
    }
    // The file must still be the exact file that passed the SHA-256 check after download.
    let currentSha = '';
    try {
      currentSha = await sha256File(d.filePath);
    } catch {
      verifiedDownload = null;
      return { ok: false, error: 'The downloaded update file was not found. Download the update again.' };
    }
    if (currentSha !== d.sha256) {
      verifiedDownload = null;
      return { ok: false, error: 'The downloaded update file changed after the download. Download the update again.' };
    }
    // Only the installer type for this system may run.
    if (app.isPackaged) {
      const extensionError = installerExtensionError(d.filePath, process.platform);
      if (extensionError) return { ok: false, error: extensionError };
    }
    // The install closes MeshSlice and runs an installer: the user confirms it in a main-process dialog.
    if (app.isPackaged) {
      const win = BrowserWindow.getFocusedWindow() ?? undefined;
      const mac = process.platform === 'darwin';
      const choice = await dialog.showMessageBox(win ?? undefined!, {
        type: 'question',
        buttons: ['Cancel', 'Install update'],
        defaultId: 0,
        cancelId: 0,
        title: 'MeshSlice Studio',
        message: `Install MeshSlice Studio ${d.version}?`,
        detail: mac
          ? `The update was downloaded from ${d.host || 'the update feed'} and passed its SHA-256 check. MeshSlice Studio will close, replace the app with the new version and start it again.`
          : `The installer was downloaded from ${d.host || 'the update feed'} and passed its SHA-256 check. MeshSlice Studio will close and start the installer.`,
      });
      if (choice.response !== 1) {
        return { ok: false, canceled: true, error: 'The update install was canceled.' };
      }
    }
    const res = installUpdate(d.filePath, {
      updatesDir,
      packaged: app.isPackaged,
      platform: process.platform,
      quit: () => {
        // The renderer asked about unsaved work already; close without the close prompt.
        forceClose = true;
        app.quit();
      },
    });
    if (res.ok) verifiedDownload = null;
    return res;
  });
}
