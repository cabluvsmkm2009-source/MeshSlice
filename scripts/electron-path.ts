import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Resolve the Electron binary.
 * Prefers a local copy in the user cache (macOS) because cloud-synced folders
 * (OneDrive, Dropbox) can corrupt the app bundle while it syncs.
 */
export async function resolveElectron(): Promise<string> {
  if (process.platform === 'darwin') {
    const local = path.join(
      os.homedir(),
      'Library',
      'Caches',
      'meshslice-electron',
      'Electron.app',
      'Contents',
      'MacOS',
      'Electron',
    );
    if (fs.existsSync(local)) return local;
  }
  return (await import('electron')).default as unknown as string;
}
