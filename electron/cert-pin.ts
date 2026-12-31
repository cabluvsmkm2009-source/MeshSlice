// Remember the TLS certificate fingerprint of each printer service, so a changed
// certificate stops the connection before credentials or files are sent.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const CERT_CHANGED =
  'The secure connection to this printer changed. Check that this is your printer on your network. Remove and add it again only if you trust the change.';

export type CertPinResult = 'new' | 'match' | 'changed' | 'missing';

type PinMap = Record<string, string>;

function fingerprint(cert: { fingerprint256?: string }): string | null {
  const value = typeof cert?.fingerprint256 === 'string' ? cert.fingerprint256.replaceAll(':', '').toLowerCase() : '';
  return /^[0-9a-f]{64}$/.test(value) ? value : null;
}

export class CertPins {
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  check(scope: string, cert: { fingerprint256?: string }): CertPinResult {
    const print = fingerprint(cert);
    if (!print) return 'missing';
    const pins = this.load();
    const saved = pins[scope];
    if (!saved) {
      pins[scope] = print;
      this.save(pins);
      return 'new';
    }
    return saved === print ? 'match' : 'changed';
  }

  forget(scope: string): void {
    const pins = this.load();
    if (!(scope in pins)) return;
    delete pins[scope];
    this.save(pins);
  }

  forgetPrefix(prefix: string): void {
    const pins = this.load();
    let changed = false;
    for (const scope of Object.keys(pins)) {
      if (scope.startsWith(prefix)) {
        delete pins[scope];
        changed = true;
      }
    }
    if (changed) this.save(pins);
  }

  private load(): PinMap {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
      const pins: PinMap = {};
      for (const [scope, value] of Object.entries(raw)) {
        if (typeof value === 'string') pins[scope] = value;
      }
      return pins;
    } catch {
      return {};
    }
  }

  private save(pins: PinMap): void {
    const dir = path.dirname(this.file);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.${path.basename(this.file)}.${crypto.randomBytes(4).toString('hex')}.part`);
    try {
      fs.writeFileSync(tmp, JSON.stringify(pins, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      throw err;
    }
  }
}
