// Update feed address kept by the main process.
// The renderer shows this address, but only the main process reads it for an update check.
import fs from 'node:fs/promises';
import path from 'node:path';
import { isAllowedUpdateUrl } from './updater';

const FILE_NAME = 'update-feed.json';

/** Trimmed address text, or '' for a non-string value. */
export function normalizeUpdateFeedUrl(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

/** Saved update feed address, or '' when there is none or the saved value is not allowed. */
export async function readUpdateFeedUrl(userDataDir: string): Promise<string> {
  try {
    const raw: unknown = JSON.parse(await fs.readFile(path.join(userDataDir, FILE_NAME), 'utf8'));
    const url = raw && typeof raw === 'object' ? normalizeUpdateFeedUrl((raw as { url?: unknown }).url) : '';
    return url && isAllowedUpdateUrl(url) ? url : '';
  } catch {
    return '';
  }
}

/** Save a new update feed address. Only https, or http on localhost, is accepted. */
export async function saveUpdateFeedUrl(userDataDir: string, raw: string): Promise<boolean> {
  const url = normalizeUpdateFeedUrl(raw);
  if (!url || !isAllowedUpdateUrl(url)) return false;
  try {
    await fs.mkdir(userDataDir, { recursive: true });
    const file = path.join(userDataDir, FILE_NAME);
    const tmp = `${file}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ url }), 'utf8');
    await fs.rename(tmp, file);
    return true;
  } catch {
    return false;
  }
}
