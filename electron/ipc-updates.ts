// Answers the window about app updates: the feed address, the check, the download and the install.
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import type { UpdateAsset } from '../src/shared/api';
import { checkForUpdate, downloadUpdate, installUpdate, installerExtensionError, isAllowedUpdateUrl, UpdateCheckGuard } from './updater';
import { readUpdateFeedUrl, saveUpdateFeedUrl } from './update-feed';
import { readUpdateTurn } from './update-turn';

function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/** `quit` closes the app without the question about unsaved work. */
export function registerUpdateIpc(quit: () => void): void {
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
    const turn = await readUpdateTurn(app.getPath('userData'));
    const res = await checkForUpdate(feedUrl, app.getVersion(), { turn });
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
      quit,
    });
    if (res.ok) verifiedDownload = null;
    return res;
  });
}
