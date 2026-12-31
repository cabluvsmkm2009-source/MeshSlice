// Talk to Bambu Lab printers on the local network: status and commands over MQTT, files over FTPS,
// pictures from the A1 and P1 camera port. No Electron import, so it runs against a simulated printer.
//
// Bambu Lab lets other apps start prints in two ways. Bambu Connect takes the file and a person
// starts it there. Developer Mode, a switch on the printer, lets this app start it directly.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import tls from 'node:tls';
import type {
  BambuSlot,
  PrinterAction,
  PrinterActionResult,
  PrinterConfig,
  PrinterStatus,
  PrinterTestResult,
  PrinterWebcamResult,
} from '../src/shared/api';
import { bambuJobName, gcodeFilaments, gcodeMachine, machineProblem } from '../src/core/machineMatch';
import { buildGcode3mf } from './bambu-3mf';
import { CERT_CHANGED, type CertPins } from './cert-pin';
import { ftpsUpload } from './ftps';
import { MqttClient } from './mqtt';

const USER = 'bblp';
const FIRST_REPORT_MS = 8_000;
const RETRY_MS = 5_000;
/** A P1 or A1 sends only changes and asks for a pause between full reports. */
const FULL_REPORT_GAP_MS = 5 * 60_000;

/** Ports and waiting times. The tests point them at a simulated printer. */
export const bambuNet = { mqtt: 8883, ftps: 990, camera: 6000, startMs: 120_000, replyMs: 10_000 };

/** What the main process offers: a folder for files and a way to open Bambu Connect. */
let host: { folder: string; openExternal: (url: string) => Promise<void>; pins?: CertPins } | null = null;
export function setBambuHost(h: typeof host): void {
  host = h;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/** Lay a partial report over the last full one. Lists are replaced as a whole. */
export function mergeReport(base: Json, patch: Json): Json {
  const out: Json = { ...base };
  for (const [k, v] of Object.entries(patch)) out[k] = isObj(v) && isObj(out[k]) ? mergeReport(out[k] as Json, v) : v;
  return out;
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

/** Error number as Bambu Lab prints it, for example 0300-400C. */
export function bambuErrorCode(value: unknown): string {
  const n = num(value);
  if (!n) return '';
  const hex = (n >>> 0).toString(16).toUpperCase().padStart(8, '0');
  return `${hex.slice(0, 4)}-${hex.slice(4)}`;
}

/** Loaded AMS slots of a report. */
export function bambuSlots(r: Json): BambuSlot[] {
  const units = isObj(r.ams) && Array.isArray(r.ams.ams) ? r.ams.ams.filter(isObj) : [];
  return units.flatMap((unit) =>
    (Array.isArray(unit.tray) ? unit.tray.filter(isObj) : []).flatMap((t) => {
      const material = String(t.tray_type ?? '')
        .trim()
        .slice(0, 30);
      const slot = (num(unit.id) ?? 0) * 4 + (num(t.id) ?? 0);
      if (!material || slot < 0 || slot > 15) return [];
      const color = String(t.tray_color ?? '').slice(0, 6);
      const left = num(t.remain);
      return [
        {
          slot,
          material,
          colorHex: /^[0-9a-f]{6}$/i.test(color) ? color.toUpperCase() : '',
          leftPercent: left !== null && left >= 0 && left <= 100 ? left : null,
        },
      ];
    }),
  );
}

/** Map a merged printer report to PrinterStatus. Pure. */
export function mapBambuStatus(r: Json): PrinterStatus {
  const raw = String(r.gcode_state ?? '').toUpperCase();
  const percent = Math.max(0, Math.min(100, num(r.mc_percent) ?? 0));
  const code = bambuErrorCode(r.print_error);
  let state: PrinterStatus['state'] = 'idle';
  let progress = 0;
  let text = raw;
  let error: string | undefined;
  let busy = false;
  if (raw === 'RUNNING') {
    state = 'printing';
    progress = percent;
  } else if (raw === 'PREPARE' || raw === 'SLICING' || raw === 'INIT') {
    // The percentage can still be the one of the print before.
    state = 'printing';
  } else if (raw === 'PAUSE') {
    state = 'paused';
    progress = percent;
    if (code) error = `The printer paused with error ${code}. Its screen says what to do.`;
  } else if (raw === 'FINISH') {
    progress = 100;
  } else if (raw === 'FAILED') {
    // The printer keeps this state until the next print, so it is not an error that lasts.
    progress = Math.min(98, percent);
    text = `Last print stopped${code ? ` (${code})` : ''}`;
  } else if (raw !== 'IDLE') {
    busy = true;
  }
  const active = state !== 'idle';
  const minutes = num(r.mc_remaining_time);
  const layers = num(r.total_layer_num);
  const slots = bambuSlots(r);
  return {
    state,
    stateText: text,
    fileName: String(r.subtask_name || r.gcode_file || '').replace(/^.*\//, ''),
    progress,
    layer: active ? num(r.layer_num) : null,
    layers: active && layers ? layers : null,
    nozzleTemp: num(r.nozzle_temper),
    nozzleTarget: num(r.nozzle_target_temper),
    bedTemp: num(r.bed_temper),
    bedTarget: num(r.bed_target_temper),
    timeElapsed: null,
    timeRemaining: active && minutes !== null ? minutes * 60 : null,
    ...(error ? { error } : {}),
    ...(busy ? { busy: true } : {}),
    ...(slots.length > 0 ? { slots } : {}),
  };
}

function hostOf(cfg: PrinterConfig): string {
  const raw = String(cfg.url ?? '').trim();
  if (!raw) throw new Error('The printer address is empty.');
  try {
    return new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`).hostname.replace(/^\[|\]$/g, '');
  } catch {
    throw new Error('The printer address is not valid. Use the IP address from the network page on the printer screen.');
  }
}

function connectError(cfg: PrinterConfig, reason: string): string {
  if (reason === CERT_CHANGED) return CERT_CHANGED;
  if (reason === 'refused') return 'The printer refused the access code. Copy it again from the network page on the printer screen.';
  return `Could not reach the Bambu Lab printer at ${cfg.url}. Check the address and that the printer is on and on the same network.`;
}

const DEV_MODE = 'The printer refused the command. Turn on LAN Only Mode and Developer Mode on the printer, or use its screen.';

class BambuLink {
  report: Json = {};
  hasReport = false;
  connected = false;
  error = '';
  private client: MqttClient | null = null;
  private listeners = new Set<(msg: Json) => void>();
  private retryAt = 0;
  private lastFull = 0;
  private seq = 1;
  private opening: Promise<void> | null = null;
  private stopped = false;

  constructor(
    private cfg: PrinterConfig,
    readonly key: string,
  ) {}

  /** Connect when needed, and wait for the first report. Sets error instead of throwing. */
  async ready(): Promise<boolean> {
    if (this.connected && this.hasReport) return true;
    if (!this.opening) {
      if (Date.now() < this.retryAt) return false;
      this.opening = this.open().finally(() => (this.opening = null));
    }
    await this.opening;
    return this.connected && this.hasReport;
  }

  private async open(): Promise<void> {
    if (!this.connected) {
      this.report = {};
      this.hasReport = false;
      const client = new MqttClient({
        host: hostOf(this.cfg),
        port: bambuNet.mqtt,
        username: USER,
        password: this.cfg.apiKey.trim(),
        clientId: `meshslice-${crypto.randomBytes(5).toString('hex')}`,
        pins: host?.pins,
        pinScope: `bambu:${this.cfg.id}:mqtt`,
      });
      this.client = client;
      client.onClose = () => {
        if (this.client !== client) return;
        this.connected = false;
        this.client = null;
        this.error ||= connectError(this.cfg, '');
        this.retryAt = Date.now() + RETRY_MS;
      };
      client.onMessage = (_topic, payload) => this.onMessage(payload);
      this.error = '';
      try {
        await client.connect();
        await client.subscribe(`device/${this.serial}/report`);
        if (this.stopped) return client.close();
        this.connected = true;
        this.lastFull = Date.now();
        await this.send({ pushing: { command: 'pushall', version: 1, push_target: 1 } });
      } catch (e) {
        this.error = connectError(this.cfg, e instanceof Error ? e.message : '');
        client.close();
        return;
      }
    } else if (Date.now() - this.lastFull > FULL_REPORT_GAP_MS) {
      this.lastFull = Date.now();
      await this.send({ pushing: { command: 'pushall', version: 1, push_target: 1 } }).catch(() => undefined);
    }
    await this.waitFor(() => this.hasReport, FIRST_REPORT_MS);
    if (!this.hasReport && this.connected) this.error = 'The printer answered but sent no status. Check the serial number.';
  }

  private get serial(): string {
    return String(this.cfg.serial ?? '').trim();
  }

  private onMessage(payload: Buffer): void {
    let msg: unknown;
    try {
      msg = JSON.parse(payload.toString('utf8'));
    } catch {
      return;
    }
    if (!isObj(msg)) return;
    const p = msg.print;
    if (isObj(p) && (p.command === 'push_status' || p.gcode_state !== undefined)) {
      this.report = mergeReport(this.report, p);
      // A P1 can send a small change before the full report.
      if (this.report.gcode_state !== undefined) this.hasReport = true;
    }
    for (const l of [...this.listeners]) l(msg);
  }

  /** Wait until a check passes. The check runs on every message. */
  waitFor(check: (msg: Json | null) => boolean, timeoutMs: number): Promise<boolean> {
    if (check(null)) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (ok: boolean) => {
        clearTimeout(timer);
        clearInterval(alive);
        this.listeners.delete(onMsg);
        resolve(ok);
      };
      const onMsg = (m: Json) => {
        if (check(m)) done(true);
      };
      const timer = setTimeout(() => done(false), timeoutMs);
      const alive = setInterval(() => {
        if (!this.client) done(false);
      }, 250);
      this.listeners.add(onMsg);
    });
  }

  async send(body: Record<string, Json>): Promise<string> {
    if (!this.client) throw new Error('closed');
    const id = String(this.seq++);
    const [group] = Object.keys(body);
    await this.client.publish(`device/${this.serial}/request`, JSON.stringify({ [group]: { sequence_id: id, ...body[group] } }));
    return id;
  }

  /** Send a print command. Done when the printer confirms it or shows the expected state. */
  async command(print: Json, reached: () => boolean = () => false): Promise<PrinterActionResult> {
    if (!(await this.ready())) return { ok: false, error: this.error || connectError(this.cfg, '') };
    let refused = '';
    const id = String(this.seq);
    const wait = this.waitFor((m) => {
      if (reached()) return true;
      const p = m?.print;
      if (!isObj(p) || p.command !== print.command || String(p.sequence_id) !== id || p.result === undefined) return false;
      if (String(p.result).toLowerCase() !== 'success') refused = String(p.reason || p.result);
      return true;
    }, bambuNet.replyMs);
    try {
      await this.send({ print });
    } catch {
      return { ok: false, error: connectError(this.cfg, '') };
    }
    const answered = await wait;
    if (refused)
      return { ok: false, error: /verif|auth/i.test(refused) ? DEV_MODE : `The printer refused the command: ${refused.slice(0, 160)}` };
    if (!answered) return { ok: false, error: 'The printer did not confirm the command. Check it on the printer.' };
    return { ok: true };
  }

  stop(): void {
    this.stopped = true;
    const c = this.client;
    this.client = null;
    this.connected = false;
    c?.close();
  }
}

const links = new Map<string, BambuLink>();
const linkKey = (cfg: PrinterConfig) => [cfg.url, cfg.serial, cfg.apiKey].join('|');

function link(cfg: PrinterConfig): BambuLink {
  const key = linkKey(cfg);
  const old = links.get(cfg.id);
  if (old?.key === key) return old;
  old?.stop();
  const made = new BambuLink(cfg, key);
  links.set(cfg.id, made);
  return made;
}

/** Close connections of printers that were removed or changed. */
export function syncBambuPrinters(printers: PrinterConfig[]): void {
  const keep = new Map(printers.filter((p) => p?.kind === 'bambu').map((p) => [p.id, linkKey(p)]));
  for (const [id, l] of [...links]) {
    if (keep.get(id) === l.key) continue;
    l.stop();
    links.delete(id);
    if (!keep.has(id)) host?.pins?.forgetPrefix(`bambu:${id}:`);
  }
}

function setupProblem(cfg: PrinterConfig): string {
  if (!cfg.serial?.trim()) return 'Add the serial number of the printer. It is on the device page of the printer screen.';
  if (/[#+/\s]/.test(cfg.serial.trim())) return 'The serial number is not valid.';
  if (!cfg.apiKey?.trim()) return 'Add the LAN access code. It is on the network page of the printer screen.';
  return '';
}

export async function bambuStatus(cfg: PrinterConfig): Promise<PrinterStatus> {
  let error = setupProblem(cfg);
  if (!error) {
    const l = link(cfg);
    try {
      if (await l.ready()) return mapBambuStatus(l.report);
      error = l.error || connectError(cfg, '');
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  return { ...mapBambuStatus({ gcode_state: 'IDLE' }), state: 'offline', stateText: '', error };
}

export async function testBambu(cfg: PrinterConfig): Promise<PrinterTestResult> {
  // Its own connection, so a form that is not saved yet does not touch the running one.
  const problem = setupProblem(cfg);
  if (problem) return { ok: false, error: problem };
  const l = new BambuLink(cfg, '');
  try {
    if (!(await l.ready())) return { ok: false, error: l.error };
    return { ok: true, version: 'Bambu Lab printer' };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  } finally {
    l.stop();
  }
}

/** Address that opens a file in Bambu Connect. */
export function bambuConnectUrl(file: string, name: string): string {
  return `bambu-connect://import-file?path=${encodeURIComponent(file)}&name=${encodeURIComponent(name)}&version=1.0.0`;
}

async function handOff(name: string, data: Buffer): Promise<PrinterActionResult> {
  if (!host) return { ok: false, error: 'Bambu Connect cannot be opened from here.' };
  await fs.mkdir(host.folder, { recursive: true });
  // Keep the newest files only: Bambu Connect reads the file after this call.
  const old = (await fs.readdir(host.folder)).filter((f) => f.endsWith('.gcode.3mf'));
  const dated = await Promise.all(old.map(async (f) => ({ f, t: (await fs.stat(path.join(host!.folder, f))).mtimeMs })));
  for (const { f } of dated.sort((a, b) => b.t - a.t).slice(9)) await fs.rm(path.join(host.folder, f), { force: true });
  const file = path.join(host.folder, `${name}.gcode.3mf`);
  await fs.writeFile(file, data);
  try {
    await host.openExternal(bambuConnectUrl(file, name));
  } catch {
    return { ok: false, error: 'Bambu Connect did not open. Install it from Bambu Lab, then try again.' };
  }
  return { ok: true, handedOff: true };
}

export async function bambuPrint(cfg: PrinterConfig, fileName: string, gcode: string): Promise<PrinterActionResult> {
  const wrong = machineProblem(gcodeMachine(gcode), cfg);
  if (wrong) return { ok: false, error: wrong };
  const name = bambuJobName(fileName);
  const data = buildGcode3mf(name, gcode);
  if (cfg.bambuMode !== 'developer') return handOff(name, data);

  if (gcodeFilaments(gcode).length > 1) {
    return {
      ok: false,
      error:
        'This print uses more than one filament. Set the printer to start prints with Bambu Connect, where you can match them to the AMS slots.',
    };
  }
  const l = link(cfg);
  if (!(await l.ready())) return { ok: false, error: l.error || connectError(cfg, '') };
  const before = mapBambuStatus(l.report);
  if (before.state !== 'idle' || before.busy) return { ok: false, error: 'The printer is busy with another print.' };
  try {
    await ftpsUpload(
      {
        host: hostOf(cfg),
        port: bambuNet.ftps,
        username: USER,
        password: cfg.apiKey.trim(),
        pins: host?.pins,
        pinScope: `bambu:${cfg.id}:ftps`,
      },
      `/${name}.gcode.3mf`,
      data,
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: msg === CERT_CHANGED ? CERT_CHANGED : `The file was not uploaded. ${msg}` };
  }
  const running = () => mapBambuStatus(l.report).state !== 'idle';
  // Someone can start another print during the upload.
  if (running()) return { ok: false, error: 'The printer started another print during the upload.' };
  const tray = cfg.bambuTray && cfg.bambuTray !== 'external' ? Number(cfg.bambuTray) : -1;
  // The list has one entry per filament of the file, and this file uses exactly one of them.
  const filament = gcodeFilaments(gcode)[0] - 1;
  const mapping = Array.from({ length: filament + 1 }, (_, i) => (i === filament ? tray : -1));
  const oldError = l.report.print_error;
  const res = await l.command(
    {
      command: 'project_file',
      param: 'Metadata/plate_1.gcode',
      project_id: '0',
      profile_id: '0',
      task_id: '0',
      subtask_id: '0',
      subtask_name: name,
      file: '',
      url: `ftp:///${name}.gcode.3mf`,
      md5: '',
      timelapse: false,
      bed_type: 'auto',
      bed_levelling: true,
      flow_cali: false,
      vibration_cali: true,
      layer_inspect: false,
      use_ams: tray >= 0,
      ams_mapping: mapping,
    },
    running,
  );
  if (!res.ok) return res;
  // The printer still shows the last print for a while. Report a start only when it really starts.
  const started = await l.waitFor(() => running() || (!!num(l.report.print_error) && l.report.print_error !== oldError), bambuNet.startMs);
  if (running()) return { ok: true };
  const code = bambuErrorCode(l.report.print_error);
  return {
    ok: false,
    error:
      started && code
        ? `The file was uploaded, but the printer did not start it (error ${code}).`
        : 'The file was uploaded, but the printer did not report a start. Look at the printer before you send it again.',
  };
}

export async function bambuAction(cfg: PrinterConfig, action: PrinterAction): Promise<PrinterActionResult> {
  const problem = setupProblem(cfg);
  if (problem) return { ok: false, error: problem };
  const l = link(cfg);
  const state = () => mapBambuStatus(l.report).state;
  if (!(await l.ready())) return { ok: false, error: l.error || connectError(cfg, '') };
  if (state() === 'idle') return { ok: false, error: 'The printer has no active print.' };
  const reached = { pause: () => state() !== 'printing', resume: () => state() !== 'paused', cancel: () => state() === 'idle' }[action];
  if (reached()) return { ok: true };
  return l.command({ command: action === 'cancel' ? 'stop' : action, param: '' }, reached);
}

/** Send plain G-code lines, for bed clearing. Needs Developer Mode. */
export async function bambuGcode(cfg: PrinterConfig, lines: string[]): Promise<PrinterActionResult> {
  const l = link(cfg);
  if (!(await l.ready())) return { ok: false, error: l.error || connectError(cfg, '') };
  if (mapBambuStatus(l.report).state !== 'idle') return { ok: false, error: 'The printer is busy with a print.' };
  return l.command({ command: 'gcode_line', param: `${lines.join('\n')}\n` });
}

/** Sign-in packet of the A1 and P1 camera. */
export function cameraAuthPacket(code: string): Buffer {
  const b = Buffer.alloc(80);
  b.writeUInt32LE(0x40, 0);
  b.writeUInt32LE(0x3000, 4);
  b.write(USER, 16, 32, 'ascii');
  b.write(code, 48, 32, 'ascii');
  return b;
}

const MAX_FRAME = 5 * 1024 * 1024;

/** One picture from the camera port of an A1 or P1. */
export function bambuSnapshot(cfg: PrinterConfig): Promise<PrinterWebcamResult> {
  if (!/\b(a1|p1p|p1s)\b/i.test(cfg.model ?? '')) {
    return Promise.resolve({
      ok: false,
      error: cfg.model
        ? 'MeshSlice Studio can read the built-in camera of the A1 and P1 series only. For this printer, add the Webcam URL of another camera.'
        : 'Set the printer model to use the built-in camera, or add a Webcam URL.',
    });
  }
  return new Promise((resolve) => {
    let buf = Buffer.alloc(0);
    let socket: tls.TLSSocket | null = null;
    const done = (r: PrinterWebcamResult) => {
      clearTimeout(timer);
      socket?.destroy();
      resolve(r);
    };
    const none = { ok: false, error: 'The printer camera did not send a picture. Check the access code and that LAN Mode Liveview is on.' };
    const timer = setTimeout(() => done(none), bambuNet.replyMs);
    try {
      socket = tls.connect({ host: hostOf(cfg), port: bambuNet.camera, rejectUnauthorized: false });
    } catch (e) {
      return done({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    socket.on('secureConnect', () => {
      if (host?.pins) {
        const pin = host.pins.check(`bambu:${cfg.id}:camera`, socket!.getPeerCertificate());
        if (pin === 'changed' || pin === 'missing') return done({ ok: false, error: CERT_CHANGED });
      }
      socket!.write(cameraAuthPacket(cfg.apiKey.trim()));
    });
    socket.on('error', () => done(none));
    socket.on('close', () => done(none));
    socket.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length < 16) return;
      const size = buf.readUInt32LE(0);
      if (size < 4 || size > MAX_FRAME) return done(none);
      if (buf.length < 16 + size) return;
      const jpg = buf.subarray(16, 16 + size);
      const whole = jpg[0] === 0xff && jpg[1] === 0xd8 && jpg[size - 2] === 0xff && jpg[size - 1] === 0xd9;
      done(whole ? { ok: true, dataUrl: `data:image/jpeg;base64,${jpg.toString('base64')}` } : none);
    });
  });
}
