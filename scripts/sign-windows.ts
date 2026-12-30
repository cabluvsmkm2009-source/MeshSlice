// Optional Authenticode signing for the Windows build (app exe and installer).
// Azure Artifact Signing (works from macOS, Linux and Windows; needs jsign and the Azure CLI, signed in):
//   MESHSLICE_AZURE_SIGN_ENDPOINT   for example eus.codesigning.azure.net
//   MESHSLICE_AZURE_SIGN_ACCOUNT    signing account name
//   MESHSLICE_AZURE_SIGN_PROFILE    certificate profile name
// Or a certificate file:
//   MESHSLICE_WIN_CERT            path to a .pfx/.p12 code signing certificate
//   MESHSLICE_WIN_CERT_PASSWORD   password for the certificate (can be empty)
//   MESHSLICE_WIN_TIMESTAMP_URL   optional timestamp server (default: DigiCert)
// A certificate file uses signtool when present (Windows), else osslsigncode (macOS/Linux).
import { spawnSync } from 'node:child_process';
import { existsSync, renameSync } from 'node:fs';

type Env = Record<string, string | undefined>;

export interface AzureSigning {
  endpoint: string;
  account: string;
  profile: string;
}

/** Azure settings, or null when none is set. A partial set is an error, so a release is never unsigned by mistake. */
export function azureSigning(env: Env = process.env): AzureSigning | null {
  const endpoint = (env.MESHSLICE_AZURE_SIGN_ENDPOINT ?? '')
    .trim()
    .replace(/^https:\/\//, '')
    .replace(/\/+$/, '');
  const account = env.MESHSLICE_AZURE_SIGN_ACCOUNT?.trim() ?? '';
  const profile = env.MESHSLICE_AZURE_SIGN_PROFILE?.trim() ?? '';
  if (!endpoint && !account && !profile) return null;
  if (!endpoint || !account || !profile) {
    throw new Error(
      'Set MESHSLICE_AZURE_SIGN_ENDPOINT, MESHSLICE_AZURE_SIGN_ACCOUNT and MESHSLICE_AZURE_SIGN_PROFILE together, or none of them.',
    );
  }
  return { endpoint, account, profile };
}

const TOKEN_ENV = 'MESHSLICE_AZURE_SIGN_TOKEN';

/** jsign arguments. The token is passed by variable name, so it never shows in the process list. */
export function jsignArgs(azure: AzureSigning, file: string): string[] {
  return [
    '--storetype',
    'TRUSTEDSIGNING',
    '--keystore',
    azure.endpoint,
    '--storepass',
    `env:${TOKEN_ENV}`,
    '--alias',
    `${azure.account}/${azure.profile}`,
    '--name',
    'MeshSlice Studio',
    '--alg',
    'SHA-256',
    '--tsaurl',
    'http://timestamp.acs.microsoft.com/',
    '--tsmode',
    'RFC3161',
    file,
  ];
}

function hasCommand(name: string): boolean {
  const probe = process.platform === 'win32' ? 'where' : 'which';
  return spawnSync(probe, [name], { stdio: 'ignore' }).status === 0;
}

function run(cmd: string, args: string[], env?: NodeJS.ProcessEnv): void {
  const res = spawnSync(cmd, args, { stdio: 'inherit', env });
  if (res.status !== 0) throw new Error(`${cmd} failed (exit ${res.status ?? '?'})`);
}

function signWithAzure(azure: AzureSigning, file: string): void {
  for (const name of ['az', 'jsign']) {
    if (!hasCommand(name)) throw new Error(`Azure signing is set up but ${name} was not found. Install the Azure CLI and jsign.`);
  }
  const token = spawnSync(
    'az',
    ['account', 'get-access-token', '--resource', 'https://codesigning.azure.net', '--query', 'accessToken', '--output', 'tsv'],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  );
  if (token.status !== 0 || !token.stdout.trim()) throw new Error('The Azure CLI gave no signing token. Run: az login');
  run('jsign', jsignArgs(azure, file), { ...process.env, [TOKEN_ENV]: token.stdout.trim() });
}

/** True when a signing service or certificate is configured. */
export function signingEnabled(): boolean {
  return !!azureSigning() || !!process.env.MESHSLICE_WIN_CERT;
}

/** Sign one file. Returns false when no signing is configured. Throws on failure. */
export function signWindowsFile(file: string): boolean {
  const azure = azureSigning();
  const cert = process.env.MESHSLICE_WIN_CERT;
  if (!azure && !cert) return false;
  if (!existsSync(file)) throw new Error(`File to sign not found: ${file}`);
  if (azure) {
    signWithAzure(azure, file);
    return true;
  }
  if (!cert || !existsSync(cert)) throw new Error(`Signing certificate not found: ${cert}`);
  const pass = process.env.MESHSLICE_WIN_CERT_PASSWORD ?? '';
  const url = process.env.MESHSLICE_WIN_TIMESTAMP_URL ?? 'http://timestamp.digicert.com';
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
