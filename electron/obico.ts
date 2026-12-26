// Talk to Obico (The Spaghetti Detective): list printers, read AI failure detection state, answer alerts.
// No Electron import, so the functions can be tested against a local mock server.
import type {
  ObicoAction,
  ObicoListResult,
  PrinterActionResult,
  PrinterConfig,
  PrinterObicoInfo,
  PrinterTestResult,
} from '../src/shared/api';

const TIMEOUT_MS = 15_000;

function msg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function obicoBaseUrl(raw: string | undefined): string {
  const s = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!s) return 'https://app.obico.io';
  return /^https?:\/\//i.test(s) ? s : `https://${s}`;
}

async function obicoSend(
  url: string | undefined,
  token: string | undefined,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const root = obicoBaseUrl(url);
  const key = String(token ?? '').trim();
  if (!key) throw new Error('Add the Obico API token first.');
  try {
    return await fetch(root + path, {
      ...init,
      headers: { Authorization: `Bearer ${key}`, ...((init.headers as Record<string, string> | undefined) ?? {}) },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new Error(`Could not reach Obico at ${root}. Check the server address and the internet connection.`);
  }
}

/** Read the error text of an Obico reply. Returns '' when the body has none. */
async function responseDetail(res: Response): Promise<string> {
  try {
    const text = (await res.text()).trim();
    if (!text) return '';
    try {
      const o = JSON.parse(text) as Record<string, unknown>;
      if (o && typeof o === 'object') return String(o.detail ?? o.error ?? text).trim();
    } catch {
      // Plain text answers are fine.
    }
    return text;
  } catch {
    return '';
  }
}

async function obicoFailText(res: Response): Promise<string> {
  if (res.status === 401 || res.status === 403) {
    return 'The Obico API token was refused. Copy the token from your Obico account settings and try again.';
  }
  const detail = await responseDetail(res);
  if (res.status === 404) {
    if (!detail || /^not found\.?$/i.test(detail)) {
      return 'Obico could not find that printer. Click Load printers and pick the printer again.';
    }
    return `Obico answered with status 404: ${detail.slice(0, 200)}`;
  }
  return `Obico answered with status ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`;
}

/** Check the Obico server address and token. */
export async function testObico(url: string, token: string): Promise<PrinterTestResult> {
  try {
    const res = await obicoSend(url, token, '/api/v1/version/');
    if (!res.ok) return { ok: false, error: await obicoFailText(res) };
    let version = '';
    try {
      const body = (await res.json()) as { version?: unknown };
      if (typeof body.version === 'string') version = body.version;
    } catch {
      // A server without a version body still answered.
    }
    return { ok: true, version: `Obico ${version}`.trim() };
  } catch (err) {
    return { ok: false, error: msg(err) };
  }
}

/** List the printers in an Obico account. Never throws. */
export async function listObicoPrinters(url: string, token: string): Promise<ObicoListResult> {
  try {
    const res = await obicoSend(url, token, '/api/v1/printers/');
    if (!res.ok) return { ok: false, error: await obicoFailText(res) };
    const body = (await res.json()) as unknown;
    if (!Array.isArray(body)) return { ok: false, error: 'Obico sent an answer that MeshSlice Studio could not read.' };
    const printers = body
      .filter((p): p is Record<string, unknown> => !!p && typeof p === 'object')
      .map((p) => ({
        id: String(p.id ?? ''),
        name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : `Printer ${String(p.id ?? '')}`.trim(),
        agentConnected: p.agent_connected === true,
      }))
      .filter((p) => p.id !== '');
    return { ok: true, printers };
  } catch (err) {
    return { ok: false, error: msg(err) };
  }
}

function obicoInfo(over: Partial<PrinterObicoInfo> = {}): PrinterObicoInfo {
  return {
    watching: false,
    notWatchingReason: '',
    risk: null,
    alerted: false,
    pausedByObico: false,
    muted: false,
    agentConnected: false,
    printing: false,
    ...over,
  };
}

/** True when the alert has no later acknowledgement. Timestamps decide, so a new alert shows again. */
function isUnansweredAlert(alertedAt: string, acknowledgedAt: string): boolean {
  if (!alertedAt) return false;
  if (!acknowledgedAt) return true;
  const a = Date.parse(alertedAt);
  const b = Date.parse(acknowledgedAt);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  return b < a;
}

/** Read the failure detection state of the linked Obico printer. Never throws. */
export async function fetchObicoInfo(cfg: PrinterConfig): Promise<PrinterObicoInfo> {
  try {
    const id = String(cfg.obicoPrinterId ?? '').trim();
    if (!id) return obicoInfo({ error: 'No Obico printer is picked.' });
    const res = await obicoSend(cfg.obicoUrl, cfg.obicoToken, `/api/v1/printers/${encodeURIComponent(id)}/`);
    if (!res.ok) return obicoInfo({ error: await obicoFailText(res) });
    const p = (await res.json()) as Record<string, unknown>;
    const cur =
      p.current_print && typeof p.current_print === 'object' ? (p.current_print as Record<string, unknown>) : null;
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    const alertedAt = cur ? str(cur.alerted_at) : '';
    const acknowledgedAt = cur ? str(cur.alert_acknowledged_at) : '';
    const mutedAt = cur ? str(cur.alert_muted_at) : '';
    const pausedAt = cur ? str(cur.paused_at) : '';
    const risk =
      typeof p.normalized_p === 'number' && Number.isFinite(p.normalized_p)
        ? Math.max(0, Math.min(1, p.normalized_p))
        : null;
    const printing = !!cur;
    const muted = !!mutedAt;
    const reason = str(p.not_watching_reason);
    return obicoInfo({
      watching: printing && p.watching_enabled !== false && !reason && !muted,
      notWatchingReason: reason,
      risk,
      alerted: !muted && isUnansweredAlert(alertedAt, acknowledgedAt),
      pausedByObico: !!pausedAt,
      muted,
      agentConnected: p.agent_connected === true,
      printing,
    });
  } catch (err) {
    return obicoInfo({ error: msg(err) });
  }
}

/** Acknowledge a failure alert or mute alerts for the current print in Obico. Never throws. */
export async function runObicoAction(cfg: PrinterConfig, action: ObicoAction): Promise<PrinterActionResult> {
  try {
    const id = String(cfg.obicoPrinterId ?? '').trim();
    if (!id) return { ok: false, error: 'Pick an Obico printer in the printer settings first.' };
    const base = `/api/v1/printers/${encodeURIComponent(id)}`;
    const path = action === 'mute' ? `${base}/mute_current_print/?mute_alert=true` : `${base}/acknowledge_alert/`;
    const res = await obicoSend(cfg.obicoUrl, cfg.obicoToken, path, { method: 'POST' });
    if (!res.ok) return { ok: false, error: await obicoFailText(res) };
    let succeeded: unknown = null;
    try {
      const body = (await res.json()) as { succeeded?: unknown };
      succeeded = body.succeeded;
    } catch {
      // No body: treat as not done.
    }
    if (succeeded !== true) {
      return {
        ok: false,
        error: 'Obico could not send the command. The printer may not be printing, or the print ended.',
      };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: msg(err) };
  }
}
