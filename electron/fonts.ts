// Copies of font files that the user added for the Text tool.
// Each font lives in <userData>/fonts/<id>.<ext>. No Electron import, so it can be tested directly.
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FontFile } from '../src/shared/api';
import { isFontExt, isFontId, MAX_FONT_NAME } from '../src/shared/fonts';

export const MAX_FONT_BYTES = 20 * 1024 * 1024;

export { isFontExt, isFontId };

/** A new random font id. */
export function newFontId(): string {
  return `font_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Name shown in the font list: the file name without its extension. */
export function fontDisplayName(fileName: string): string {
  const base = path
    .basename(String(fileName ?? ''))
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (base || 'Font').slice(0, MAX_FONT_NAME);
}

/** Path of the saved copy. Rejects ids and extensions that could point outside the fonts folder. */
export function fontFilePath(dir: string, font: FontFile): string {
  if (!font || !isFontId(font.id) || !isFontExt(font.ext)) {
    throw new Error('This font entry is not valid. Remove it and add the font again.');
  }
  return path.join(dir, 'fonts', `${font.id}.${font.ext}`);
}

/** Check the file and save a copy. Returns the font entry for the list. */
export async function saveFont(dir: string, fileName: string, data: Uint8Array): Promise<FontFile> {
  const ext = path
    .extname(String(fileName ?? ''))
    .slice(1)
    .toLowerCase();
  if (!isFontExt(ext)) {
    throw new Error('This is not a font file MeshSlice Studio can read. Use a TTF, OTF or WOFF file.');
  }
  if (!data || data.length === 0) throw new Error('The font file is empty.');
  if (data.length > MAX_FONT_BYTES) throw new Error('The font file is too large (more than 20 MB).');
  const font: FontFile = { id: newFontId(), name: fontDisplayName(fileName), ext };
  const p = fontFilePath(dir, font);
  await fs.mkdir(path.dirname(p), { recursive: true });
  await fs.writeFile(p, data);
  return font;
}

/** Read the bytes of a saved font. Throws a clear error when the copy is gone. */
export async function readFont(dir: string, font: FontFile): Promise<Uint8Array> {
  const p = fontFilePath(dir, font);
  try {
    return new Uint8Array(await fs.readFile(p));
  } catch {
    throw new Error(`The font "${font.name}" could not be found. Add it again.`);
  }
}

/** Delete the saved copy. A copy that is already gone is fine. */
export async function deleteFont(dir: string, font: FontFile): Promise<void> {
  const p = fontFilePath(dir, font);
  try {
    await fs.unlink(p);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}
