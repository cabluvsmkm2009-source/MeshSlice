// Optional Authenticode signing for the Windows build (app exe and installer).
// Turned on by the environment variables:
//   MESHSLICE_WIN_CERT            path to a .pfx/.p12 code signing certificate
//   MESHSLICE_WIN_CERT_PASSWORD   password for the certificate (can be empty)
//   MESHSLICE_WIN_TIMESTAMP_URL   optional timestamp server (default: DigiCert)
// Uses signtool when present (Windows), else osslsigncode (macOS/Linux).
import { spawnSync } from 'node:child_process';
import { existsSync, renameSync } from 'node:fs';

function hasCommand(name: string): boolean {
  const probe = process.platform === 'win32' ? 'where' : 'which';
  return spawnSync(probe, [name], { stdio: 'ignore' }).status === 0;
}

function run(cmd: string, args: string[]): void {
  const res = spawnSync(cmd, args, { stdio: 'inherit' });
  if (res.status !== 0) throw new Error(`${cmd} failed (exit ${res.status ?? '?'})`);
}

/** True when a signing certificate is configured. */
export function signingEnabled(): boolean {
  return !!process.env.MESHSLICE_WIN_CERT;
}

/** Sign one file. Returns false when MESHSLICE_WIN_CERT is not set. Throws on failure. */
export function signWindowsFile(file: string): boolean {
  const cert = process.env.MESHSLICE_WIN_CERT;
  if (!cert) return false;
  const pass = process.env.MESHSLICE_WIN_CERT_PASSWORD ?? '';
  const url = process.env.MESHSLICE_WIN_TIMESTAMP_URL ?? 'http://timestamp.digicert.com';
  if (!existsSync(cert)) throw new Error(`Signing certificate not found: ${cert}`);
  if (!existsSync(file)) throw new Error(`File to sign not found: ${file}`);
  if (hasCommand('signtool')) {
    const args = ['sign', '/f', cert, '/fd', 'sha256', '/tr', url, '/td', 'sha256'];
    if (pass) args.push('/p', pass);
    run('signtool', [...args, file]);
    return true;
  }
  if (hasCommand('osslsigncode')) {
    const tmp = `${file}.signed`;
    const args = ['sign', '-pkcs12', cert, '-h', 'sha256', '-n', 'MeshSlice', '-ts', url, '-in', file, '-out', tmp];
    if (pass) args.push('-pass', pass);
    run('osslsigncode', args);
    renameSync(tmp, file);
    return true;
  }
  throw new Error(
    'MESHSLICE_WIN_CERT is set but no signing tool was found. Install signtool (Windows SDK) or osslsigncode, or unset MESHSLICE_WIN_CERT to make unsigned builds.',
  );
}
