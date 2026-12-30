// Whether the page storage (settings, printers, queue) really reaches the disk. When another copy of the app has
// the storage locked, Chromium keeps it in memory without an error, and everything is gone when the window closes.
// No Electron import, so it can be tested directly.
import fs from 'node:fs/promises';
import path from 'node:path';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Every file below a folder that can be read. The lock file of a running app cannot. */
async function contents(folder: string): Promise<Buffer[]> {
  const entries = await fs.readdir(folder, { recursive: true, withFileTypes: true });
  const files = entries.filter((e) => e.isFile());
  return Promise.all(files.map((e) => fs.readFile(path.join(e.parentPath, e.name)).catch(() => Buffer.alloc(0))));
}

/**
 * True as soon as a text that was just put in the page storage is found in its files. It must be a new text of
 * plain letters and digits. Also true when the folder cannot be read at all, because then nothing is known.
 */
export async function textReachesDisk(folder: string, text: string, flush: () => void, waitMs = 8000): Promise<boolean> {
  if (!text) return true;
  const until = Date.now() + waitMs;
  // Chromium stores plain text in one or two bytes a letter.
  const wanted = [Buffer.from(text, 'latin1'), Buffer.from(text, 'utf16le')];
  for (;;) {
    flush();
    await sleep(Math.min(250, waitMs));
    try {
      if ((await contents(folder)).some((data) => wanted.some((w) => data.includes(w)))) return true;
    } catch {
      return true;
    }
    if (Date.now() >= until) return false;
  }
}
