// Local G-code print library: one .gcode file and one .json entry per saved print.
// No Electron import, so the functions can be tested with a temporary folder.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  LibraryFile,
  LibraryListResult,
  LibraryReadResult,
  LibrarySaveResult,
} from '../src/shared/api';

export const MAX_LIBRARY_FILES = 200;
/** Largest G-code file kept in the library, in characters. */
export const MAX_LIBRARY_GCODE = 50 * 1024 * 1024;

function cleanId(raw: unknown): string {
  const id = String(raw ?? '').trim();
  return /^[a-z0-9_]{4,80}$/i.test(id) ? id : '';
}

function cleanName(raw: unknown): string {
  const name = String(raw ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
  return name || 'print.gcode';
}

function finiteOrNull(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

function cleanFile(raw: unknown): LibraryFile | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const id = cleanId(o.id);
  if (!id || typeof o.name !== 'string' || !o.name.trim()) return null;
  return {
    id,
    name: o.name.trim(),
    savedAt: typeof o.savedAt === 'number' && Number.isFinite(o.savedAt) ? o.savedAt : 0,
    size: typeof o.size === 'number' && Number.isFinite(o.size) ? Math.max(0, Math.round(o.size)) : 0,
    grams: finiteOrNull(o.grams),
    cost: finiteOrNull(o.cost),
  };
}

function metaPath(dir: string, id: string): string {
  return path.join(dir, `${id}.json`);
}

function gcodePath(dir: string, id: string): string {
  return path.join(dir, `${id}.gcode`);
}

async function readAllFiles(dir: string): Promise<LibraryFile[]> {
  let names: string[] = [];
  try {
    names = await fs.readdir(dir);
  } catch {
    return [];
  }
  const files: LibraryFile[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    try {
      const raw = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8')) as unknown;
      const file = cleanFile(raw);
      if (file) files.push(file);
    } catch {
      // Skip a damaged entry.
    }
  }
  files.sort((a, b) => b.savedAt - a.savedAt);
  return files;
}

/** List saved library files, newest first. */
export async function listLibrary(dir: string): Promise<LibraryListResult> {
  return { ok: true, files: (await readAllFiles(dir)).slice(0, MAX_LIBRARY_FILES) };
}

/** Save one G-code file in the library. Keeps the folder bounded. */
export async function saveLibraryFile(
  dir: string,
  name: string,
  gcode: string,
  grams: number | null,
  cost: number | null,
  protectIds: string[] = [],
): Promise<LibrarySaveResult> {
  try {
    if (typeof gcode !== 'string' || !gcode.trim()) return { ok: false, error: 'There is no G-code to save.' };
    if (gcode.length > MAX_LIBRARY_GCODE) {
      return { ok: false, error: 'The G-code is larger than 50 MB and was not added to the print library.' };
    }
    const id = `file_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const file: LibraryFile = {
      id,
      name: cleanName(name).toLowerCase().endsWith('.gcode') ? cleanName(name) : `${cleanName(name)}.gcode`,
      savedAt: Date.now(),
      size: Buffer.byteLength(gcode, 'utf8'),
      grams: finiteOrNull(grams),
      cost: finiteOrNull(cost),
    };
    await fs.mkdir(dir, { recursive: true });
    const tmpG = `${gcodePath(dir, id)}.part`;
    await fs.writeFile(tmpG, gcode, 'utf8');
    await fs.rename(tmpG, gcodePath(dir, id));
    const tmpM = `${metaPath(dir, id)}.part`;
    await fs.writeFile(tmpM, JSON.stringify(file), 'utf8');
    await fs.rename(tmpM, metaPath(dir, id));
    // Keep the folder bounded, but never evict a file still used by a queued job.
    const protectedIds = new Set(Array.isArray(protectIds) ? protectIds.map(cleanId).filter(Boolean) : []);
    const all = await readAllFiles(dir);
    let remaining = all.length;
    for (const old of all) {
      if (remaining <= MAX_LIBRARY_FILES) break;
      if (protectedIds.has(old.id) || old.id === id) continue;
      await fs.rm(metaPath(dir, old.id), { force: true }).catch(() => undefined);
      await fs.rm(gcodePath(dir, old.id), { force: true }).catch(() => undefined);
      remaining--;
    }
    return { ok: true, file };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Read one library file and its G-code. */
export async function readLibraryFile(dir: string, id: string): Promise<LibraryReadResult> {
  const key = cleanId(id);
  if (!key) return { ok: false, error: 'The library file id is not valid.' };
  try {
    const raw = JSON.parse(await fs.readFile(metaPath(dir, key), 'utf8')) as unknown;
    const file = cleanFile(raw);
    if (!file) return { ok: false, error: 'The library entry is damaged.' };
    const gcode = await fs.readFile(gcodePath(dir, key), 'utf8');
    if (!gcode.trim()) return { ok: false, error: 'The library G-code file is empty.' };
    return { ok: true, file, gcode };
  } catch {
    return { ok: false, error: 'That G-code file is no longer in the print library.' };
  }
}

/** Delete one library file. */
export async function deleteLibraryFile(dir: string, id: string): Promise<void> {
  const key = cleanId(id);
  if (!key) return;
  await fs.rm(metaPath(dir, key), { force: true }).catch(() => undefined);
  await fs.rm(gcodePath(dir, key), { force: true }).catch(() => undefined);
}
