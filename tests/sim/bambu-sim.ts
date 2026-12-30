// Simulated Bambu Lab printer: MQTT over TLS, FTPS and the A1 camera port on free local ports.
// It follows the community descriptions of the protocol. It is not a real printer.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { readPackets } from '../../electron/mqtt';
import type { SimMachine } from './machine';

let pair: { key: string; cert: string } | null = null;
/** Self-signed certificate made for this run, so no key is stored in the project. */
export function testCertificate(): { key: string; cert: string } {
  if (pair) return pair;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meshslice-cert-'));
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  const args = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=sim', '-keyout', key, '-out', cert];
  const r = spawnSync('openssl', args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`openssl is needed for this test: ${r.stderr}`);
  pair = { key: fs.readFileSync(key, 'utf8'), cert: fs.readFileSync(cert, 'utf8') };
  fs.rmSync(dir, { recursive: true, force: true });
  return pair;
}

type Json = Record<string, any>;

function frame(type: number, body: Buffer): Buffer {
  const head = [type];
  let n = body.length;
  do {
    const b = n % 128;
    n = Math.floor(n / 128);
    head.push(n > 0 ? b | 0x80 : b);
  } while (n > 0);
  return Buffer.concat([Buffer.from(head), body]);
}
const text = (s: string) => {
  const b = Buffer.from(s);
  return Buffer.concat([Buffer.from([b.length >> 8, b.length & 255]), b]);
};

export interface BambuSimOptions {
  serial?: string;
  code?: string;
  /** Without Developer Mode the printer takes status requests only. */
  developer?: boolean;
  /** Bytes the printer drops from every upload. */
  cutUpload?: number;
  /** Error code instead of a start. */
  startError?: number;
}

export class BambuSim {
  readonly serial: string;
  readonly code: string;
  files = new Map<string, Buffer>();
  commands: Json[] = [];
  pushalls = 0;
  jpeg: Buffer = Buffer.from([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
  ports = { mqtt: 0, ftps: 0, camera: 0 };
  printError = 0;
  extra: Json = {};
  private servers: net.Server[] = [];
  private clients = new Set<tls.TLSSocket>();
  private sockets = new Set<net.Socket>();

  constructor(
    readonly machine: SimMachine,
    readonly opts: BambuSimOptions = {},
  ) {
    this.serial = opts.serial ?? '01S00TEST0000001';
    this.code = opts.code ?? 'test-code';
    machine.changed = () => this.report(this.part());
  }

  async start(): Promise<this> {
    const cert = testCertificate();
    const listen = async (on: (s: tls.TLSSocket) => void) => {
      const server = tls.createServer(cert, (s) => {
        this.sockets.add(s);
        s.on('error', () => undefined);
        s.on('close', () => this.sockets.delete(s));
        on(s);
      });
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      this.servers.push(server);
      return (server.address() as net.AddressInfo).port;
    };
    this.ports = {
      mqtt: await listen((s) => this.mqtt(s)),
      ftps: await listen((s) => this.ftp(s)),
      camera: await listen((s) => this.camera(s)),
    };
    return this;
  }

  stop(): void {
    for (const s of this.sockets) s.destroy();
    for (const s of this.servers) s.close();
  }

  /** Drop every connection, as a Wi-Fi loss does. */
  drop(): void {
    for (const s of this.sockets) s.destroy();
  }

  private part(): Json {
    const m = this.machine;
    const state = { idle: 'IDLE', printing: 'RUNNING', paused: 'PAUSE', finished: 'FINISH', stopped: 'FAILED' }[m.state];
    return {
      gcode_state: state,
      mc_percent: Math.floor(m.progress),
      mc_remaining_time: 42,
      layer_num: Math.floor(m.progress / 10),
      total_layer_num: 10,
      subtask_name: m.file.replace(/\.gcode(\.3mf)?$/, ''),
      bed_temper: m.bed,
      print_error: this.printError,
    };
  }

  private report(print: Json): void {
    const topic = `device/${this.serial}/report`;
    const body = Buffer.concat([text(topic), Buffer.from(JSON.stringify({ print: { command: 'push_status', ...print } }))]);
    for (const c of this.clients) c.write(frame(0x30, body));
  }

  private mqtt(s: tls.TLSSocket): void {
    let buf: Buffer = Buffer.alloc(0);
    s.on('close', () => this.clients.delete(s));
    s.on('data', (d: Buffer) => {
      const r = readPackets(Buffer.concat([buf, d]));
      buf = Buffer.from(r.rest);
      for (const { type, body } of r.packets) {
        const kind = type >> 4;
        if (kind === 1) {
          const fields: string[] = [];
          for (let at = 10; at < body.length; ) {
            const n = body.readUInt16BE(at);
            fields.push(body.subarray(at + 2, at + 2 + n).toString());
            at += 2 + n;
          }
          const ok = fields[1] === 'bblp' && fields[2] === this.code;
          s.write(frame(0x20, Buffer.from([0, ok ? 0 : 5])));
          if (!ok) s.end();
        } else if (kind === 8) {
          const n = body.readUInt16BE(2);
          if (body.subarray(4, 4 + n).toString() === `device/${this.serial}/report`) this.clients.add(s);
          s.write(frame(0x90, Buffer.concat([body.subarray(0, 2), Buffer.from([0])])));
        } else if (kind === 12) s.write(frame(0xd0, Buffer.alloc(0)));
        else if (kind === 3) {
          const n = body.readUInt16BE(0);
          const topic = body.subarray(2, 2 + n).toString();
          const id = body.subarray(2 + n, 4 + n);
          s.write(frame(0x40, Buffer.from(id)));
          if (topic === `device/${this.serial}/request`) this.request(JSON.parse(body.subarray(4 + n).toString()));
        }
      }
    });
  }

  private request(msg: Json): void {
    if (msg.pushing?.command === 'pushall') {
      this.pushalls++;
      // A P1 can send a change before the full report.
      this.report({ wifi_signal: '-40dBm' });
      this.report({ nozzle_temper: 210, nozzle_target_temper: 210, bed_target_temper: 0, ...this.part(), ...this.extra });
      return;
    }
    const p = msg.print as Json | undefined;
    if (!p) return;
    this.commands.push(p);
    const answer = (result: string, reason = '') => this.report({ ...{ command: p.command, sequence_id: p.sequence_id, result, reason } });
    if (this.opts.developer === false) {
      answer('failed', 'mqtt message verify failed');
      return;
    }
    const m = this.machine;
    if (p.command === 'project_file') {
      const file = this.files.get(String(p.url).replace('ftp://', ''));
      answer('success');
      if (!file || this.opts.startError) {
        this.printError = this.opts.startError ?? 0x05008051;
        this.report({ print_error: this.printError });
        return;
      }
      this.printError = 0;
      setTimeout(() => m.start(`${p.subtask_name}.gcode`, gcodeOf(file)), 20);
    } else if (p.command === 'pause') {
      answer('success');
      m.pause();
    } else if (p.command === 'resume') {
      answer('success');
      m.resume();
    } else if (p.command === 'stop') {
      answer('success');
      m.stop();
    } else if (p.command === 'gcode_line') {
      m.gcodeLines(String(p.param).trim().split('\n'));
      answer('success');
    }
  }

  private ftp(s: tls.TLSSocket): void {
    let signedIn = false;
    let data: net.Server | null = null;
    let store: ((name: string) => void) | null = null;
    const say = (line: string) => s.write(`${line}\r\n`);
    say('220 ready');
    let buf = '';
    s.on('close', () => data?.close());
    s.on('data', (d: Buffer) => {
      buf += d.toString();
      for (let i = buf.indexOf('\r\n'); i >= 0; i = buf.indexOf('\r\n')) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const [cmd, ...rest] = line.split(' ');
        const arg = rest.join(' ');
        if (cmd === 'USER') say('331 password');
        else if (cmd === 'PASS') {
          signedIn = arg === this.code;
          say(signedIn ? '230-welcome\r\n230 signed in' : '530 wrong');
        } else if (!signedIn) say('530 sign in');
        else if (cmd === 'PASV') {
          const server = net.createServer((raw) => {
            raw.on('error', () => undefined);
            const start = (name: string) => {
              const enc = new tls.TLSSocket(raw, { isServer: true, ...testCertificate() });
              const parts: Buffer[] = [];
              enc.on('error', () => undefined);
              enc.on('data', (x: Buffer) => parts.push(x));
              enc.on('end', () => {
                const all = Buffer.concat(parts);
                this.files.set(name, all.subarray(0, all.length - (this.opts.cutUpload ?? 0)));
                say('226 stored');
              });
            };
            if (waiting) start(waiting);
            else store = start;
          });
          let waiting = '';
          data = server;
          store = (name) => (waiting = name);
          server.listen(0, '127.0.0.1', () => {
            const port = (server.address() as net.AddressInfo).port;
            // A wrong address on purpose: the app must use the address it knows.
            say(`227 Entering Passive Mode (10,9,8,7,${port >> 8},${port & 255})`);
          });
        } else if (cmd === 'STOR') {
          say('150 go');
          store?.(arg);
        } else if (cmd === 'SIZE') say(this.files.has(arg) ? `213 ${this.files.get(arg)!.length}` : '550 none');
        else if (cmd === 'QUIT') say('221 bye');
        else say('200 ok');
      }
    });
  }

  private camera(s: tls.TLSSocket): void {
    s.on('data', (d: Buffer) => {
      const user = d.subarray(16, 48).toString().replace(/\0+$/, '');
      const code = d.subarray(48, 80).toString().replace(/\0+$/, '');
      if (d.length !== 80 || user !== 'bblp' || code !== this.code) return void s.destroy();
      const head = Buffer.alloc(16);
      head.writeUInt32LE(this.jpeg.length, 0);
      s.write(head);
      // Two parts, as large pictures arrive.
      s.write(this.jpeg.subarray(0, 3));
      setTimeout(() => s.write(this.jpeg.subarray(3)), 10);
    });
  }
}

/** Files of a stored or deflated zip. */
export function unzip(zip: Buffer): Record<string, Buffer> {
  const zlib = require('node:zlib') as typeof import('node:zlib');
  const out: Record<string, Buffer> = {};
  let at = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  const count = zip.readUInt16LE(at + 10);
  at = zip.readUInt32LE(at + 16);
  for (let i = 0; i < count; i++) {
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLen = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLen).toString();
    const from = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(from, from + size);
    out[name] = method === 8 ? zlib.inflateRawSync(raw) : Buffer.from(raw);
    at += 46 + nameLen + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return out;
}

export const gcodeOf = (zip: Buffer) => unzip(zip)['Metadata/plate_1.gcode'].toString('utf8');
