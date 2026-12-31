// Write a file that a person picked, so a full disk or a crash never damages the file that was there.
// No Electron import, so the function can be tested directly.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const code = (err: unknown): string => (err as NodeJS.ErrnoException | null)?.code ?? '';

/** Plain words for the disk errors a person can do something about. */
export function writeErrorText(err: unknown): string {
  if (code(err) === 'ENOSPC' || code(err) === 'EDQUOT') return 'The disk is full. Free some space and save again.';
  if (code(err) === 'EACCES' || code(err) === 'EPERM') {
    return 'You do not have permission to change files in this folder. Pick another folder.';
  }
  return err instanceof Error ? err.message : String(err);
}

/** Write a new copy next to the file, then put it in place in one step. The old file stays until the new one is complete. */
export async function writeFileSafe(target: string, data: string | Uint8Array): Promise<void> {
  // A link keeps pointing at its file: the file behind it is the one that changes.
  const file = await fs.realpath(target).catch(() => target);
  const old = await fs.stat(file).catch(() => null);
  const tmp = path.join(path.dirname(file), `.${path.basename(file).slice(0, 100)}.${crypto.randomBytes(4).toString('hex')}.part`);
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(tmp, 'wx', old ? old.mode & 0o777 : 0o666);
  } catch (err) {
    // Never write straight over the old file: a failure must leave the earlier copy whole.
    throw new Error(writeErrorText(err));
  }
  try {
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    await fs.rename(tmp, file);
  } catch (err) {
    await handle.close().catch(() => undefined);
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw new Error(writeErrorText(err));
  }
}
