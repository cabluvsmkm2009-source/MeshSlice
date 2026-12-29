// Saved print outcomes in the app data folder. Each outcome keeps the exact G-code,
// settings, failure height, spool id and webcam frame so "Fix this print" can suggest fixes.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { PrintOutcome, PrintOutcomeInput, PrintOutcomeListResult, PrintOutcomeSaveResult } from '../src/shared/api';

const MAX_OUTCOMES = 40;
const MAX_GCODE = 80 * 1024 * 1024;
const MAX_FRAME = 8 * 1024 * 1024;
const STATES = new Set<PrintOutcome['state']>(['failed', 'cancelled', 'completed']);

function cleanId(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 64);
}

function finiteOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

function cleanOutcome(raw: unknown): PrintOutcome | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const id = cleanId(o.id);
  if (!id) return null;
  const state = STATES.has(o.state as PrintOutcome['state']) ? (o.state as PrintOutcome['state']) : 'failed';
  const gcode = typeof o.gcode === 'string' ? o.gcode.slice(0, MAX_GCODE) : '';
  const frame = typeof o.webcamFrame === 'string' && o.webcamFrame.startsWith('data:image/') ? o.webcamFrame.slice(0, MAX_FRAME) : null;
  const settings = o.settings && typeof o.settings === 'object' ? (o.settings as PrintOutcome['settings']) : null;
  return {
    id,
    printerName: typeof o.printerName === 'string' ? o.printerName.slice(0, 120) : '',
    fileName: typeof o.fileName === 'string' ? o.fileName.slice(0, 200) : '',
    savedAt: typeof o.savedAt === 'number' && Number.isFinite(o.savedAt) ? o.savedAt : Date.now(),
    state,
    failureHeight: finiteOrNull(o.failureHeight),
    failureLayer: finiteOrNull(o.failureLayer),
    totalLayers: finiteOrNull(o.totalLayers),
    gcode,
    settings,
    spoolId: typeof o.spoolId === 'string' ? o.spoolId.slice(0, 64) : '',
    webcamFrame: frame,
    obicoAlert: o.obicoAlert === true,
    notes: typeof o.notes === 'string' ? o.notes.slice(0, 2000) : '',
  };
}

function outcomeFile(dir: string, id: string): string {
  return path.join(dir, `${id}.json`);
}

/** Read every saved outcome, newest first. Bad files are skipped. */
async function readAllOutcomes(dir: string): Promise<PrintOutcome[]> {
  let names: string[] = [];
  try {
    names = await fs.readdir(dir);
  } catch {
    return [];
  }
  const outcomes: PrintOutcome[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    try {
      const raw = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8')) as unknown;
      const outcome = cleanOutcome(raw);
      if (outcome) outcomes.push(outcome);
    } catch {
      // Skip a damaged file.
    }
  }
  outcomes.sort((a, b) => b.savedAt - a.savedAt);
  return outcomes;
}

/** Read the newest saved outcomes. */
export async function listOutcomes(dir: string): Promise<PrintOutcomeListResult> {
  return { outcomes: (await readAllOutcomes(dir)).slice(0, MAX_OUTCOMES) };
}

/** Save one outcome as its own JSON file and return the stored copy. */
export async function saveOutcome(dir: string, input: PrintOutcomeInput): Promise<PrintOutcomeSaveResult> {
  try {
    if (!input || typeof input !== 'object') return { ok: false, error: 'The print outcome is empty.' };
    if (!STATES.has(input.state)) return { ok: false, error: 'The print outcome has an unknown state.' };
    const gcode = typeof input.gcode === 'string' ? input.gcode : '';
    if (gcode.length > MAX_GCODE) return { ok: false, error: 'The G-code is too large to save with the outcome.' };
    const id = cleanId(input.id) || `out_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const outcome = cleanOutcome({
      ...input,
      id,
      savedAt: typeof input.savedAt === 'number' && Number.isFinite(input.savedAt) ? input.savedAt : Date.now(),
    });
    if (!outcome) return { ok: false, error: 'The print outcome could not be saved.' };
    await fs.mkdir(dir, { recursive: true });
    const file = outcomeFile(dir, id);
    const tmp = `${file}.part`;
    await fs.writeFile(tmp, JSON.stringify(outcome), 'utf8');
    await fs.rename(tmp, file);
    // Keep the folder bounded: remove the oldest files beyond MAX_OUTCOMES.
    const all = await readAllOutcomes(dir);
    for (const old of all.slice(MAX_OUTCOMES)) {
      await fs.rm(outcomeFile(dir, old.id), { force: true }).catch(() => undefined);
    }
    return { ok: true, outcome };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Delete one saved outcome. */
export async function deleteOutcome(dir: string, id: string): Promise<void> {
  const key = cleanId(id);
  if (!key) return;
  await fs.rm(outcomeFile(dir, key), { force: true }).catch(() => undefined);
}
