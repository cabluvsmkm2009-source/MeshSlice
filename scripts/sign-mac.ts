// Optional Developer ID signing and notarization for the macOS build.
// Turned on by the environment variables:
//   MESHSLICE_MAC_IDENTITY         name of the "Developer ID Application: ..." certificate in the keychain
//   MESHSLICE_MAC_NOTARY_PROFILE   notarytool profile (made once with `xcrun notarytool store-credentials`)
// Both hold names only: the certificate and the Apple password stay in the macOS keychain.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

type Env = Record<string, string | undefined>;

export interface MacSigning {
  identity: string;
  profile: string;
}

/** Signing settings, or null for an unsigned build. One setting without the other is an error. */
export function macSigning(env: Env = process.env): MacSigning | null {
  const identity = env.MESHSLICE_MAC_IDENTITY?.trim() ?? '';
  const profile = env.MESHSLICE_MAC_NOTARY_PROFILE?.trim() ?? '';
  if (!identity && !profile) return null;
  if (!identity || !profile) {
    throw new Error('Set both MESHSLICE_MAC_IDENTITY and MESHSLICE_MAC_NOTARY_PROFILE to sign the macOS build, or neither.');
  }
  return { identity, profile };
}

function run(cmd: string, args: string[]): void {
  const res = spawnSync(cmd, args, { stdio: 'inherit' });
  if (res.status !== 0) throw new Error(`${cmd} ${args[0]} failed (exit ${res.status ?? '?'})`);
}

function isMachO(file: string): boolean {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(4);
    fs.readSync(fd, head, 0, 4, 0);
    return ['cffaedfe', 'cafebabe'].includes(head.toString('hex'));
  } finally {
    fs.closeSync(fd);
  }
}

/** Everything to sign in an app bundle, inner parts first: macOS seals each part into the one around it. */
export function signingOrder(app: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      // Links (such as Versions/Current) point at parts that are listed once by their real path.
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(p);
        if (/\.(app|framework)$/.test(entry.name)) out.push(p);
      } else if (entry.isFile() && isMachO(p)) {
        out.push(p);
      }
    }
  };
  walk(app);
  out.push(app);
  return out;
}

/** Sign one app bundle with the hardened runtime, which notarization requires. */
export function signMacApp(app: string, identity: string, entitlements: string): void {
  // Only a real certificate can get a secure timestamp; '-' (ad-hoc) is for local checks.
  const stamp = identity === '-' ? '--timestamp=none' : '--timestamp';
  for (const target of signingOrder(app)) {
    const args = ['--force', '--options', 'runtime', stamp, '--sign', identity];
    if (target.endsWith('.app')) args.push('--entitlements', entitlements);
    run('codesign', [...args, target]);
  }
  run('codesign', ['--verify', '--deep', '--strict', app]);
}

/** Send a dmg or zip to Apple, wait for the answer and stop on a refusal. */
function submit(file: string, profile: string): void {
  const res = spawnSync('xcrun', ['notarytool', 'submit', file, '--keychain-profile', profile, '--wait', '--output-format', 'json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let reply: { id?: string; status?: string } = {};
  try {
    reply = JSON.parse(res.stdout) as typeof reply;
  } catch {
    // No answer to read; the check below reports it.
  }
  if (res.status !== 0 || reply.status !== 'Accepted') {
    const hint = reply.id ? ` See: xcrun notarytool log ${reply.id} --keychain-profile ${profile}` : '';
    throw new Error(`Apple did not accept ${path.basename(file)} (${reply.status ?? 'no answer'}).${hint}`);
  }
}

/** Notarize a signed app and attach Apple's ticket, so it opens without a warning when offline too. */
export function notarizeApp(app: string, profile: string): void {
  const zip = `${app}.notarize.zip`;
  run('ditto', ['-c', '-k', '--keepParent', app, zip]);
  try {
    submit(zip, profile);
  } finally {
    fs.rmSync(zip, { force: true });
  }
  run('xcrun', ['stapler', 'staple', app]);
  run('spctl', ['--assess', '--type', 'execute', '--verbose', app]);
}

/** Sign and notarize the disk image itself. */
export function signAndNotarizeDmg(dmg: string, signing: MacSigning): void {
  run('codesign', ['--force', '--timestamp', '--sign', signing.identity, dmg]);
  submit(dmg, signing.profile);
  run('xcrun', ['stapler', 'staple', dmg]);
}
