// Talk to printers: OctoPrint, Moonraker (Klipper) and PrusaLink over their local HTTP API.
// Bambu Lab printers use other protocols and have their own file.
// No Electron import, so the functions can be tested against a local mock server.
import type {
  PrinterAction,
  PrinterActionResult,
  PrinterConfig,
  PrinterControl,
  PrinterStatus,
  PrinterTestResult,
  PrinterWebcamResult,
} from '../src/shared/api';

import { clearingLines, clearingProblem } from '../src/core/bedClearing';
import { controlGcode } from '../src/core/printerControls';
import { bambuAction, bambuGcode, bambuPrint, bambuSnapshot, bambuStatus, testBambu } from './bambu';
import { fetchObicoInfo, listObicoPrinters, runObicoAction, testObico } from './obico';
import { fetchSpoolmanInfo } from './spoolman';
import { linkedInfo } from './linked-info';

export { listObicoPrinters, runObicoAction, testObico };

const TEST_TIMEOUT_MS = 15_000;
const UPLOAD_TIMEOUT_MS = 180_000;
const WEBCAM_TIMEOUT_MS = 8_000;
/** Moonraker answers a G-code script only when it is done, and a plate change takes minutes. */
const CLEAR_TIMEOUT_MS = 10 * 60_000;
/** Times that the tests make shorter. */
export const printerNet = {
  /** Klipper answers pause, homing and the like only when it is done with them. */
  commandMs: 60_000,
  /** Nobody may wait long to hear that an emergency stop was not confirmed. */
  stopMs: 15_000,
  /** How long the status of a printer waits for Obico and Spoolman. */
  linkedMs: 1000,
};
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

/** What to tell the user when the printer address answers with another address. */
function redirectText(root: string, path: string, location: string | null): string {
  let to = '';
  try {
    if (location) to = new URL(location, root + path).toString();
  } catch {
    // An address that cannot be read is not shown.
  }
  const start = `${root} sends MeshSlice Studio on to ${to || 'another address'}, so nothing reached the printer.`;
  // The same path at another place: that place is the printer address. Anything else, such as a login page, is not.
  return to.endsWith(path)
    ? `${start} Enter ${to.slice(0, -path.length)} in the printer settings.`
    : `${start} Check the address in the printer settings.`;
}

/** The printer took the request, but did not answer in time. */
class NoAnswerYet extends Error {}

/** A request that got through and then waited too long. A printer that cannot be reached at all fails sooner, in another way. */
function isLate(err: unknown): boolean {
  const cause = err instanceof Error ? (err.cause as { code?: string } | undefined) : undefined;
  return (err instanceof Error && err.name === 'TimeoutError') || cause?.code === 'UND_ERR_HEADERS_TIMEOUT';
}

/** What to say about a command that failed. One without an answer may still be carried out. */
function commandFailed(err: unknown): PrinterActionResult {
  if (!(err instanceof NoAnswerYet)) return { ok: false, error: msg(err) };
  return {
    ok: false,
    unconfirmed: true,
    error:
      'The command was sent, but the printer has not confirmed it yet. It may still be working on it. Look at the printer before you send it again.',
  };
}

async function send(cfg: PrinterConfig, path: string, init: RequestInit = {}, timeoutMs = TEST_TIMEOUT_MS): Promise<Response> {
  const root = baseUrl(cfg);
  let res: Response;
  try {
    res = await fetch(root + path, {
      ...init,
      // Following a redirect turns a command into a plain read and hands the key to the new address.
      redirect: 'manual',
      headers: { ...authHeaders(cfg), ...((init.headers as Record<string, string> | undefined) ?? {}) },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const text = `Could not reach the printer at ${root}. Check the address and that the printer is on and on the same network.`;
    throw isLate(err) ? new NoAnswerYet(text) : new Error(text);
  }
  if (res.status >= 300 && res.status < 400) {
    throw new Error(redirectText(root, path, res.headers.get('location')));
  }
  return res;
}

async function failText(cfg: PrinterConfig, res: Response): Promise<string> {
  const label = cfg.kind === 'octoprint' ? 'OctoPrint' : cfg.kind === 'prusalink' ? 'PrusaLink' : 'Moonraker';
  if (res.status === 401 || res.status === 403) {
    if (cfg.kind === 'octoprint') {
      return 'The API key was refused. Copy the API key from OctoPrint settings and try again.';
    }
    if (cfg.kind === 'prusalink') {
      return 'PrusaLink refused the API key. Copy the API key from the printer web page and try again.';
    }
    return 'The printer refused the request. Check the address and any key or password in front of it.';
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
  if (cfg.kind === 'bambu') return testBambu(cfg);
  try {
    if (cfg.kind === 'octoprint') {
      const res = await send(cfg, '/api/version');
      if (!res.ok) return { ok: false, error: await failText(cfg, res) };
      const v = (await res.json()) as { text?: string; server?: string; api?: string };
      return { ok: true, version: `OctoPrint ${v.text ?? v.server ?? v.api ?? ''}`.trim() };
    }
    if (cfg.kind === 'prusalink') {
      const res = await send(cfg, '/api/version');
      if (!res.ok) return { ok: false, error: await failText(cfg, res) };
      const v = (await res.json()) as { api?: string; server?: string; text?: string; firmware?: string; hostname?: string };
      return {
        ok: true,
        version: `PrusaLink ${v.api ?? v.server ?? v.firmware ?? v.text ?? ''}`.trim(),
      };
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

interface PrusaStatus {
  printer?: {
    state?: string;
    temp_nozzle?: number;
    target_nozzle?: number;
    temp_bed?: number;
    target_bed?: number;
    status_printer?: { ok?: boolean; message?: string };
  };
  job?: {
    id?: number;
    progress?: number;
    time_printing?: number;
    time_remaining?: number;
    file?: { name?: string; display_name?: string };
  };
}

interface PrusaJob {
  id?: number;
  progress?: number;
  time_printing?: number;
  time_remaining?: number;
  file?: { name?: string; display_name?: string };
}

/** Read a PrusaLink status document and map it to PrinterStatus. Pure. */
export function mapPrusaLinkStatus(body: PrusaStatus): PrinterStatus {
  const p = body.printer ?? {};
  const raw = String(p.state ?? '').toUpperCase();
  let state: PrinterStatus['state'] = 'idle';
  if (raw === 'PRINTING') state = 'printing';
  else if (raw === 'PAUSED' || raw === 'ATTENTION') state = 'paused';
  else if (raw === 'ERROR') state = 'error';
  else if (raw === 'IDLE' || raw === 'READY' || raw === 'FINISHED' || raw === 'STOPPED' || raw === 'BUSY') state = 'idle';
  const j = body.job ?? {};
  const progress = typeof j.progress === 'number' && Number.isFinite(j.progress) ? Math.max(0, Math.min(100, j.progress)) : 0;
  const problem = p.status_printer && p.status_printer.ok === false ? String(p.status_printer.message ?? '') : '';
  return {
    state,
    stateText: raw || p.state || '',
    fileName: j.file?.display_name ?? j.file?.name ?? '',
    progress,
    layer: null,
    layers: null,
    nozzleTemp: typeof p.temp_nozzle === 'number' ? p.temp_nozzle : null,
    nozzleTarget: typeof p.target_nozzle === 'number' ? p.target_nozzle : null,
    bedTemp: typeof p.temp_bed === 'number' ? p.temp_bed : null,
    bedTarget: typeof p.target_bed === 'number' ? p.target_bed : null,
    timeElapsed: typeof j.time_printing === 'number' ? j.time_printing : null,
    timeRemaining: typeof j.time_remaining === 'number' ? j.time_remaining : null,
    error: state === 'error' ? problem || 'The printer reported an error.' : undefined,
    ...(raw === 'BUSY' ? { busy: true } : {}),
  };
}

/** Read the current PrusaLink job. Returns null when the printer is idle (204). */
async function readPrusaJob(cfg: PrinterConfig): Promise<PrusaJob | null> {
  const res = await send(cfg, '/api/v1/job');
  if (res.status === 204) return null;
  if (!res.ok) throw new Error(await failText(cfg, res));
  const text = await res.text();
  if (!text.trim()) return null;
  return JSON.parse(text) as PrusaJob;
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

    if (cfg.kind === 'prusalink') {
      const res = await send(cfg, '/api/v1/status');
      if (!res.ok) return emptyStatus(await failText(cfg, res));
      const body = (await res.json()) as PrusaStatus;
      // The status page does not always carry the job file. Read the job when it is missing.
      const rawState = String(body.printer?.state ?? '').toUpperCase();
      if ((!body.job || (!body.job.file?.name && !body.job.file?.display_name)) && (rawState === 'PRINTING' || rawState === 'PAUSED')) {
        try {
          const job = await readPrusaJob(cfg);
          if (job) body.job = { ...body.job, ...job };
        } catch {
          // The main status is still useful without the file name.
        }
      }
      return mapPrusaLinkStatus(body);
    }

    const res = await send(cfg, '/printer/objects/query?print_stats&virtual_sdcard&display_status&extruder&heater_bed');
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
  const hasObico = String(cfg.obicoPrinterId ?? '').trim() && String(cfg.obicoToken ?? '').trim();
  const hasSpool = String(cfg.spoolmanSpoolId ?? '').trim();
  const key = (...parts: (string | undefined)[]) => JSON.stringify(parts);
  const [status, obico, spoolman] = await Promise.all([
    cfg.kind === 'bambu' ? bambuStatus(cfg) : readPrinterStatus(cfg),
    hasObico
      ? linkedInfo(key('obico', cfg.obicoUrl, cfg.obicoToken, cfg.obicoPrinterId), () => fetchObicoInfo(cfg), printerNet.linkedMs)
      : undefined,
    hasSpool
      ? linkedInfo(key('spoolman', cfg.spoolmanUrl, cfg.spoolmanSpoolId), () => fetchSpoolmanInfo(cfg), printerNet.linkedMs)
      : undefined,
  ]);
  return { ...status, ...(obico ? { obico } : {}), ...(spoolman ? { spoolman } : {}) };
}

/** Upload G-code and start the print. */
export async function printGcode(cfg: PrinterConfig, fileName: string, gcode: string): Promise<PrinterActionResult> {
  try {
    if (cfg.kind === 'bambu') return await bambuPrint(cfg, String(fileName ?? ''), gcode);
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
            error: 'The file was uploaded, but OctoPrint did not start the print. The printer may be busy or not operational.',
          };
        }
      } catch {
        // Some versions and proxies send no body. The upload itself worked.
      }
      return { ok: true };
    }
    if (cfg.kind === 'prusalink') {
      // PrusaLink: choose a writable storage, PUT the file, then POST to start it.
      // Print-After-Upload is not sent: older firmware read any value as true and started early.
      let storage = 'usb';
      try {
        const list = await send(cfg, '/api/v1/storage');
        if (list.ok) {
          const body = (await list.json()) as {
            storage_list?: { path?: string; name?: string; read_only?: boolean; available?: boolean }[];
          };
          const raw = Array.isArray(body) ? body : body.storage_list;
          if (Array.isArray(raw) && raw.length > 0) {
            const usable = raw
              .filter((x) => x && typeof x === 'object' && x.read_only !== true && x.available !== false)
              .map((x) => String(x.path ?? x.name ?? '').trim())
              .filter(Boolean);
            storage = usable.find((x) => x === 'usb') ?? usable.find((x) => x === 'local') ?? usable[0] ?? '';
            if (!storage) return { ok: false, error: 'PrusaLink has no writable storage. Insert a USB drive and try again.' };
          }
        } else if (list.status !== 404) {
          return { ok: false, error: await failText(cfg, list) };
        }
      } catch {
        // A printer with no storage endpoint uses the USB storage path.
      }
      const filePath = `/api/v1/files/${encodeURIComponent(storage)}/${encodeURIComponent(name)}`;
      const put = await send(
        cfg,
        filePath,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream', Overwrite: '?1' },
          body: gcode,
        },
        UPLOAD_TIMEOUT_MS,
      );
      if (!put.ok) {
        if (put.status === 409) {
          return { ok: false, error: 'The printer is busy or the file name is already in use. Try again when the printer is idle.' };
        }
        return { ok: false, error: await failText(cfg, put) };
      }
      const start = await send(cfg, filePath, { method: 'POST' });
      if (!start.ok) {
        return {
          ok: false,
          error: `The file was uploaded, but PrusaLink did not start the print: ${await failText(cfg, start)}`,
        };
      }
      return { ok: true };
    }
    // Moonraker: upload to the gcodes folder, then start the print by name.
    form.append('root', 'gcodes');
    const up = await send(cfg, '/server/files/upload', { method: 'POST', body: form }, UPLOAD_TIMEOUT_MS);
    if (!up.ok) return { ok: false, error: await failText(cfg, up) };
    try {
      const start = await send(cfg, `/printer/print/start?filename=${encodeURIComponent(name)}`, { method: 'POST' }, printerNet.commandMs);
      if (!start.ok) return { ok: false, error: await failText(cfg, start) };
    } catch (err) {
      // The print may be starting. As a failed job it would be offered again, and could print twice.
      // As a sent one, the next looks at the printer show if it runs.
      if (!(err instanceof NoAnswerYet)) throw err;
    }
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
    url = new URL(raw, `${root}/`);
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
  return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError' || /timed? ?out/i.test(err.message));
}

/** Read one webcam snapshot. Never throws. Returns the picture as a data URL. */
export async function fetchPrinterWebcam(cfg: PrinterConfig): Promise<PrinterWebcamResult> {
  if (cfg.kind === 'bambu' && !cfg.webcamUrl?.trim()) return bambuSnapshot(cfg);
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
    if (cfg.kind === 'bambu') return await bambuAction(cfg, action);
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
    if (cfg.kind === 'prusalink') {
      let job: PrusaJob | null;
      try {
        job = await readPrusaJob(cfg);
      } catch (err) {
        return { ok: false, error: msg(err) };
      }
      if (!job || typeof job.id !== 'number') {
        return { ok: false, error: 'PrusaLink has no active job to control.' };
      }
      const path = `/api/v1/job/${job.id}`;
      const init: RequestInit = action === 'cancel' ? { method: 'DELETE' } : { method: 'PUT' };
      const res = await send(cfg, action === 'cancel' ? path : `${path}/${action}`, init);
      if (!res.ok) return { ok: false, error: await failText(cfg, res) };
      return { ok: true };
    }
    const path = action === 'pause' ? '/printer/print/pause' : action === 'resume' ? '/printer/print/resume' : '/printer/print/cancel';
    const res = await send(cfg, path, { method: 'POST' }, printerNet.commandMs);
    if (!res.ok) return { ok: false, error: await failText(cfg, res) };
    return { ok: true };
  } catch (err) {
    return commandFailed(err);
  }
}

/** Send one direct control as G-code. Never throws. */
export async function runPrinterControl(cfg: PrinterConfig, control: PrinterControl): Promise<PrinterActionResult> {
  const built = controlGcode(cfg.kind, control);
  if (!built.ok || !built.commands || built.commands.length === 0) {
    return { ok: false, error: built.error ?? 'The printer control is not valid.' };
  }
  try {
    if (cfg.kind === 'octoprint') {
      const res = await send(cfg, '/api/printer/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ commands: built.commands }),
      });
      if (!res.ok) return { ok: false, error: await failText(cfg, res) };
      return { ok: true };
    }
    if (cfg.kind === 'moonraker') {
      if (control.type === 'emergency-stop') {
        // A G-code script waits for Klipper's command lock, so M112 could sit behind a running
        // move. Moonraker's own endpoint tells Klipper to stop without that lock.
        const res = await send(cfg, '/printer/emergency_stop', { method: 'POST' }, printerNet.stopMs);
        if (!res.ok) return { ok: false, error: await failText(cfg, res) };
        return { ok: true };
      }
      const script = built.commands.join('\n');
      const res = await send(cfg, `/printer/gcode/script?script=${encodeURIComponent(script)}`, { method: 'POST' }, printerNet.commandMs);
      if (!res.ok) return { ok: false, error: await failText(cfg, res) };
      return { ok: true };
    }
    return { ok: false, error: 'PrusaLink does not offer direct G-code controls.' };
  } catch (err) {
    return commandFailed(err);
  }
}

/** Send the G-code that clears the bed. Never throws. */
export async function clearPrinterBed(cfg: PrinterConfig): Promise<PrinterActionResult> {
  const problem = cfg.autoClear === 'gcode' ? clearingProblem(cfg) : 'This printer has no bed clearing G-code.';
  if (problem) return { ok: false, error: problem };
  const lines = clearingLines(cfg.clearGcode);
  try {
    if (cfg.kind === 'bambu') return await bambuGcode(cfg, lines);
    const res =
      cfg.kind === 'octoprint'
        ? await send(cfg, '/api/printer/command', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ commands: lines }),
          })
        : await send(
            cfg,
            '/printer/gcode/script',
            { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ script: lines.join('\n') }) },
            CLEAR_TIMEOUT_MS,
          );
    return res.ok ? { ok: true } : { ok: false, error: await failText(cfg, res) };
  } catch (err) {
    return commandFailed(err);
  }
}

/** Live stream address: the saved webcam stream URL, or /webcam/?action=stream on the printer address. */
export function webcamStreamUrlFor(cfg: PrinterConfig): string {
  const root = baseUrl(cfg);
  const raw = String(cfg.webcamStreamUrl ?? '').trim() || '/webcam/?action=stream';
  let url: URL;
  try {
    url = new URL(raw, `${root}/`);
  } catch {
    throw new Error('The live stream address is not valid. Use http://, https:// or a path such as /webcam/?action=stream.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('The live stream address must start with http:// or https://.');
  }
  return url.toString();
}
