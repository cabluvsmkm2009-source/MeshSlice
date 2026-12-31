// App updates: read an update feed (latest.json), compare versions, download the
// file for this system, check its SHA-256, and start the installer.
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { feedIsSigned, signatureUrl, UPDATE_PUBLIC_KEYS } from './feed-signature';
import type { UpdateAsset, UpdateCheckResult, UpdateDownloadResult, UpdateInstallResult, UpdateProgress } from '../src/shared/api';

/** An update file larger than this is stopped (500 MB). */
export const MAX_UPDATE_BYTES = 500 * 1024 * 1024;
const FEED_TIMEOUT_MS = 15000;
const MAX_FEED_CHARS = 200_000;

/** Asset name in the update feed for a system, for example win-x64 or linux-x64. */
export function platformAssetKey(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
  const os = platform === 'win32' ? 'win' : platform === 'darwin' ? 'mac' : platform === 'linux' ? 'linux' : platform;
  return `${os}-${arch === 'arm64' ? 'arm64' : 'x64'}`;
}

interface VersionParts {
  nums: [number, number, number];
  pre: string;
}

/** Read a version like 0.3.0, v1.2 or 1.0.0-beta.1. Returns null when it cannot be read. */
export function parseVersion(raw: string): VersionParts | null {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(raw ?? '').trim());
  if (!m) return null;
  const n = (s: string | undefined) => (s === undefined ? 0 : Number(s));
  const nums: [number, number, number] = [n(m[1]), n(m[2]), n(m[3])];
  if (nums.some((x) => !Number.isSafeInteger(x))) return null;
  return { nums, pre: m[4] ?? '' };
}

/** True when latest is a newer version than current. Null when a version cannot be read. */
export function isNewerVersion(latest: string, current: string): boolean | null {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  if (!a || !b) return null;
  for (let i = 0; i < 3; i++) {
    if (a.nums[i] !== b.nums[i]) return a.nums[i] > b.nums[i];
  }
  if (a.pre === b.pre) return false;
  if (!a.pre) return true;
  if (!b.pre) return false;
  return comparePrerelease(a.pre, b.pre) > 0;
}

/** Semver-style compare of pre-release parts: numbers compare as numbers. */
function comparePrerelease(a: string, b: string): number {
  const as = a.split('.');
  const bs = b.split('.');
  for (let i = 0; i < Math.max(as.length, bs.length); i++) {
    const x = as[i];
    const y = bs[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) {
      const d = Number(x) - Number(y);
      if (d !== 0) return d < 0 ? -1 : 1;
      continue;
    }
    if (xn !== yn) return xn ? -1 : 1;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

export interface ParsedUpdateManifest {
  version: string;
  notes: string;
  publishedAt: string;
  /** Percent of the installed copies that are offered this version at start. */
  share: number;
  assets: Record<string, UpdateAsset>;
}

/** The share of a feed. A feed without one is for everyone; a share that cannot be read is for no one, so a mistake reaches nobody. */
function readShare(raw: unknown): number {
  if (raw === undefined) return 100;
  return typeof raw === 'number' && raw >= 0 && raw <= 100 ? raw : 0;
}

/** Read the update feed text. Bad entries are left out; a bad version is an error. */
export function parseUpdateManifest(raw: unknown): { manifest?: ParsedUpdateManifest; error?: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'The update feed does not hold an update description.' };
  }
  const o = raw as Record<string, unknown>;
  const version = typeof o.version === 'string' ? o.version.trim() : '';
  if (!version || !parseVersion(version)) {
    return { error: 'The update feed has no valid version.' };
  }
  const assets: Record<string, UpdateAsset> = {};
  if (o.assets && typeof o.assets === 'object' && !Array.isArray(o.assets)) {
    for (const [key, value] of Object.entries(o.assets as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') continue;
      const a = value as Record<string, unknown>;
      const url = typeof a.url === 'string' ? a.url.trim() : '';
      const sha256 = typeof a.sha256 === 'string' ? a.sha256.trim().toLowerCase() : '';
      if (!url || !/^[0-9a-f]{64}$/.test(sha256)) continue;
      const size = typeof a.size === 'number' && Number.isFinite(a.size) && a.size > 0 ? a.size : undefined;
      assets[key] = { url, sha256, ...(size ? { size } : {}) };
    }
  }
  return {
    manifest: {
      version,
      notes: typeof o.notes === 'string' ? o.notes.slice(0, 2000) : '',
      publishedAt: typeof o.publishedAt === 'string' ? o.publishedAt.slice(0, 64) : '',
      share: readShare(o.share),
      assets,
    },
  };
}

/** True for https addresses and for http addresses on this computer only. */
export function isAllowedUpdateUrl(text: string): boolean {
  if (typeof text !== 'string' || text.length === 0 || text.length > 2048) return false;
  try {
    const u = new URL(text);
    if (u.protocol === 'https:') return true;
    if (u.protocol !== 'http:') return false;
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]' || u.hostname === '::1';
  } catch {
    return false;
  }
}

/**
 * Token for update checks in the main process. Only the check from the latest start()
 * with no changed() call in between may keep its result. A confirmed feed change calls
 * changed(), so a check that was already running on the old feed is dropped.
 */
export class UpdateCheckGuard {
  private generation = 0;

  /** Start a new check; older checks become stale. */
  start(): number {
    return ++this.generation;
  }

  /** The feed address changed or the old results were cleared; running checks become stale. */
  changed(): void {
    this.generation++;
  }

  /** True when a check from start() is still the latest one and the feed did not change. */
  isCurrent(token: number): boolean {
    return token === this.generation;
  }
}

function fetchError(err: unknown, feed: string): string {
  const name = err && typeof err === 'object' ? (err as { name?: string }).name : '';
  if (name === 'TimeoutError' || name === 'AbortError') {
    return `The update feed at ${feed} did not answer in time.`;
  }
  return `Could not reach the update feed at ${feed}. Check the address and the internet connection.`;
}

/**
 * Read the update feed and compare its version with this app's version.
 * Asset addresses in the feed may be relative to the feed address.
 */
export async function checkForUpdate(
  feedUrl: string,
  currentVersion: string,
  options: {
    fetchImpl?: typeof fetch;
    platformKey?: string;
    publicKeys?: string[];
    /** Place of this copy in the line for a version, 0 to 99. Without it, the copy is last. */
    turn?: (version: string) => number;
  } = {},
): Promise<UpdateCheckResult> {
  const feed = String(feedUrl ?? '').trim();
  const current = String(currentVersion ?? '').trim();
  if (!feed) return { ok: false, currentVersion: current, error: 'Set the update feed address first.' };
  if (!isAllowedUpdateUrl(feed)) {
    return {
      ok: false,
      currentVersion: current,
      error: 'The update feed address must start with https:// (http:// is allowed only for localhost).',
    };
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const key = options.platformKey ?? platformAssetKey();
  const get = (url: string) =>
    fetchImpl(url, {
      headers: { Accept: 'application/json', 'User-Agent': `MeshSlice/${current}` },
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
    });
  let text: string;
  let signature = '';
  try {
    const res = await get(feed);
    if (!res.ok) {
      return {
        ok: false,
        currentVersion: current,
        error: `The update feed answered with status ${res.status}. Check the update feed address.`,
      };
    }
    text = await res.text();
    const sig = await get(signatureUrl(feed));
    if (sig.ok) signature = await sig.text();
    else if (sig.status !== 404) {
      return {
        ok: false,
        currentVersion: current,
        error: `The signature of the update feed answered with status ${sig.status}. Try again later.`,
      };
    }
  } catch (err) {
    return { ok: false, currentVersion: current, error: fetchError(err, feed) };
  }
  if (text.length > MAX_FEED_CHARS) {
    return { ok: false, currentVersion: current, error: 'The update feed reply is too large.' };
  }
  // Before anything in the feed is read: only the owner of the app can say what the newest version is.
  if (!feedIsSigned(text, signature, options.publicKeys ?? UPDATE_PUBLIC_KEYS)) {
    return {
      ok: false,
      currentVersion: current,
      error: signature
        ? 'The update feed has a wrong signature, so MeshSlice Studio does not trust it. Try again in a few minutes, or get the new version from the release page.'
        : 'The update feed is not signed, so MeshSlice Studio does not trust it. Get the new version from the release page.',
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, currentVersion: current, error: 'The update feed did not send valid JSON.' };
  }
  const parsed = parseUpdateManifest(raw);
  if (!parsed.manifest) {
    return { ok: false, currentVersion: current, error: parsed.error ?? 'The update feed is not valid.' };
  }
  const manifest = parsed.manifest;
  const newer = isNewerVersion(manifest.version, current);
  if (newer === null) {
    return {
      ok: false,
      currentVersion: current,
      error: `The update feed has a version MeshSlice Studio cannot read: ${manifest.version}.`,
    };
  }
  let asset: UpdateAsset | null = null;
  const entry = manifest.assets[key];
  if (entry) {
    try {
      const abs = new URL(entry.url, feed);
      if (isAllowedUpdateUrl(abs.toString())) asset = { ...entry, url: abs.toString() };
    } catch {
      asset = null;
    }
  }
  return {
    ok: true,
    currentVersion: current,
    latestVersion: manifest.version,
    updateAvailable: newer,
    // Not this copy's turn yet. The window then does not offer it at start, but Check for Updates still does.
    ...(newer && (options.turn?.(manifest.version) ?? 99) >= manifest.share ? { early: true } : {}),
    notes: manifest.notes,
    publishedAt: manifest.publishedAt,
    asset,
    platform: key,
  };
}

/** Safe local file name for an update download. */
function updateFileName(url: string): string {
  let base = 'meshslice-update';
  try {
    base = path.basename(new URL(url).pathname) || base;
  } catch {
    // Keep the fallback name.
  }
  const safe = base
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^\.+/, '')
    .slice(0, 120);
  return safe || 'meshslice-update';
}

/**
 * Download one update file into destDir and check its SHA-256.
 * The file gets its final name only after the checksum matches.
 */
export async function downloadUpdate(
  asset: UpdateAsset,
  version: string,
  destDir: string,
  onProgress?: (p: UpdateProgress) => void,
  fetchImpl: typeof fetch = fetch,
): Promise<UpdateDownloadResult> {
  const url = String(asset?.url ?? '').trim();
  const sha = String(asset?.sha256 ?? '')
    .trim()
    .toLowerCase();
  if (!isAllowedUpdateUrl(url)) {
    return { ok: false, error: 'The update download address must start with https:// (http:// is allowed only for localhost).' };
  }
  if (!/^[0-9a-f]{64}$/.test(sha)) {
    return { ok: false, error: 'The update feed has no valid SHA-256 checksum for this file. MeshSlice Studio will not download it.' };
  }
  const dest = path.resolve(destDir);
  const finalPath = path.join(dest, updateFileName(url));
  const partPath = `${finalPath}.part`;
  let res: Response;
  try {
    res = await fetchImpl(url, { headers: { 'User-Agent': `MeshSlice/${String(version ?? '')}` } });
  } catch {
    return { ok: false, error: 'Could not start the update download. Check the internet connection and try again.' };
  }
  if (!res.ok) return { ok: false, error: `The update download answered with status ${res.status}.` };
  if (!res.body) return { ok: false, error: 'The update download sent no data.' };
  const totalHeader = Number(res.headers.get('content-length') ?? '');
  const total = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : (asset.size ?? 0);
  await fsp.mkdir(dest, { recursive: true });
  const hash = crypto.createHash('sha256');
  let received = 0;
  let failure: string | null = null;
  const handle = await fsp.open(partPath, 'w');
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > MAX_UPDATE_BYTES) {
        failure = 'The update file is larger than 500 MB. MeshSlice Studio stopped the download.';
        await reader.cancel().catch(() => undefined);
        break;
      }
      hash.update(value);
      await handle.write(value);
      onProgress?.({ received, total });
    }
  } catch {
    failure = 'The update download stopped early. Check the internet connection and try again.';
  } finally {
    await handle.close().catch(() => undefined);
  }
  if (failure) {
    await fsp.rm(partPath, { force: true });
    return { ok: false, error: failure };
  }
  if (hash.digest('hex') !== sha) {
    await fsp.rm(partPath, { force: true });
    return {
      ok: false,
      error:
        'The downloaded update failed its SHA-256 check. MeshSlice Studio deleted the file. Try again or get the file from the release page.',
    };
  }
  await fsp.rename(partPath, finalPath);
  // Keep only the newest update file in the updates folder.
  try {
    for (const name of await fsp.readdir(dest)) {
      if (name === path.basename(finalPath)) continue;
      const p = path.join(dest, name);
      if ((await fsp.stat(p)).isFile()) await fsp.rm(p, { force: true });
    }
  } catch {
    // Old files are only cache; a failed clean-up is not a download error.
  }
  onProgress?.({ received, total: total || received });
  return { ok: true, filePath: finalPath, version: String(version ?? '') };
}

/**
 * Remove downloads of an earlier start: stopped ones, and the Windows Setup, which cannot delete itself.
 * Only a download of this start can be installed. A Mac or Linux file stays: a message may have told the user to run it.
 */
export async function cleanUpdateParts(destDir: string): Promise<void> {
  const names = await fsp.readdir(destDir).catch(() => []);
  for (const name of names) {
    // A Setup that is still ending keeps its file. The next start removes it.
    if (/\.(part|exe)$/i.test(name)) await fsp.rm(path.join(destDir, name), { force: true }).catch(() => undefined);
  }
}

const FAILED_FILE = 'update-failed.json';

/** The note of the install helper about a setup that did not work. It is read once. The code is null when the setup did not start. */
export async function takeFailedUpdate(updatesDir: string): Promise<{ code: number | null } | null> {
  const file = path.join(updatesDir, FAILED_FILE);
  try {
    const note = JSON.parse(await fsp.readFile(file, 'utf8')) as { code?: unknown } | null;
    await fsp.rm(file, { force: true });
    return { code: typeof note?.code === 'number' ? note.code : null };
  } catch {
    return null;
  }
}

/** Error when a downloaded update is not the installer type for the given system. Null when it is OK. */
export function installerExtensionError(filePath: string, platform: NodeJS.Platform = process.platform): string | null {
  const ext = path.extname(String(filePath ?? '')).toLowerCase();
  if (platform === 'win32' && ext !== '.exe') {
    return 'The downloaded update file is not a Windows installer (.exe). Download the update again.';
  }
  if (platform === 'linux' && ext !== '.run') {
    return 'The downloaded update file is not a Linux installer (.run). Download the update again.';
  }
  if (platform === 'darwin' && ext !== '.dmg') {
    return 'The downloaded update file is not a macOS installer (.dmg). Download the update again.';
  }
  return null;
}

export interface InstallUpdateOptions {
  /** Folder that holds downloaded update files. Only files in this folder are started. */
  updatesDir: string;
  packaged: boolean;
  platform?: NodeJS.Platform;
  spawnImpl?: typeof spawn;
  /** Program that runs the wait script (the Electron binary in Node mode). It is also started again after the install when the usual install place has no copy. */
  execPath?: string;
  /** Process id of the running app; the installer waits for it to end. */
  pid?: number;
  /** macOS only: path of the app bundle to replace. Found from execPath when not given. */
  appBundle?: string;
  quit?: () => void;
}

/** Find the .app bundle that holds an executable, for example .../MeshSlice Studio.app/Contents/MacOS/MeshSlice Studio. */
export function macAppBundle(execPath: string): string | null {
  const marker = '.app/Contents/MacOS/';
  const p = String(execPath ?? '');
  const i = p.indexOf(marker);
  if (i >= 0) return p.slice(0, i + 4);
  return /\.app$/i.test(p) ? p : null;
}

/**
 * Script for a small helper process: wait until MeshSlice has closed, then start the
 * installer, delete the downloaded file after the installer ends, and start the new
 * MeshSlice again by itself. It starts the copy in the usual install place first, then
 * the app that ran the installer (for example a zip or tar.gz copy), and waits up to
 * 10 seconds for the new app file to appear.
 *
 * On Windows the helper itself runs from MeshSlice.exe, which Setup has to replace. So there it only starts Setup and
 * ends. With /UPDATE, Setup waits until the file is free, and then does the rest itself: see installer.nsi.
 */
export function updateLauncherScript(pid: number, file: string, platform: NodeJS.Platform, relaunch = ''): string {
  return `const { spawn, spawnSync } = require('child_process');
const { existsSync, unlinkSync } = require('fs');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pid = ${JSON.stringify(pid)};
const file = ${JSON.stringify(file)};
const platform = ${JSON.stringify(platform)};
const relaunch = ${JSON.stringify(relaunch)};
const start = Date.now();
function alive() { try { process.kill(pid, 0); return true; } catch { return false; } }
function candidates() {
  const list = [];
  if (platform === 'win32') list.push(path.join(process.env.LOCALAPPDATA || '', 'Programs', 'MeshSlice', 'MeshSlice.exe'));
  else if (platform === 'linux') list.push(path.join(process.env.HOME || '', '.local', 'share', 'MeshSlice', 'meshslice'));
  if (relaunch && !list.includes(relaunch)) list.push(relaunch);
  return list;
}
function appEnv() {
  // The helper runs as Node inside the app binary (ELECTRON_RUN_AS_NODE). Clear that
  // variable, or the new MeshSlice would start in Node mode and close at once.
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}
function relaunchApp(done) {
  const env = appEnv();
  const tryStart = (left) => {
    const target = candidates().find((p) => p && existsSync(p));
    if (target) {
      try { spawn(target, [], { detached: true, stdio: 'ignore', env }).unref(); } catch {}
      done();
      return;
    }
    if (left <= 0) { done(); return; }
    setTimeout(() => tryStart(left - 1), 500);
  };
  tryStart(20);
}
function relaunchMac(done) {
  try { spawn('open', [relaunch], { detached: true, stdio: 'ignore', env: appEnv() }).unref(); } catch {}
  done();
}
function installMac(done) {
  const target = relaunch;
  let mount = '';
  let staged = '';
  const run = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' });
  const cleanup = () => {
    if (mount) run('hdiutil', ['detach', mount, '-quiet', '-force']);
    if (staged) {
      try { fs.rmSync(path.dirname(staged), { recursive: true, force: true }); } catch {}
    }
  };
  const fail = (message) => {
    try {
      spawnSync('osascript', ['-e', 'display alert "MeshSlice Studio update failed" message ' + JSON.stringify(message) + ' as warning']);
    } catch {}
    cleanup();
    relaunchMac(done);
  };
  if (!target || !/\\.app$/i.test(target) || !fs.existsSync(target)) {
    return fail('The MeshSlice Studio app was not found. Download the update again from the release page.');
  }
  const attach = run('hdiutil', ['attach', '-nobrowse', '-noautoopen', '-readonly', file]);
  if (attach.status !== 0) return fail('The update disk image could not be opened. Download the update again from the release page.');
  const lines = (attach.stdout || '').split('\\n').map((s) => s.trim()).filter(Boolean).reverse();
  for (const item of lines) {
    const parts = item.split('\\t').map((s) => s.trim()).filter(Boolean);
    const found = parts[parts.length - 1] || '';
    if (found.startsWith('/')) { mount = found; break; }
  }
  if (!mount) return fail('The update disk image did not mount. Download the update again from the release page.');
  let appName = 'MeshSlice Studio.app';
  try {
    const names = fs.readdirSync(mount);
    if (!names.includes(appName)) appName = names.find((n) => n.endsWith('.app')) || '';
  } catch { appName = ''; }
  const source = appName ? path.join(mount, appName) : '';
  if (!source || !fs.existsSync(source)) return fail('The update disk image has no MeshSlice Studio app. Download the update again from the release page.');
  try {
    const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meshslice-update-'));
    staged = path.join(stageDir, 'MeshSlice Studio.app');
    const copy = run('ditto', [source, staged]);
    if (copy.status !== 0) return fail('Could not copy the new MeshSlice Studio app. Download the update again from the release page.');
  } catch {
    return fail('Could not prepare the new MeshSlice Studio app. Download the update again from the release page.');
  }
  const backup = target + '.update-backup';
  let movedOld = false;
  try {
    try { fs.rmSync(backup, { recursive: true, force: true }); } catch {}
    try { fs.renameSync(target, backup); movedOld = true; } catch {
      return fail('MeshSlice Studio could not replace the app in its folder. Move MeshSlice Studio to Applications and try again, or install the update from the release page.');
    }
    const copy = run('ditto', [staged, target]);
    if (copy.status !== 0) {
      try {
        fs.rmSync(target, { recursive: true, force: true });
        if (movedOld) fs.renameSync(backup, target);
      } catch {}
      return fail('Could not write the new MeshSlice Studio app. Move MeshSlice Studio to Applications and try again, or install the update from the release page.');
    }
  } catch {
    return fail('MeshSlice Studio could not replace the app in its folder. Move MeshSlice Studio to Applications and try again, or install the update from the release page.');
  }
  if (movedOld) {
    try { fs.rmSync(backup, { recursive: true, force: true }); } catch {}
  }
  cleanup();
  try { unlinkSync(file); } catch {}
  relaunchMac(done);
}
function launch() {
  if (platform === 'darwin') { installMac(() => process.exit(0)); return; }
  if (platform !== 'win32' && platform !== 'linux') process.exit(0);
  let ended = false;
  // The app must open again in every case. After a failure it is the old version, which reads the note and says so.
  const end = (code) => {
    if (ended) return;
    ended = true;
    if (code !== 0) {
      try { fs.writeFileSync(path.join(path.dirname(file), ${JSON.stringify(FAILED_FILE)}), JSON.stringify({ code })); } catch {}
    }
    try { unlinkSync(file); } catch {}
    relaunchApp(() => process.exit(code === 0 ? 0 : 1));
  };
  try {
    if (platform === 'win32') {
      const setup = spawn(file, ['/S', '/UPDATE'], { detached: true, stdio: 'ignore', env: appEnv() });
      setup.on('error', () => end(null));
      setup.on('spawn', () => process.exit(0));
      return;
    }
    const child = spawn('sh', [file], { stdio: 'ignore' });
    child.on('error', () => end(null));
    child.on('exit', (code) => end(code));
  } catch { end(null); }
}
const iv = setInterval(() => {
  if (alive() && Date.now() - start < 30000) return;
  clearInterval(iv);
  launch();
}, 400);`;
}

/**
 * Install a downloaded update in a packaged build. A small helper waits for MeshSlice
 * to close, then starts the installer (Windows: setup .exe /S /UPDATE; Linux: sh on the .run file).
 * The goal is that the installer never writes over a running MeshSlice.
 * MeshSlice does this only in a packaged build; a dev copy tells the user the file path.
 */
export function installUpdate(filePath: string, opts: InstallUpdateOptions): UpdateInstallResult {
  const platform = opts.platform ?? process.platform;
  const spawnImpl = opts.spawnImpl ?? spawn;
  const dir = path.resolve(opts.updatesDir);
  const file = path.resolve(String(filePath ?? ''));
  if (!filePath || path.dirname(file) !== dir || !fs.existsSync(file)) {
    return { ok: false, error: 'The downloaded update file was not found. Download the update again.' };
  }
  if (!opts.packaged) {
    return {
      ok: false,
      error: `MeshSlice Studio can install an update by itself only in a packaged build. Close MeshSlice Studio and run this file to update: ${file}`,
    };
  }
  if (platform !== 'win32' && platform !== 'linux' && platform !== 'darwin') {
    return { ok: false, error: `Automatic install is not supported on this system. Run the downloaded file yourself: ${file}` };
  }
  const extensionError = installerExtensionError(file, platform);
  if (extensionError) return { ok: false, error: extensionError };
  const appPath = opts.execPath ?? process.execPath;
  let relaunch = appPath;
  if (platform === 'darwin') {
    const bundle = opts.appBundle ?? macAppBundle(appPath);
    if (!bundle) {
      return { ok: false, error: `MeshSlice Studio could not find its app bundle. Run the downloaded file yourself: ${file}` };
    }
    if (bundle.startsWith('/Volumes/')) {
      return {
        ok: false,
        error: `Move MeshSlice Studio to Applications before installing an update. Run the downloaded file yourself: ${file}`,
      };
    }
    relaunch = path.resolve(bundle);
  }
  const script = updateLauncherScript(opts.pid ?? process.pid, file, platform, relaunch);
  try {
    spawnImpl(appPath, ['-e', script], {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    }).unref();
  } catch (err) {
    return { ok: false, error: `Could not start the update installer: ${err instanceof Error ? err.message : String(err)}` };
  }
  opts.quit?.();
  return { ok: true };
}
