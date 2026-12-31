// Phone view: a small web page on the local network with progress, camera, pause and stop.
// It is off until the person turns it on. Every request for data needs the private key from the
// link, and only devices on a local network get an answer. The traffic is plain HTTP.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import type { PhoneInfo, PhoneSync, PrinterAction, PrinterActionResult, PrinterConfig, PrinterWebcamResult } from '../src/shared/api';
import { PHONE_PAGE, PHONE_PAGE_CSP } from './phone-page';
import type { SecretCodec } from './secrets';

export const PHONE_PORT = 8787;
const MAX_WRONG = 10;
const LOCK_MS = 60_000;
const PICTURE_MS = 2_000;

export interface PhoneHost {
  /** File that keeps the switch and the encrypted key. */
  file: string;
  codec: SecretCodec;
  act: (cfg: PrinterConfig, action: PrinterAction) => Promise<PrinterActionResult>;
  camera: (cfg: PrinterConfig) => Promise<PrinterWebcamResult>;
  /** Called after a command, so the window reads the printer again. */
  changed: (printerId: string) => void;
  /** 0 picks a free port. For tests. */
  port?: number;
}

/** True for addresses inside a home or office network, including a private VPN such as Tailscale. */
export function isLocalAddress(raw: string | undefined): boolean {
  const ip = String(raw ?? '')
    .replace(/^::ffff:/i, '')
    .toLowerCase();
  if (ip === '::1') return true;
  if (/^f[cd][0-9a-f]{2}:/.test(ip) || /^fe[89ab][0-9a-f]:/.test(ip)) return true;
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = p;
  return (
    a === 127 ||
    a === 10 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b < 32) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b < 128)
  );
}

/** True for a Tailscale IPv4 address (100.64.0.0 to 100.127.255.255). */
export function isTailscaleAddress(raw: string | undefined): boolean {
  const ip = String(raw ?? '')
    .replace(/^::ffff:/i, '')
    .toLowerCase();
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  return p[0] === 100 && p[1] >= 64 && p[1] < 128;
}

/** True for loopback and Tailscale peers, plus local peers only when the user allowed them. */
export function isAllowedPhonePeer(raw: string | undefined, lanAllowed: boolean): boolean {
  const ip = String(raw ?? '')
    .replace(/^::ffff:/i, '')
    .toLowerCase();
  if (ip === '::1' || ip.startsWith('127.')) return true;
  if (isTailscaleAddress(ip)) return true;
  return lanAllowed && isLocalAddress(ip);
}

/** Addresses of this computer that a phone can reach, home networks first. */
export function ownAddressesFrom(interfaces: ReturnType<typeof os.networkInterfaces>, lanAllowed: boolean): string[] {
  const all = Object.values(interfaces)
    .flatMap((list) => list ?? [])
    .filter((a) => a.family === 'IPv4' && !a.internal && isLocalAddress(a.address) && !a.address.startsWith('169.254.'))
    .map((a) => a.address)
    .filter((ip) => lanAllowed || isTailscaleAddress(ip));
  const rank = (ip: string) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : 2);
  return [...new Set(all)].sort((a, b) => rank(a) - rank(b));
}

const newKey = () => crypto.randomBytes(18).toString('base64url');

export class PhoneServer {
  private server: http.Server | null = null;
  private port = 0;
  private key = '';
  private error = '';
  private lanAllowed = false;
  private state: PhoneSync = { printers: [], statuses: {}, alerts: {}, queued: 0 };
  private stateAt = 0;
  private wrong = new Map<string, { count: number; until: number }>();
  private pictures = new Map<string, { at: number; result: Promise<PrinterWebcamResult> }>();

  constructor(private host: PhoneHost) {}

  /** Start again when it was on before. */
  async restore(): Promise<void> {
    try {
      const saved = JSON.parse(await fs.readFile(this.host.file, 'utf8')) as { on?: boolean; key?: string; lanAllowed?: boolean };
      this.lanAllowed = saved.lanAllowed === true;
      if (typeof saved.key === 'string' && (await this.host.codec.available())) this.key = (await this.host.codec.decrypt(saved.key)) ?? '';
      if (saved.on === true) await this.listen();
    } catch {
      // Never turned on.
    }
  }

  info(): PhoneInfo {
    const on = !!this.server;
    const addresses = on ? ownAddressesFrom(os.networkInterfaces(), this.lanAllowed) : [];
    const noTailscale =
      'Phone view uses Tailscale only. Install Tailscale on this computer and your phone, or allow an unencrypted link on this network.';
    const error =
      this.error || (on && addresses.length === 0 ? (this.lanAllowed ? 'This computer is not on a local network.' : noTailscale) : '');
    return {
      on,
      links: addresses.map((ip) => `http://${ip}:${this.port}/#${this.key}`),
      lanAllowed: this.lanAllowed,
      ...(error ? { error } : {}),
    };
  }

  async set(on: boolean): Promise<PhoneInfo> {
    if (on) await this.listen();
    else {
      this.stop();
      this.error = '';
    }
    await this.save();
    return this.info();
  }

  async newLink(): Promise<PhoneInfo> {
    // Each request checks the key, so the old link stops at once.
    this.key = newKey();
    await this.save();
    return this.info();
  }

  async setLan(allow: boolean): Promise<PhoneInfo> {
    this.lanAllowed = allow === true;
    await this.save();
    return this.info();
  }

  sync(raw: PhoneSync): void {
    if (!raw || !Array.isArray(raw.printers)) return;
    this.state = { printers: raw.printers, statuses: raw.statuses ?? {}, alerts: raw.alerts ?? {}, queued: Number(raw.queued) || 0 };
    this.stateAt = Date.now();
  }

  stop(): void {
    const s = this.server;
    this.server = null;
    s?.close();
    s?.closeAllConnections();
  }

  private async save(): Promise<void> {
    // Without a keychain the key is not written, and the next start makes a new link.
    const key = this.key && (await this.host.codec.available()) ? await this.host.codec.encrypt(this.key) : '';
    await fs
      .writeFile(this.host.file, JSON.stringify({ on: !!this.server, key, lanAllowed: this.lanAllowed }), { mode: 0o600 })
      .catch(() => undefined);
  }

  private async listen(): Promise<void> {
    if (this.server) return;
    this.key ||= newKey();
    this.error = '';
    const server = http.createServer((req, res) => {
      void this.handle(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    });
    server.requestTimeout = 15_000;
    server.maxConnections = 50;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(this.host.port ?? PHONE_PORT, '0.0.0.0', resolve);
      });
      server.on('error', () => undefined);
      this.port = (server.address() as { port: number }).port;
      this.server = server;
    } catch (e) {
      const used = (e as NodeJS.ErrnoException).code === 'EADDRINUSE';
      this.error = used
        ? `Another program uses port ${this.host.port ?? PHONE_PORT}. Close it, then turn the phone view on again.`
        : 'The phone view could not start.';
    }
  }

  /** '' when the request may go on, or the status code that refuses it. */
  private refuse(req: http.IncomingMessage): number {
    const from = req.socket.remoteAddress ?? '';
    const now = Date.now();
    const seen = this.wrong.get(from);
    if (seen && seen.until > now) return 429;
    const hash = (s: string) => crypto.createHash('sha256').update(s).digest();
    const given = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1] ?? '';
    if (this.key && crypto.timingSafeEqual(hash(given), hash(this.key))) {
      this.wrong.delete(from);
      return 0;
    }
    const count = (seen?.count ?? 0) + 1;
    if (this.wrong.size > 1000) this.wrong.clear();
    this.wrong.set(from, count >= MAX_WRONG ? { count: 0, until: now + LOCK_MS } : { count, until: 0 });
    return 401;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(JSON.stringify(body));
    };
    if (!isAllowedPhonePeer(req.socket.remoteAddress, this.lanAllowed))
      return json(403, {
        error:
          'Only devices on Tailscale can use this page. To use a phone on the same network, click Allow unencrypted link on this network in MeshSlice Studio.',
      });
    const url = new URL(req.url ?? '/', 'http://phone');
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': PHONE_PAGE_CSP,
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(PHONE_PAGE);
      return;
    }
    if (!url.pathname.startsWith('/api/')) return json(404, { error: 'Not found.' });
    const refused = this.refuse(req);
    if (refused) {
      return json(refused, {
        error:
          refused === 429
            ? 'Too many wrong tries. Wait a minute.'
            : 'This link is no longer valid. Scan the code in MeshSlice Studio again.',
      });
    }
    if (req.method === 'GET' && url.pathname === '/api/state') return json(200, this.view());
    const printer = this.state.printers.find((p) => p.id === url.searchParams.get('printer'));
    if (!printer) return json(404, { error: 'This printer was removed.' });
    if (req.method === 'GET' && url.pathname === '/api/camera') {
      const shot = await this.picture(printer);
      const m = /^data:(image\/[\w.+-]+);base64,(.*)$/s.exec(shot.dataUrl ?? '');
      if (!shot.ok || !m) return json(502, { error: 'No camera picture.' });
      res.writeHead(200, { 'Content-Type': m[1], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(Buffer.from(m[2], 'base64'));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/action') {
      const action = url.searchParams.get('do');
      if (action !== 'pause' && action !== 'resume' && action !== 'cancel') return json(400, { error: 'Unknown command.' });
      const result = await this.host.act(printer, action);
      this.host.changed(printer.id);
      return json(result.ok ? 200 : 502, result.ok ? { ok: true } : { error: result.error ?? 'The printer refused the command.' });
    }
    return json(404, { error: 'Not found.' });
  }

  /** One camera read serves every phone for a moment. */
  private picture(printer: PrinterConfig): Promise<PrinterWebcamResult> {
    const old = this.pictures.get(printer.id);
    if (old && Date.now() - old.at < PICTURE_MS) return old.result;
    const result = this.host.camera(printer);
    this.pictures.set(printer.id, { at: Date.now(), result });
    return result;
  }

  /** Only what the page shows. Addresses, keys and serial numbers never leave this computer. */
  private view(): unknown {
    return {
      ageSec: this.stateAt ? Math.round((Date.now() - this.stateAt) / 1000) : null,
      queued: this.state.queued,
      printers: this.state.printers.map((p) => {
        const s = this.state.statuses[p.id];
        return {
          id: p.id,
          name: p.name,
          alert: this.state.alerts[p.id] ?? '',
          ...(s
            ? {
                state: s.busy ? 'busy' : s.state,
                file: s.fileName,
                progress: s.progress,
                layer: s.layer,
                layers: s.layers,
                nozzle: s.nozzleTemp,
                bed: s.bedTemp,
                left: s.timeRemaining,
              }
            : { state: 'unknown' }),
        };
      }),
    };
  }
}
