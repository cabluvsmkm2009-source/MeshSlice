// Upload one file over FTP with TLS from the first byte (port 990), as Bambu Lab printers expect.
import net from 'node:net';
import tls from 'node:tls';
import { CERT_CHANGED, type CertPins } from './cert-pin';

export interface FtpsOptions {
  host: string;
  port: number;
  username: string;
  password: string;
  pins?: CertPins;
  pinScope?: string;
}

const REPLY_MS = 20_000;
/** The printer can take long to store a large file after the last byte. */
const STORE_MS = 180_000;

/** Upload data to a path in the printer's storage. Throws when the printer does not confirm the whole file. */
export async function ftpsUpload(opts: FtpsOptions, remotePath: string, data: Buffer): Promise<void> {
  if (/[\r\n]/.test(remotePath)) throw new Error('The file name is not valid.');
  let session: Buffer | undefined;
  const ctrl = tls.connect({ host: opts.host, port: opts.port, rejectUnauthorized: false });
  const ctrlSecure = new Promise<void>((resolve, reject) => {
    const onSecure = () => {
      cleanup();
      resolve();
    };
    const onError = (e: Error) => {
      cleanup();
      reject(e);
    };
    const onClose = () => {
      cleanup();
      reject(new Error('The printer closed the file connection.'));
    };
    const cleanup = () => {
      ctrl.off('secureConnect', onSecure);
      ctrl.off('error', onError);
      ctrl.off('close', onClose);
    };
    ctrl.once('secureConnect', onSecure);
    ctrl.once('error', onError);
    ctrl.once('close', onClose);
  });
  const checkPin = (socket: tls.TLSSocket) => {
    if (!opts.pins || !opts.pinScope) return;
    const pin = opts.pins.check(opts.pinScope, socket.getPeerCertificate());
    if (pin === 'changed' || pin === 'missing') throw new Error(CERT_CHANGED);
  };
  ctrl.on('session', (s) => (session = s));
  let text = '';
  let ended: Error | null = null;
  let wake: () => void = () => undefined;
  ctrl.setEncoding('utf8');
  ctrl.on('data', (d: string) => {
    text += d;
    wake();
  });
  const end = (e?: Error) => {
    ended ??= e ?? new Error('The printer closed the file connection.');
    wake();
  };
  ctrl.on('error', end);
  ctrl.on('close', () => end());

  /** Next complete reply. Lines like "220-" continue the reply. */
  const reply = async (timeoutMs = REPLY_MS): Promise<{ code: number; text: string }> => {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const m = /^(\d{3}) [^\n]*\n/m.exec(text);
      if (m) {
        const full = text.slice(0, m.index + m[0].length);
        text = text.slice(m.index + m[0].length);
        return { code: Number(m[1]), text: full.trim() };
      }
      if (ended) throw ended;
      const left = until - Date.now();
      if (left <= 0) throw new Error('The printer did not answer the file upload in time.');
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, left);
        wake = () => {
          clearTimeout(t);
          resolve();
        };
      });
    }
  };
  const command = async (line: string, ok: number[], timeoutMs?: number) => {
    ctrl.write(`${line}\r\n`);
    const r = await reply(timeoutMs);
    if (!ok.includes(r.code)) {
      if (r.code === 530) throw new Error('The printer refused the access code for file uploads.');
      throw new Error(`The printer refused the file (${r.text.slice(0, 160)}).`);
    }
    return r;
  };

  try {
    await ctrlSecure;
    checkPin(ctrl);
    const hello = await reply();
    if (hello.code !== 220) throw new Error('The printer is not ready for file uploads.');
    const user = await command(`USER ${opts.username}`, [331, 230]);
    if (user.code === 331) await command(`PASS ${opts.password}`, [230, 202]);
    await command('PBSZ 0', [200]);
    await command('PROT P', [200]);
    await command('TYPE I', [200]);
    const pasv = await command('PASV', [227]);
    const n = /\((\d+),(\d+),(\d+),(\d+),(\d+),(\d+)\)/.exec(pasv.text);
    if (!n) throw new Error('The printer sent a file address that could not be read.');
    // Always use the known printer address, never the one in the reply.
    const raw = net.connect({ host: opts.host, port: Number(n[5]) * 256 + Number(n[6]) });
    let dataError: Error | null = null;
    raw.on('error', (e) => (dataError = e));
    ctrl.write(`STOR ${remotePath}\r\n`);
    const start = await reply();
    if (start.code !== 150 && start.code !== 125) throw new Error(`The printer refused the file (${start.text.slice(0, 160)}).`);
    // Some printers only take data on the same TLS session as the control connection.
    const sock = tls.connect({ socket: raw, rejectUnauthorized: false, session: session ?? ctrl.getSession() });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error('The file upload took too long.'));
      }, STORE_MS);
      const done = (e?: Error) => {
        clearTimeout(timer);
        if (e) reject(e);
        else resolve();
      };
      sock.on('error', (e) => done(e));
      sock.on('secureConnect', () => {
        try {
          checkPin(sock);
        } catch (e) {
          sock.destroy();
          done(e as Error);
          return;
        }
        sock.end(data, () => done());
      });
    });
    if (dataError) throw dataError;
    const stored = await reply(STORE_MS);
    sock.destroy();
    if (stored.code !== 226 && stored.code !== 250) throw new Error(`The printer did not store the file (${stored.text.slice(0, 160)}).`);
    // A cut-off file could still print half a part, so compare the size when the printer can tell it.
    ctrl.write(`SIZE ${remotePath}\r\n`);
    const size = await reply();
    if (size.code === 213 && Number(size.text.slice(4)) !== data.length)
      throw new Error('The printer stored only part of the file. Try again.');
    ctrl.write('QUIT\r\n');
  } finally {
    ctrl.on('error', () => undefined);
    ctrl.destroy();
  }
}
