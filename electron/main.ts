import { app, BrowserWindow, dialog, ipcMain, type IpcMainEvent, Menu, nativeImage, safeStorage, shell, Tray } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MenuAction, TrayStatus } from '../src/shared/api';
import { cleanUpdateParts, takeFailedUpdate } from './updater';
import { logProblem, problemLogFile, startProblemLog } from './problem-log';
import { clearRecovery } from './recovery';
import { buildMenuTemplate } from './app-menu';
import type { SecretCodec } from './secrets';

import { registerEngineIpc } from './ipc-engines';
import { registerFileIpc } from './ipc-files';
import { registerPrinterIpc } from './ipc-printers';
import { registerUpdateIpc } from './ipc-updates';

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
  const state = trayStatus.watching ? `${trayStatus.printerName || 'Printer'}: ${trayStatus.text || 'Watching'}` : 'No printer set up';
  return Menu.buildFromTemplate([
    { label: state, enabled: false },
    { type: 'separator' },
    { label: 'Show MeshSlice Studio', click: () => showMainWindow() },
    {
      label: 'Quit MeshSlice Studio',
      click: () => {
        quitting = true;
        app.quit();
      },
    },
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

/** Stops waiting for the last answer about closing the window. */
let endAsk: (() => void) | null = null;

/** Ask in the window whether to close with unsaved work. A page that does not react gets a system question instead. */
function askClose(win: BrowserWindow, done: (close: boolean) => void): void {
  endAsk?.();
  if (win.isMinimized()) win.restore();
  win.show();
  const finish = (close: boolean) => {
    endAsk?.();
    done(close);
  };
  const timer = setTimeout(() => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Cancel', 'Close without saving'],
      defaultId: 0,
      cancelId: 0,
      title: 'MeshSlice Studio',
      message: 'You have unsaved changes.',
      detail: 'Close the window and lose your changes?',
    });
    finish(choice === 1);
  }, 2000);
  const onAnswer = (e: IpcMainEvent, answer: unknown) => {
    if (e.sender !== win.webContents) return;
    clearTimeout(timer);
    if (answer !== 'asking') finish(answer === 'close');
  };
  endAsk = () => {
    clearTimeout(timer);
    ipcMain.removeListener('app:answer-close', onAnswer);
    endAsk = null;
  };
  ipcMain.on('app:answer-close', onAnswer);
  win.webContents.send('app:ask-close');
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
    askClose(win, (close) => {
      if (close) {
        forceClose = true;
        // The user chose to drop the changes, so the recovery copy goes too.
        void clearRecovery(app.getPath('userData')).finally(() => {
          if (!win.isDestroyed()) win.close();
        });
      } else if (quitting) {
        quitting = false;
      }
    });
  });

  return win;
}

/** Send a menu pick to the window; open one first on macOS when all windows are closed. */
function sendMenuAction(action: MenuAction): void {
  const win =
    BrowserWindow.getFocusedWindow() ??
    BrowserWindow.getAllWindows()[0] ??
    (mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined);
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

async function showProblemLog(): Promise<void> {
  const file = problemLogFile(app.getPath('userData'));
  if (existsSync(file)) return shell.showItemInFolder(file);
  await dialog.showMessageBox({ type: 'info', title: 'MeshSlice Studio', message: 'No problems were logged yet.' });
}

/** Menu bar for the title bar: File, standard menus, and Help > About MeshSlice and Check for Updates. */
function buildAppMenu(): void {
  const template = buildMenuTemplate({
    // Display name only: keep app.name ('MeshSlice') so the app data folder does not change.
    appName: 'MeshSlice Studio',
    isMac: process.platform === 'darwin',
    onAction: sendMenuAction,
    onShowLog: () => void showProblemLog(),
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Computers without a usable graphics card (remote desktops, virtual machines, old drivers) draw the 3D view in
// software. Chromium calls this unsafe for web pages from strangers; this window only shows our own page.
app.commandLine.appendSwitch('enable-unsafe-swiftshader');

// One copy of the app for one data folder. A second one could not save: the first has the settings locked.
// So it only tells the first one, which may be hidden in the tray, to show its window.
const onlyCopy = app.requestSingleInstanceLock();
if (!onlyCopy) app.quit();
app.on('second-instance', () => {
  // After the last window has closed on the way out, there is nothing left to show.
  if (!quitting || mainWindow) showMainWindow();
});

/** The last update did not work, and this is still the old version. */
async function tellFailedUpdate(updatesDir: string): Promise<void> {
  const failed = await takeFailedUpdate(updatesDir);
  if (!failed) return;
  const why = failed.code === null ? 'The setup did not start.' : `The setup ended with code ${failed.code}.`;
  logProblem('update', why);
  const options = {
    type: 'warning' as const,
    title: 'MeshSlice Studio',
    message: 'The update was not installed.',
    detail: `${why} You still have MeshSlice Studio ${app.getVersion()}. Try again with Help > Check for Updates, or get the new version from the release page.`,
  };
  await (mainWindow && !mainWindow.isDestroyed() ? dialog.showMessageBox(mainWindow, options) : dialog.showMessageBox(options));
}

// The monitor only looks: Electron still shows its own message about the error.
process.on('uncaughtExceptionMonitor', (err) => logProblem('main', err));
app.on('render-process-gone', (_e, _wc, d) => {
  if (d.reason !== 'clean-exit') logProblem('window', `${d.reason} (${d.exitCode})`);
});
app.on('child-process-gone', (_e, d) => {
  if (d.reason !== 'clean-exit') logProblem(`process ${d.type}`, `${d.reason} (${d.exitCode})`);
});

app.whenReady().then(() => {
  if (!onlyCopy) return;
  startProblemLog(app.getPath('userData'), app.getVersion());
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
  const updatesDir = path.join(app.getPath('userData'), 'updates');
  void cleanUpdateParts(updatesDir);
  void tellFailedUpdate(updatesDir);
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

function registerIpc(): void {
  registerFileIpc({
    setDirty: (value) => {
      dirty = value;
      if (!value) forceClose = false;
    },
  });
  registerEngineIpc();
  registerPrinterIpc({
    toWindow: (channel, payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
    },
    secretsFile,
    secretCodec,
    updateTray,
  });
  registerUpdateIpc(() => {
    // The renderer asked about unsaved work already; close without the close prompt.
    forceClose = true;
    app.quit();
  });
}
