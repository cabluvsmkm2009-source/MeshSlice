// Makes, locks and uses the key of the update feed (Ed25519).
import crypto from 'node:crypto';

/** scrypt with 128 MB of memory for each try, so guessing the password of a stolen file is slow. */
const SCRYPT = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };

interface LockedKey {
  format: 'meshslice-update-key';
  salt: string;
  iv: string;
  tag: string;
  data: string;
}

/** A new key pair as base64: PKCS8 and SPKI. */
export function makeKey(): { privateKey: string; publicKey: string } {
  const pair = crypto.generateKeyPairSync('ed25519');
  return {
    privateKey: pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
    publicKey: pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
  };
}

/** The text of a key file that only the password opens. */
export function lockKey(privateKey: string, password: string): string {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', crypto.scryptSync(password, salt, 32, SCRYPT), iv);
  const data = Buffer.concat([cipher.update(Buffer.from(privateKey, 'base64')), cipher.final()]);
  const file: LockedKey = {
    format: 'meshslice-update-key',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** The private key of a key file. Null with a wrong password or a damaged file. */
export function unlockKey(text: string, password: string): string | null {
  try {
    const file = JSON.parse(text) as LockedKey;
    const from = (part: string) => Buffer.from(part, 'base64');
    const key = crypto.scryptSync(password, from(file.salt), 32, SCRYPT);
    const open = crypto.createDecipheriv('aes-256-gcm', key, from(file.iv), { authTagLength: 16 });
    open.setAuthTag(from(file.tag));
    return Buffer.concat([open.update(from(file.data)), open.final()]).toString('base64');
  } catch {
    return null;
  }
}

/** Signature of a text, as base64. */
export function signText(text: string | Uint8Array, privateKey: string): string {
  const key = crypto.createPrivateKey({ key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' });
  return crypto.sign(null, Buffer.from(text), key).toString('base64');
}
