// Talk to printers: OctoPrint and Moonraker (Klipper) over their local HTTP API.
// No Electron import, so the functions can be tested against a local mock server.
import type {
  PrinterAction,
  PrinterActionResult,
  PrinterConfig,
  PrinterStatus,
  PrinterTestResult,
  PrinterWebcamResult,
} from '../src/shared/api';

import { fetchObicoInfo, listObicoPrinters, runObicoAction, testObico } from './obico';
import { fetchSpoolmanInfo } from './spoolman';

export { listObicoPrinters, runObicoAction, testObico };

const TEST_TIMEOUT_MS = 15_000;
const UPLOAD_TIMEOUT_MS = 180_000;
const WEBCAM_TIMEOUT_MS = 8_000;
const MAX_WEBCAM_BYTES = 5 * 1024 * 1024;

function msg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function baseUrl(cfg: PrinterConfig): string {
  const raw = String(cfg.url ?? '')
    .trim()
    .replace(/\/+$/, '');
  if (!raw) throw new Error('The printer address is empty.');
  return /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
}

function authHeaders(cfg: PrinterConfig): Record<string, string> {
  // OctoPrint needs the key. Moonraker only uses it behind a proxy or with untrusted clients.
  return cfg.apiKey?.trim() ? { 'X-Api-Key': cfg.apiKey.trim() } : {};
}

async function send(
  cfg: PrinterConfig,
  path: string,
  init: RequestInit = {},
  timeoutMs = TEST_TIMEOUT_MS,
): Promise<Response> {
  const root = baseUrl(cfg);
  try {
    return await fetch(root + path, {
      ...init,
      headers: { ...authHeaders(cfg), ...((init.headers as Record<string, string> | undefined) ?? {}) },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error(
      `Could not reach the printer at ${root}. Check the address and that the printer is on and on the same network.`,
    );
  }
}

async function failText(cfg: PrinterConfig, res: Response): Promise<string> {
  const label = cfg.kind === 'octoprint' ? 'OctoPrint' : 'Moonraker';
  if (res.status === 401 || res.status === 403) {
    return cfg.kind === 'octoprint'
      ? 'The API key was refused. Copy the API key from OctoPrint settings and try again.'
      : 'The printer refused the request. Check the address and any key or password in front of it.';
  }
  let detail = '';
  try {
    detail = (await res.text()).trim().slice(0, 200);
  } catch {
    // The body is optional.
  }
  return `${label} answered with status ${res.status}${detail ? `: ${detail}` : ''}`;
}

/** Check that the printer answers. */
export async function testPrinter(cfg: PrinterConfig): Promise<PrinterTestResult> {
  try {
    if (cfg.kind === 'octoprint') {
      const res = await send(cfg, '/api/version');
      if (!res.ok) return { ok: false, error: await failText(cfg, res) };
      const v = (await res.json()) as { text?: string; server?: string; api?: string };
      return { ok: true, version: `OctoPrint ${v.text ?? v.server ?? v.api ?? ''}`.trim() };
    }
    const res = await send(cfg, '/server/info');
    if (!res.ok) return { ok: false, error: await failText(cfg, res) };
    const info = (await res.json()) as {
      result?: { moonraker_version?: string; klippy_connected?: boolean; klippy_state?: string };
    };
    const r = info.result ?? {};
    if (r.klippy_connected === false) {
      return { ok: false, error: 'Moonraker answered, but Klipper is not connected to it.' };
    }
    return {
      ok: true,
      version: `Moonraker ${r.moonraker_version ?? ''} with Klipper ${r.klippy_state ?? ''}`.trim(),
    };
  } catch (err) {
    return { ok: false, error: msg(err) };
  }
}

function emptyStatus(error?: string): PrinterStatus {
  return {
    state: error ? 'offline' : 'idle',
    stateText: '',
    fileName: '',
    progress: 0,
    layer: null,
    layers: null,
    nozzleTemp: null,
    nozzleTarget: null,
    bedTemp: null,
    bedTarget: null,
    timeElapsed: null,
    timeRemaining: null,
    error,
  };
}

interface OctoJob {
  job?: { file?: { name?: string } };
  progress?: { completion?: number | null; printTime?: number | null; printTimeLeft?: number | null };
  state?: string;
}

interface OctoPrinter {
  temperature?: {
    tool0?: { actual?: number; target?: number };
    bed?: { actual?: number; target?: number };
  };
  state?: {
    text?: string;
    flags?: { printing?: boolean; paused?: boolean; error?: boolean; closedOrError?: boolean };
  };
}

interface MoonStatus {
  result?: {
    status?: {
      print_stats?: {
        filename?: string;
        state?: string;
        print_duration?: number;
        message?: string;
        info?: { current_layer?: number | null; total_layer?: number | null };
      };
      virtual_sdcard?: {
        progress?: number;
      };
      display_status?: { progress?: number };
      extruder?: { temperature?: number; target?: number };
      heater_bed?: { temperature?: number; target?: number };
    };
  };
}

/** Read the current job, progress and temperatures. Never throws. */
async function readPrinterStatus(cfg: PrinterConfig): Promise<PrinterStatus> {
  try {
    if (cfg.kind === 'octoprint') {
      const jobRes = await send(cfg, '/api/job');
      if (!jobRes.ok) return emptyStatus(await failText(cfg, jobRes));
      const job = (await jobRes.json()) as OctoJob;
      let printer: OctoPrinter | null = null;
      try {
        const pr = await send(cfg, '/api/printer');
        if (pr.ok) printer = (await pr.json()) as OctoPrinter;
      } catch {
        // The printer endpoint is not available in every state.
      }
      const flags = printer?.state?.flags ?? {};
      const stateText = printer?.state?.text ?? job.state ?? '';
      let state: PrinterStatus['state'] = 'idle';
      if (flags.error || /\berror\b/i.test(stateText)) state = 'error';
      else if (flags.printing || job.state === 'Printing' || job.state === 'Starting' || job.state === 'Cancelling') {
        state = 'printing';
      } else if (flags.paused || job.state === 'Paused') state = 'paused';
      else if (flags.closedOrError || /offline|closed/i.test(stateText) || job.state === 'Offline') state = 'offline';
      const tool = printer?.temperature?.tool0;
      const bed = printer?.temperature?.bed;
      const completion = job.progress?.completion;
      return {
        state,
        stateText,
        fileName: job.job?.file?.name ?? '',
        progress: typeof completion === 'number' && Number.isFinite(completion) ? Math.max(0, Math.min(100, completion)) : 0,
        layer: null,
        layers: null,
        nozzleTemp: tool?.actual ?? null,
        nozzleTarget: tool?.target ?? null,
        bedTemp: bed?.actual ?? null,
        bedTarget: bed?.target ?? null,
        timeElapsed: job.progress?.printTime ?? null,
        timeRemaining: job.progress?.printTimeLeft ?? null,
      };
    }

    const res = await send(
      cfg,
      '/printer/objects/query?print_stats&virtual_sdcard&display_status&extruder&heater_bed',
    );
    if (!res.ok) return emptyStatus(await failText(cfg, res));
    const body = (await res.json()) as MoonStatus;
    const s = body.result?.status ?? {};
    const stats = s.print_stats ?? {};
    const sd = s.virtual_sdcard ?? {};
    const rawState = String(stats.state ?? '');
    let state: PrinterStatus['state'] = 'idle';
    if (rawState === 'printing') state = 'printing';
    else if (rawState === 'paused') state = 'paused';
    else if (rawState === 'error') state = 'error';
    const frac = s.display_status?.progress ?? sd.progress ?? 0;
    const progress = Math.max(0, Math.min(100, (Number.isFinite(frac) ? frac : 0) * 100));
    const elapsed = typeof stats.print_duration === 'number' ? stats.print_duration : null;
    let remaining: number | null = null;
    if (state === 'printing' || state === 'paused') {
      if (elapsed && progress > 0 && progress < 100) remaining = Math.round(elapsed / (progress / 100) - elapsed);
    }
    return {
      state,
      stateText: rawState || stats.message || '',
      fileName: stats.filename ?? '',
      progress,
      // Klipper reports the layer only after the G-code sends SET_PRINT_STATS_INFO.
      layer: typeof stats.info?.current_layer === 'number' ? stats.info.current_layer : null,
      layers: typeof stats.info?.total_layer === 'number' ? stats.info.total_layer : null,
      nozzleTemp: s.extruder?.temperature ?? null,
      nozzleTarget: s.extruder?.target ?? null,
      bedTemp: s.heater_bed?.temperature ?? null,
      bedTarget: s.heater_bed?.target ?? null,
      timeElapsed: elapsed,
      timeRemaining: remaining,
      error: state === 'error' && stats.message ? String(stats.message) : undefined,
    };
  } catch (err) {
    return emptyStatus(msg(err));
  }
}

/** Read printer status. A linked Obico printer adds its failure detection state. Never throws. */
export async function fetchPrinterStatus(cfg: PrinterConfig): Promise<PrinterStatus> {
  let status = await readPrinterStatus(cfg);
  if (String(cfg.obicoPrinterId ?? '').trim() && String(cfg.obicoToken ?? '').trim()) {
    status = { ...status, obico: await fetchObicoInfo(cfg) };
  }
  if (String(cfg.spoolmanSpoolId ?? '').trim()) {
    status = { ...status, spoolman: await fetchSpoolmanInfo(cfg) };
  }
  return status;
}

/** Upload G-code and start the print. */
export async function printGcode(cfg: PrinterConfig, fileName: string, gcode: string): Promise<PrinterActionResult> {
  try {
    const safeName =
      String(fileName ?? '')
        .replace(/[^\w .-]+/g, '_')
        .replace(/\.gcode$/i, '')
        .trim() || 'meshslice';
    const name = `${safeName}.gcode`;
    const form = new FormData();
    form.append('file', new Blob([gcode], { type: 'text/x-gcode' }), name);
    if (cfg.kind === 'octoprint') {
      form.append('print', 'true');
      const res = await send(cfg, '/api/files/local', { method: 'POST', body: form }, UPLOAD_TIMEOUT_MS);
      if (!res.ok) return { ok: false, error: await failText(cfg, res) };
      try {
        const body = (await res.json()) as { effectivePrint?: boolean };
        if (body.effectivePrint === false) {
          return {
            ok: false,
            error:
              'The file was uploaded, but OctoPrint did not start the print. The printer may be busy or not operational.',
          };
        }
      } catch {
        // Some versions and proxies send no body. The upload itself worked.
      }
      return { ok: true };
    }
    // Moonraker: upload to the gcodes folder, then start the print by name.
    form.append('root', 'gcodes');
    const up = await send(cfg, '/server/files/upload', { method: 'POST', body: form }, UPLOAD_TIMEOUT_MS);
    if (!up.ok) return { ok: false, error: await failText(cfg, up) };
    const start = await send(cfg, `/printer/print/start?filename=${encodeURIComponent(name)}`, { method: 'POST' });
    if (!start.ok) return { ok: false, error: await failText(cfg, start) };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: msg(err) };
  }
}

/** Snapshot address: the saved webcam URL, or /webcam/?action=snapshot on the printer address. */
export function webcamUrlFor(cfg: PrinterConfig): string {
  const root = baseUrl(cfg);
  const raw = String(cfg.webcamUrl ?? '').trim() || '/webcam/?action=snapshot';
  let url: URL;
  try {
    url = new URL(raw, root + '/');
  } catch {
    throw new Error('The webcam address is not valid. Use http://, https:// or a path such as /webcam/?action=snapshot.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('The webcam address must start with http:// or https://.');
  }
  return url.toString();
}

const MAX_WEBCAM_HOPS = 3;
const WEBCAM_TOO_LARGE = 'The webcam picture is too large (more than 5 MB).';

function isTimeout(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'TimeoutError' || err.name === 'AbortError' || /timed? ?out/i.test(err.message))
  );
}

/** Read one webcam snapshot. Never throws. Returns the picture as a data URL. */
export async function fetchPrinterWebcam(cfg: PrinterConfig): Promise<PrinterWebcamResult> {
  try {
    const root = new URL(baseUrl(cfg));
    let target = new URL(webcamUrlFor(cfg));
    // Send the API key only to the printer itself, not to a camera on another host.
    const headersFor = (u: URL) => (u.origin === root.origin ? authHeaders(cfg) : {});
    try {
      let res: Response;
      for (let hop = 0; ; hop++) {
        res = await fetch(target, {
          headers: headersFor(target),
          redirect: 'manual',
          cache: 'no-store',
          signal: AbortSignal.timeout(WEBCAM_TIMEOUT_MS),
        });
        // Follow redirects by hand, so the API key never goes to another host.
        const loc = res.headers.get('location');
        if (res.status >= 300 && res.status < 400 && loc) {
          let next: URL;
          try {
            next = new URL(loc, target);
          } catch {
            return { ok: false, error: 'The webcam redirected to an address that is not valid.' };
          }
          if (next.protocol !== 'http:' && next.protocol !== 'https:') {
            return { ok: false, error: 'The webcam address must start with http:// or https://.' };
          }
          if (hop >= MAX_WEBCAM_HOPS) return { ok: false, error: 'The webcam redirected too many times.' };
          target = next;
          continue;
        }
        break;
      }
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          return {
            ok: false,
            error: `The webcam refused the request (status ${res.status}). Check the webcam address and the API key.`,
          };
        }
        const custom = String(cfg.webcamUrl ?? '').trim();
        const hint =
          !custom && cfg.kind === 'moonraker'
            ? ' On Klipper the camera is often served by Mainsail or Fluidd, not by Moonraker itself; enter that snapshot URL as the Webcam URL.'
            : '';
        return { ok: false, error: `The webcam answered with status ${res.status}.${hint}` };
      }
      const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      if (type.startsWith('multipart/')) {
        return {
          ok: false,
          error:
            'This looks like a live stream address, not a snapshot. Use the snapshot address instead, for example /webcam/?action=snapshot.',
        };
      }
      if (!type.startsWith('image/')) {
        return {
          ok: false,
          error: `The webcam address did not return an image${type ? ` (got ${type})` : ''}. Check the webcam address.`,
        };
      }
      const declared = Number(res.headers.get('content-length') ?? '');
      if (Number.isFinite(declared) && declared > MAX_WEBCAM_BYTES) return { ok: false, error: WEBCAM_TOO_LARGE };
      const reader = res.body?.getReader();
      if (!reader) return { ok: false, error: 'The webcam returned an empty picture.' };
      // Stop as soon as the reply passes the size cap, so an endless stream cannot fill memory.
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.length === 0) continue;
        total += value.length;
        if (total > MAX_WEBCAM_BYTES) {
          await reader.cancel().catch(() => {});
          return { ok: false, error: WEBCAM_TOO_LARGE };
        }
        chunks.push(value);
      }
      const buf = Buffer.concat(chunks, total);
      if (buf.length === 0) return { ok: false, error: 'The webcam returned an empty picture.' };
      return { ok: true, dataUrl: `data:${type};base64,${buf.toString('base64')}` };
    } catch (err) {
      if (isTimeout(err)) {
        return {
          ok: false,
          error: `The webcam did not answer in time (${target.origin}). Check the webcam address and that the camera is on.`,
        };
      }
      return {
        ok: false,
        error: `Could not reach the webcam at ${target.origin}. Check the webcam address and that the printer is on.`,
      };
    }
  } catch (err) {
    return { ok: false, error: msg(err) };
  }
}

/** Pause, resume or cancel the current print. */
export async function runPrinterAction(cfg: PrinterConfig, action: PrinterAction): Promise<PrinterActionResult> {
  try {
    if (cfg.kind === 'octoprint') {
      const body = action === 'cancel' ? { command: 'cancel' } : { command: 'pause', action };
      const res = await send(cfg, '/api/job', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) return { ok: false, error: await failText(cfg, res) };
      return { ok: true };
    }
    const path =
      action === 'pause' ? '/printer/print/pause' : action === 'resume' ? '/printer/print/resume' : '/printer/print/cancel';
    const res = await send(cfg, path, { method: 'POST' });
    if (!res.ok) return { ok: false, error: await failText(cfg, res) };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: msg(err) };
  }
}
