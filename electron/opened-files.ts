// Read files the user picked in an open dialog, with a size cap before any bytes are read.
import fs from 'node:fs/promises';
import path from 'node:path';
import type { OpenedFile } from '../src/shared/api';

/** Largest FilePath that can be opened (1 GiB). */
export const MAX_OPEN_BYTES = 1024 * 1024 * 1024;

/** Throw a clear error when a picked file is larger than the limit. */
export function assertOpenSize(name: string, size: number): void {
  if (size > MAX_OPEN_BYTES) {
    throw new Error(`${name} is larger than 1 GB. MeshSlice Studio cannot open a file this large.`);
  }
}

/** Read the picked files after checking each one's size. */
export async function readOpenedFiles(paths: string[]): Promise<OpenedFile[]> {
  const files: OpenedFile[] = [];
  for (const p of paths) {
    const name = path.basename(p);
    const stat = await fs.stat(p);
    assertOpenSize(name, stat.size);
    const buf = await fs.readFile(p);
    files.push({
      name,
      ext: path.extname(p).slice(1).toLowerCase(),
      data: new Uint8Array(buf),
      path: p,
    });
  }
  return files;
}
