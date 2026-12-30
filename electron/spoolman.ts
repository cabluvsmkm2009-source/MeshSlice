// Talk to Spoolman (filament manager): check the server, list spools, read one spool, subtract used filament.
// No Electron import, so the functions can be tested against a local mock server.
import type {
  PrinterConfig,
  PrinterSpoolmanInfo,
  PrinterTestResult,
  SpoolmanListResult,
  SpoolmanSpoolSummary,
  SpoolmanUseResult,
} from '../src/shared/api';

const TIMEOUT_MS = 15_000;

function msg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Spoolman address: the given text, or the usual local address when empty. A pasted /api/v1 suffix is dropped. */
export function spoolmanBaseUrl(raw: string | undefined): string {
  let s = String(raw ?? '')
    .trim()
    .replace(/\/+$/, '');
  if (!s) return 'http://spoolman.local:7912';
  s = s.replace(/\/api\/v1$/i, '');
  return /^https?:\/\//i.test(s) ? s : `http://${s}`;
}

async function spoolmanSend(root: string, path: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(root + path, {
      ...init,
      headers: { ...((init.headers as Record<string, string> | undefined) ?? {}) },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new Error(`Could not reach Spoolman at ${root}. Check the server address and that Spoolman is running.`);
  }
}

async function responseDetail(res: Response): Promise<string> {
  try {
    const text = (await res.text()).trim();
    if (!text) return '';
    try {
      const o = JSON.parse(text) as Record<string, unknown>;
      if (o && typeof o === 'object') return String(o.message ?? o.detail ?? text).trim();
    } catch {
      // Plain text answers are fine.
    }
    return text;
  } catch {
    return '';
  }
}

async function failText(res: Response, kind: 'spool' | 'server'): Promise<string> {
  const detail = await responseDetail(res);
  if (res.status === 404) {
    const extra = detail && !/^not found\.?$/i.test(detail) ? ` (${detail.slice(0, 120)})` : '';
    if (kind === 'spool') return `Spoolman could not find that spool${extra}. Click Load spools and pick the spool again.`;
    return `Spoolman answered with status 404${extra}. Check the server address. A Spoolman address has no /api/v1 at the end.`;
  }
  return `Spoolman answered with status ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`;
}

interface RawSpool {
  id?: unknown;
  remaining_weight?: unknown;
  used_weight?: unknown;
  filament?: {
    name?: unknown;
    material?: unknown;
    color_hex?: unknown;
    weight?: unknown;
    vendor?: { name?: unknown } | null;
  } | null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Remaining filament in grams: remaining_weight, or the filament weight minus the used weight. */
function remainingGrams(s: RawSpool): number | null {
  const rem = num(s.remaining_weight);
  if (rem !== null) return Math.max(0, rem);
  const total = num(s.filament?.weight);
  const used = num(s.used_weight);
  if (total !== null && used !== null) return Math.max(0, total - used);
  return null;
}

function spoolSummary(s: RawSpool): SpoolmanSpoolSummary {
  const f = s.filament ?? {};
  const material = typeof f.material === 'string' ? f.material.trim() : '';
  const name = typeof f.name === 'string' ? f.name.trim() : '';
  const vendor = typeof f.vendor?.name === 'string' ? f.vendor.name.trim() : '';
  const label = [name || material || 'Filament', vendor].filter(Boolean).join(' · ');
  const color = typeof f.color_hex === 'string' ? f.color_hex.trim().replace(/^#/, '') : '';
  return {
    id: String(s.id ?? ''),
    name: label,
    material,
    colorHex: /^[0-9a-fA-F]{6}$/.test(color) ? color.toUpperCase() : '',
    remainingWeight: remainingGrams(s),
  };
}

/** Check the Spoolman server and read its version. */
export async function testSpoolman(url: string): Promise<PrinterTestResult> {
  try {
    const root = spoolmanBaseUrl(url);
    const res = await spoolmanSend(root, '/api/v1/info');
    if (!res.ok) return { ok: false, error: await failText(res, 'server') };
    let version = '';
    try {
      const body = (await res.json()) as { version?: unknown };
      if (typeof body.version === 'string') version = body.version;
    } catch {
      // A server without a version body still answered.
    }
    return { ok: true, version: `Spoolman ${version}`.trim() };
  } catch (err) {
    return { ok: false, error: msg(err) };
  }
}

/** List the active spools in Spoolman. Never throws. */
export async function listSpoolmanSpools(url: string): Promise<SpoolmanListResult> {
  try {
    const root = spoolmanBaseUrl(url);
    const res = await spoolmanSend(root, '/api/v1/spool');
    if (!res.ok) return { ok: false, error: await failText(res, 'server') };
    const body = (await res.json()) as unknown;
    if (!Array.isArray(body)) return { ok: false, error: 'Spoolman sent an answer that MeshSlice Studio could not read.' };
    const spools = body
      .filter((s): s is RawSpool => !!s && typeof s === 'object')
      .map(spoolSummary)
      .filter((s) => s.id !== '');
    return { ok: true, spools };
  } catch (err) {
    return { ok: false, error: msg(err) };
  }
}

/** Read the linked spool for the printer status. Never throws. */
export async function fetchSpoolmanInfo(cfg: PrinterConfig): Promise<PrinterSpoolmanInfo> {
  const id = String(cfg.spoolmanSpoolId ?? '').trim();
  const empty = (error: string): PrinterSpoolmanInfo => ({
    spoolId: id,
    name: '',
    colorHex: '',
    remainingWeight: null,
    error,
  });
  try {
    if (!id) return empty('No Spoolman spool is picked.');
    const root = spoolmanBaseUrl(cfg.spoolmanUrl);
    const res = await spoolmanSend(root, `/api/v1/spool/${encodeURIComponent(id)}`);
    if (!res.ok) return empty(await failText(res, 'spool'));
    const raw = (await res.json()) as RawSpool;
    const s = spoolSummary(raw);
    return {
      spoolId: id,
      name: s.name,
      colorHex: s.colorHex,
      remainingWeight: s.remainingWeight,
    };
  } catch (err) {
    return empty(msg(err));
  }
}

/** Subtract the filament used (grams) from a spool. Never throws. */
export async function useSpoolman(url: string, spoolId: string, grams: number): Promise<SpoolmanUseResult> {
  try {
    const id = String(spoolId ?? '').trim();
    if (!id) return { ok: false, error: 'No Spoolman spool is linked to this printer.' };
    if (!Number.isFinite(grams) || grams <= 0) {
      return { ok: false, error: 'There is no filament weight to subtract.' };
    }
    const root = spoolmanBaseUrl(url);
    const weight = Math.round(grams * 100) / 100;
    const res = await spoolmanSend(root, `/api/v1/spool/${encodeURIComponent(id)}/use`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ use_weight: weight }),
    });
    if (!res.ok) return { ok: false, error: await failText(res, 'spool') };
    let remainingWeight: number | null = null;
    try {
      remainingWeight = remainingGrams((await res.json()) as RawSpool);
    } catch {
      // The use was saved even when the reply has no spool body.
    }
    return { ok: true, remainingWeight };
  } catch (err) {
    return { ok: false, error: msg(err) };
  }
}
