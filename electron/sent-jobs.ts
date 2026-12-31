// Which queued jobs were sent to a printer. The page storage reaches the disk a moment later than the first bytes
// reach the printer, so this list is on the disk before a job goes out. A job that a restart finds both here and
// in the queue may already be printing.
import fs from 'node:fs/promises';
import path from 'node:path';
import { oneAtATime } from './one-at-a-time';
import { writeFileSafe } from './safe-write';

const FILE = 'sent-jobs.json';
/** Only the last few matter: older jobs left the stored queue long ago. */
const KEEP = 50;

/** Several printers can get a job at the same time, and no job may drop off the list. */
const change = oneAtATime();

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 100;

/** Queue ids of the last sent jobs, newest last. Empty when there is no readable list. */
export async function sentJobs(folder: string): Promise<string[]> {
  try {
    const list = JSON.parse(await fs.readFile(path.join(folder, FILE), 'utf8')) as unknown;
    return Array.isArray(list) ? list.filter(isId).slice(-KEEP) : [];
  } catch {
    return [];
  }
}

/** Take a job off the list: it was held back before it was sent. */
export function forgetSentJob(folder: string, id: unknown): Promise<void> {
  return change(async () => {
    const list = await sentJobs(folder);
    if (list.some((x) => x === id)) await writeFileSafe(path.join(folder, FILE), JSON.stringify(list.filter((x) => x !== id)));
  });
}

/** Write down that a job is about to be sent. It is on the disk when this returns. */
export async function rememberSentJob(folder: string, id: unknown): Promise<void> {
  if (!isId(id)) throw new Error('The queued job has no id.');
  await change(async () => {
    const list = (await sentJobs(folder)).filter((x) => x !== id);
    await writeFileSafe(path.join(folder, FILE), JSON.stringify([...list, id].slice(-KEEP)));
  });
}
