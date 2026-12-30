// Background recovery copy of unsaved work.
// No Electron import, so the functions can be tested directly with a temp folder.
import fs from 'node:fs/promises';
import path from 'node:path';

const FILE_NAME = 'recovery.meshslice';
// A cap so a runaway copy cannot fill the disk (512 MB).
const MAX_BYTES = 512 * 1024 * 1024;

// All file work runs in call order, so a clear (save, open, discard, close) always
// lands after a save sent before it and is not undone by that save.
let queue: Promise<void> = Promise.resolve();

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function recoveryPath(userDataDir: string): string {
  return path.join(userDataDir, FILE_NAME);
}

async function writeRecovery(userDataDir: string, content: string | Uint8Array): Promise<boolean> {
  if ((typeof content !== 'string' && !(content instanceof Uint8Array)) || content.length === 0) return false;
  if (Buffer.byteLength(content) > MAX_BYTES) return false;
  try {
    await fs.mkdir(userDataDir, { recursive: true });
    const file = recoveryPath(userDataDir);
    const tmp = `${file}.tmp`;
    await fs.writeFile(tmp, content);
    await fs.rename(tmp, file);
    return true;
  } catch {
    return false;
  }
}

async function readRecoveryFile(userDataDir: string): Promise<string | null> {
  try {
    const text = await fs.readFile(recoveryPath(userDataDir), 'utf8');
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

async function removeRecovery(userDataDir: string): Promise<void> {
  try {
    await fs.unlink(recoveryPath(userDataDir));
  } catch {
    // Nothing to remove.
  }
}

/** Write the recovery copy. Replaces the old copy in one step (write temp, then rename). */
export function saveRecovery(userDataDir: string, content: string | Uint8Array): Promise<boolean> {
  return enqueue(() => writeRecovery(userDataDir, content));
}

/** Read the recovery copy left by an earlier session, or null when there is none. */
export function readRecovery(userDataDir: string): Promise<string | null> {
  return enqueue(() => readRecoveryFile(userDataDir));
}

/** Move a copy that could not be opened out of the way, so it is not lost. Returns its new path. */
export function keepFailedRecovery(userDataDir: string): Promise<string> {
  return enqueue(async () => {
    const kept = path.join(userDataDir, `recovery-failed-${Date.now()}.meshslice`);
    await fs.rename(recoveryPath(userDataDir), kept);
    return kept;
  });
}

/** Remove the recovery copy. Safe when there is none. */
export function clearRecovery(userDataDir: string): Promise<void> {
  return enqueue(() => removeRecovery(userDataDir));
}
