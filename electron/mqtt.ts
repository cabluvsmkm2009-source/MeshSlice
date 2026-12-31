// Small MQTT 3.1.1 client over TLS: connect, subscribe, publish with acknowledgement, keepalive.
// It covers what a Bambu Lab printer needs, so no extra package is shipped.
import tls from 'node:tls';
import { CERT_CHANGED, type CertPins } from './cert-pin';

export interface MqttOptions {
  host: string;
  port: number;
  username: string;
  password: string;
  clientId: string;
  timeoutMs?: number;
  pins?: CertPins;
  pinScope?: string;
}

const KEEPALIVE_S = 30;
const MAX_PACKET = 8 * 1024 * 1024;

function str(text: string): Buffer {
  const b = Buffer.from(text, 'utf8');
  const len = Buffer.alloc(2);
  len.writeUInt16BE(b.length);
  return Buffer.concat([len, b]);
}

function packet(type: number, body: Buffer): Buffer {
  const head = [type];
  let n = body.length;
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 0x80;
    head.push(byte);
  } while (n > 0);
  return Buffer.concat([Buffer.from(head), body]);
}

/** Split complete packets off the front of a buffer. Throws on a broken length. */
export function readPackets(buf: Buffer): { packets: { type: number; body: Buffer }[]; rest: Buffer } {
  const packets: { type: number; body: Buffer }[] = [];
  let at = 0;
  for (;;) {
    let len = 0;
    let mult = 1;
    let i = at + 1;
    let done = false;
    while (i < buf.length && i <= at + 4) {
      len += (buf[i] & 0x7f) * mult;
      mult *= 128;
      done = (buf[i] & 0x80) === 0;
      i++;
      if (done) break;
    }
    if (!done) {
      if (i > at + 4) throw new Error('Broken MQTT packet.');
      break;
    }
    if (len > MAX_PACKET) throw new Error('MQTT packet too large.');
    if (i + len > buf.length) break;
    packets.push({ type: buf[at], body: buf.subarray(i, i + len) });
    at = i + len;
  }
  return { packets, rest: buf.subarray(at) };
}

export class MqttClient {
  onMessage: (topic: string, payload: Buffer) => void = () => undefined;
  onClose: (reason: string) => void = () => undefined;
  private socket: tls.TLSSocket | null = null;
  private buf: Buffer = Buffer.alloc(0);
  private nextId = 1;
  private acks = new Map<number, { resolve: () => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private ping: ReturnType<typeof setInterval> | null = null;
  private lastSeen = 0;
  private closed = false;
  private onConnack: ((code: number) => void) | null = null;

  constructor(private opts: MqttOptions) {}

  connect(): Promise<void> {
    const { host, port, username, password, clientId, timeoutMs = 8000 } = this.opts;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => fail(new Error('timeout')), timeoutMs);
      const fail = (e: Error) => {
        clearTimeout(timer);
        reject(e);
        this.close(e.message);
      };
      // Bambu Lab printers use a certificate from their own maker, which no system store knows.
      const socket = tls.connect({ host, port, rejectUnauthorized: false });
      this.socket = socket;
      socket.on('secureConnect', () => {
        if (this.opts.pins && this.opts.pinScope) {
          const pin = this.opts.pins.check(this.opts.pinScope, socket.getPeerCertificate());
          if (pin === 'changed' || pin === 'missing') return fail(new Error(CERT_CHANGED));
        }
        const flags = 0xc2; // user name, password, clean session
        const head = Buffer.concat([str('MQTT'), Buffer.from([4, flags, 0, KEEPALIVE_S])]);
        socket.write(packet(0x10, Buffer.concat([head, str(clientId), str(username), str(password)])));
      });
      this.onConnack = (code) => {
        if (code !== 0) return fail(new Error(code === 4 || code === 5 ? 'refused' : `MQTT error ${code}`));
        clearTimeout(timer);
        this.lastSeen = Date.now();
        this.ping = setInterval(() => {
          if (Date.now() - this.lastSeen > KEEPALIVE_S * 2000) this.close('The printer stopped answering.');
          else socket.write(packet(0xc0, Buffer.alloc(0)));
        }, KEEPALIVE_S * 500);
        resolve();
      };
      socket.on('data', (d: Buffer) => this.read(d));
      socket.on('error', (e) => fail(e));
      socket.on('close', () => fail(new Error('closed')));
    });
  }

  private read(data: Buffer): void {
    this.lastSeen = Date.now();
    this.buf = this.buf.length ? Buffer.concat([this.buf, data]) : data;
    // A message that is too short for what it should hold breaks the reading too, not only a wrong length.
    try {
      const r = readPackets(this.buf);
      this.buf = Buffer.from(r.rest);
      for (const { type, body } of r.packets) {
        const kind = type >> 4;
        if (kind === 2) this.onConnack?.(body[1] ?? 255);
        else if (kind === 4 || kind === 9) {
          const id = body.readUInt16BE(0);
          const ack = this.acks.get(id);
          if (!ack) continue;
          this.acks.delete(id);
          clearTimeout(ack.timer);
          if (kind === 9 && body[2] === 0x80) ack.reject(new Error('refused'));
          else ack.resolve();
        } else if (kind === 3) {
          const qos = (type >> 1) & 3;
          const n = body.readUInt16BE(0);
          let at = 2 + n;
          const topic = body.subarray(2, at).toString('utf8');
          if (qos > 0) {
            this.socket?.write(packet(0x40, Buffer.from(body.subarray(at, at + 2))));
            at += 2;
          }
          this.onMessage(topic, body.subarray(at));
        }
      }
    } catch (e) {
      this.close(e instanceof Error ? e.message : String(e));
    }
  }

  private send(make: (id: Buffer) => Buffer, timeoutMs = 8000): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.closed || !this.socket) return reject(new Error('closed'));
      const id = this.nextId;
      this.nextId = id >= 65535 ? 1 : id + 1;
      const timer = setTimeout(() => {
        this.acks.delete(id);
        reject(new Error('timeout'));
      }, timeoutMs);
      this.acks.set(id, { resolve, reject, timer });
      const b = Buffer.alloc(2);
      b.writeUInt16BE(id);
      this.socket.write(make(b));
    });
  }

  subscribe(topic: string): Promise<void> {
    return this.send((id) => packet(0x82, Buffer.concat([id, str(topic), Buffer.from([0])])));
  }

  /** Publish and wait until the broker confirms it. */
  publish(topic: string, payload: string): Promise<void> {
    return this.send((id) => packet(0x32, Buffer.concat([str(topic), id, Buffer.from(payload, 'utf8')])));
  }

  close(reason = ''): void {
    if (this.closed) return;
    this.closed = true;
    if (this.ping) clearInterval(this.ping);
    for (const a of this.acks.values()) {
      clearTimeout(a.timer);
      a.reject(new Error('closed'));
    }
    this.acks.clear();
    const s = this.socket;
    this.socket = null;
    if (s) {
      s.on('error', () => undefined);
      s.destroy();
    }
    this.onClose(reason);
  }
}
