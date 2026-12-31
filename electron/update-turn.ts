// The place of this copy in the line for a new version. A release goes to a share of the copies first (`share` in latest.json).
// The app decides by itself: the number stays on this computer and is not sent anywhere.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const FILE_NAME = 'update-turn.json';

/** Place in the line for one version, 0 to 99. The version is part of it, so it is not always the same people who go first. */
export function turnFor(id: string, version: string): number {
  return crypto.createHash('sha256').update(`${id} ${version}`).digest().readUInt32BE(0) % 100;
}

/** Reads the random number of this copy, and makes it the first time. A copy that cannot keep one is last each time. */
export async function readUpdateTurn(userDataDir: string): Promise<(version: string) => number> {
  const file = path.join(userDataDir, FILE_NAME);
  try {
    const saved = JSON.parse(await fs.readFile(file, 'utf8')) as { id?: unknown } | null;
    if (typeof saved?.id === 'string' && saved.id) {
      const { id } = saved;
      return (version) => turnFor(id, version);
    }
  } catch {
    // Not there yet, or damaged: make a new one.
  }
  const id = crypto.randomUUID();
  try {
    await fs.mkdir(userDataDir, { recursive: true });
    await fs.writeFile(file, JSON.stringify({ id }), 'utf8');
  } catch {
    return () => 99;
  }
  return (version) => turnFor(id, version);
}
