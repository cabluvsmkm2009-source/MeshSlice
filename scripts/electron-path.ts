import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

/** Program inside a cached Electron.app, or null when it is missing or is another version. */
export function cachedElectron(app: string, wanted: string): string | null {
  try {
    const plist = fs.readFileSync(path.join(app, 'Contents', 'Info.plist'), 'utf8');
    const version = /<key>CFBundleVersion<\/key>\s*<string>([^<]*)<\/string>/.exec(plist)?.[1];
    const program = path.join(app, 'Contents', 'MacOS', 'Electron');
    return version === wanted && fs.existsSync(program) ? program : null;
  } catch {
    return null;
  }
}

/**
 * Resolve the Electron binary.
 * Prefers a local copy in the user cache (macOS) because cloud-synced folders
 * (OneDrive, Dropbox) can corrupt the app bundle while it syncs. A copy of another
 * version is ignored, so checks always run on the version in package.json.
 */
export async function resolveElectron(): Promise<string> {
  if (process.platform === 'darwin') {
    const { version } = createRequire(import.meta.url)('electron/package.json') as { version: string };
    const local = cachedElectron(path.join(os.homedir(), 'Library', 'Caches', 'meshslice-electron', 'Electron.app'), version);
    if (local) return local;
  }
  return (await import('electron')).default as unknown as string;
}
