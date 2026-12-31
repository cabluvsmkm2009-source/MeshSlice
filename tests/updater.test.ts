import { answerQuestions } from './answer';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  checkForUpdate as checkFeed,
  cleanUpdateParts,
  downloadUpdate,
  installUpdate,
  installerExtensionError,
  isNewerVersion,
  parseUpdateManifest,
  parseVersion,
  platformAssetKey,
  UpdateCheckGuard,
  takeFailedUpdate,
  updateLauncherScript,
} from '../electron/updater';
import { signatureUrl } from '../electron/feed-signature';
import { lockKey, makeKey, signText, unlockKey } from '../scripts/update-key-file';
import { buildReleaseManifest } from '../scripts/release-manifest';
import type { UpdateCheckResult, UpdateDownloadResult, UpdateInstallResult, UpdateProgress } from '../src/shared/api';
import { useStore } from '../src/renderer/store';
import { DEFAULT_SETTINGS } from '../src/core/types';

const sha = (data: Buffer | string) => crypto.createHash('sha256').update(data).digest('hex');

describe('update versions', () => {
  test('parse and compare versions', () => {
    expect(parseVersion('0.2.0')).toEqual({ nums: [0, 2, 0], pre: '' });
    expect(parseVersion('v1.2')).toEqual({ nums: [1, 2, 0], pre: '' });
    expect(parseVersion('1.0.0-beta.1+build.5')).toEqual({ nums: [1, 0, 0], pre: 'beta.1' });
    expect(parseVersion('next')).toBeNull();
    expect(parseVersion('')).toBeNull();
    expect(parseVersion('1.2.3.4')).toBeNull();

    expect(isNewerVersion('0.3.0', '0.2.0')).toBe(true);
    expect(isNewerVersion('0.2.0', '0.2.0')).toBe(false);
    expect(isNewerVersion('0.1.9', '0.2.0')).toBe(false);
    expect(isNewerVersion('0.2.10', '0.2.9')).toBe(true);
    expect(isNewerVersion('v0.3.0', '0.2.0')).toBe(true);
    expect(isNewerVersion('1.0.0', '1.0.0-rc.1')).toBe(true);
    expect(isNewerVersion('1.0.0-rc.1', '1.0.0')).toBe(false);
    expect(isNewerVersion('1.0.0-beta.10', '1.0.0-beta.2')).toBe(true);
    expect(isNewerVersion('1.0.0-beta.2', '1.0.0-beta.10')).toBe(false);
    expect(isNewerVersion('1.0.0-rc.1', '1.0.0-1')).toBe(true);
    expect(isNewerVersion('bad', '0.2.0')).toBeNull();
    expect(isNewerVersion('0.3.0', 'bad')).toBeNull();
  });

  test('asset keys name the system', () => {
    expect(platformAssetKey('win32', 'x64')).toBe('win-x64');
    expect(platformAssetKey('linux', 'x64')).toBe('linux-x64');
    expect(platformAssetKey('darwin', 'arm64')).toBe('mac-arm64');
    expect(platformAssetKey('darwin', 'x64')).toBe('mac-x64');
  });

  test('manifest needs a readable version; bad assets are left out', () => {
    expect(parseUpdateManifest(null).error).toContain('does not hold an update description');
    expect(parseUpdateManifest({}).error).toContain('no valid version');
    expect(parseUpdateManifest({ version: 'next' }).error).toContain('no valid version');
    const good = { url: 'https://example.com/a.exe', sha256: 'A'.repeat(64), size: 10 };
    const { manifest } = parseUpdateManifest({
      version: 'v0.3.0',
      notes: 'x'.repeat(3000),
      publishedAt: '2026-12-23T00:00:00Z',
      assets: {
        'win-x64': good,
        'linux-x64': { url: 'https://example.com/b.run', sha256: 'short' },
        'mac-arm64': 'nope',
      },
    });
    expect(manifest?.version).toBe('v0.3.0');
    expect(manifest?.notes.length).toBe(2000);
    expect(manifest?.assets['win-x64']).toEqual({ url: good.url, sha256: 'a'.repeat(64), size: 10 });
    expect(manifest?.assets['linux-x64']).toBeUndefined();
    expect(manifest?.assets['mac-arm64']).toBeUndefined();
  });
});

describe('update feed check', () => {
  const file = Buffer.from('fake installer bytes');
  let base = '';
  let server: ReturnType<typeof Bun.serve>;
  const key = makeKey();
  const publicKeys = [key.publicKey];
  const checkForUpdate = (url: string, version: string, options: Parameters<typeof checkFeed>[2] = {}) =>
    checkFeed(url, version, { publicKeys, ...options });
  const manifest = {
    version: '0.3.0',
    notes: 'Better updates.',
    publishedAt: '2026-12-23T00:00:00Z',
    assets: {
      'win-x64': { url: './MeshSlice-0.3.0-win-x64-setup.exe', sha256: sha(file), size: file.length },
      'linux-x64': { url: 'https://example.com/MeshSlice-0.3.0-linux-x64.run', sha256: sha(file) },
    },
  };

  beforeAll(() => {
    // Every feed has its signature next to it, except /unsigned.json. /changed.json was changed after it was signed.
    const signedReply = (body: unknown) => new Response(typeof body === 'string' ? body : JSON.stringify(body));
    const feed = (url: URL): Response => {
      if (url.pathname === '/latest.json' || url.pathname === '/busy.json') return signedReply(manifest);
      if (url.pathname === '/same.json') return signedReply({ ...manifest, version: '0.2.0' });
      if (url.pathname === '/old.json') return signedReply({ ...manifest, version: '0.1.0' });
      if (url.pathname === '/bad-version.json') return signedReply({ ...manifest, version: 'soon' });
      if (url.pathname === '/assets.json') return signedReply({ ...manifest, assets: {} });
      if (url.pathname === '/http-asset.json')
        return signedReply({ ...manifest, assets: { 'win-x64': { url: 'http://example.com/a.exe', sha256: sha(file) } } });
      if (url.pathname === '/no-json') return signedReply('<html>nope</html>');
      if (url.pathname === '/missing') return new Response('gone', { status: 404 });
      if (url.pathname === '/unsigned.json' || url.pathname === '/changed.json') return signedReply(manifest);
      return new Response('nope', { status: 404 });
    };
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (!url.pathname.endsWith('.sig')) return feed(url);
        url.pathname = url.pathname.slice(0, -4);
        if (url.pathname === '/unsigned.json') return new Response('nope', { status: 404 });
        if (url.pathname === '/busy.json') return new Response('later', { status: 503 });
        const text = await feed(url).text();
        return new Response(signText(url.pathname === '/changed.json' ? `${text} ` : text, key.privateKey));
      },
    });
    base = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => server.stop(true));

  test('a version goes first to the copies whose turn is within its share', async () => {
    const early = async (share: unknown, turn?: number) => {
      const text = JSON.stringify({ ...manifest, share });
      const fetchImpl = (async (url: string) =>
        new Response(url.endsWith('.sig') ? signText(text, key.privateKey) : text)) as unknown as typeof fetch;
      const res = await checkForUpdate(`${base}/latest.json`, '0.2.0', {
        platformKey: 'win-x64',
        fetchImpl,
        ...(turn === undefined ? {} : { turn: () => turn }),
      });
      expect(res).toMatchObject({ ok: true, updateAvailable: true, latestVersion: '0.3.0' });
      return res.early ?? false;
    };
    expect(await early(10, 9)).toBe(false);
    expect(await early(10, 10)).toBe(true);
    expect(await early(0, 0)).toBe(true);
    for (const share of [100, undefined]) expect(await early(share, 99)).toBe(false);
    // Without a turn the copy is last. A share that cannot be read reaches nobody.
    expect(await early(50)).toBe(true);
    expect(await early(100)).toBe(false);
    for (const share of ['10', -1, 101, null]) expect(await early(share, 0)).toBe(true);
  });

  test('a newer version is reported with a resolved download for this system', async () => {
    const res = await checkForUpdate(`${base}/latest.json`, '0.2.0', { platformKey: 'win-x64' });
    expect(res).toEqual({
      ok: true,
      currentVersion: '0.2.0',
      latestVersion: '0.3.0',
      updateAvailable: true,
      notes: 'Better updates.',
      publishedAt: '2026-12-23T00:00:00Z',
      asset: {
        url: `${base}/MeshSlice-0.3.0-win-x64-setup.exe`,
        sha256: sha(file),
        size: file.length,
      },
      platform: 'win-x64',
    });
    const linux = await checkForUpdate(`${base}/latest.json`, '0.2.0', { platformKey: 'linux-x64' });
    expect(linux.asset?.url).toBe('https://example.com/MeshSlice-0.3.0-linux-x64.run');
    expect(linux.asset?.size).toBeUndefined();
  });

  test('same or older version is not an update; a missing asset is null', async () => {
    const same = await checkForUpdate(`${base}/same.json`, '0.2.0', { platformKey: 'win-x64' });
    expect(same.ok).toBe(true);
    expect(same.updateAvailable).toBe(false);
    const old = await checkForUpdate(`${base}/old.json`, '0.2.0', { platformKey: 'win-x64' });
    expect(old.updateAvailable).toBe(false);
    const none = await checkForUpdate(`${base}/assets.json`, '0.2.0', { platformKey: 'linux-x64' });
    expect(none.ok).toBe(true);
    expect(none.updateAvailable).toBe(true);
    expect(none.asset).toBeNull();
    const mac = await checkForUpdate(`${base}/latest.json`, '0.2.0', { platformKey: 'mac-arm64' });
    expect(mac.asset).toBeNull();
  });

  test('bad addresses, bad replies and dead servers give clear errors', async () => {
    expect((await checkForUpdate('', '0.2.0')).error).toBe('Set the update feed address first.');
    expect((await checkForUpdate('ftp://example.com/latest.json', '0.2.0')).error).toContain('must start with https://');
    expect((await checkForUpdate('http://example.com/latest.json', '0.2.0')).error).toContain('only for localhost');
    // A feed on https with a plain http asset gets no download.
    const httpAsset = await checkForUpdate(`${base}/http-asset.json`, '0.2.0', { platformKey: 'win-x64' });
    expect(httpAsset.ok).toBe(true);
    expect(httpAsset.asset).toBeNull();
    expect((await checkForUpdate(`${base}/missing`, '0.2.0')).error).toContain('status 404');
    expect((await checkForUpdate(`${base}/no-json`, '0.2.0')).error).toContain('did not send valid JSON');
    expect((await checkForUpdate(`${base}/bad-version.json`, '0.2.0')).error).toContain('no valid version');
    expect((await checkForUpdate(`${base}/old.json`, 'next')).error).toContain('cannot read');
    expect((await checkForUpdate('http://127.0.0.1:1/latest.json', '0.2.0')).error).toContain(
      'Could not reach the update feed at http://127.0.0.1:1/latest.json',
    );
    const timeout = await checkForUpdate(`${base}/latest.json`, '0.2.0', {
      fetchImpl: async () => {
        const e = new Error('timed out');
        e.name = 'TimeoutError';
        throw e;
      },
    });
    expect(timeout.error).toContain('did not answer in time');
    const tooBig = await checkForUpdate(`${base}/latest.json`, '0.2.0', {
      fetchImpl: async () => new Response('x'.repeat(200_001)),
    });
    expect(tooBig.error).toContain('too large');
  });

  test('only a feed that the owner signed is trusted', async () => {
    const ask = (name: string, keys = publicKeys) =>
      checkForUpdate(`${base}/${name}`, '0.2.0', { platformKey: 'win-x64', publicKeys: keys });
    const unsigned = await ask('unsigned.json');
    expect(unsigned.ok).toBe(false);
    expect(unsigned.error).toContain('not signed');
    expect(unsigned.asset).toBeUndefined();
    const changed = await ask('changed.json');
    expect(changed.ok).toBe(false);
    expect(changed.error).toContain('wrong signature');
    expect((await ask('latest.json', [makeKey().publicKey])).error).toContain('wrong signature');
    expect((await ask('latest.json', [])).ok).toBe(false);
    expect((await ask('busy.json')).error).toContain('status 503');
    // While a key is replaced, the app knows the old one and the new one.
    expect((await ask('latest.json', [makeKey().publicKey, key.publicKey])).ok).toBe(true);
  });

  test('the signature is next to the feed, also with a query', () => {
    expect(signatureUrl('https://example.com/a/latest.json?x=1')).toBe('https://example.com/a/latest.json.sig?x=1');
  });

  test('the key file opens only with its password', () => {
    const text = lockKey(key.privateKey, 'a long password');
    expect(text).not.toContain(key.privateKey);
    expect(unlockKey(text, 'a long password')).toBe(key.privateKey);
    expect(unlockKey(text, 'another password')).toBeNull();
    expect(unlockKey('{}', 'a long password')).toBeNull();
  });
});

describe('update download', () => {
  const good = Buffer.alloc(300_000, 7);
  let dir = '';
  let server: ReturnType<typeof Bun.serve>;
  let base = '';
  let mode: 'good' | 'missing' = 'good';

  beforeAll(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ms-update-test-'));
    server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname !== '/download/MeshSlice-0.3.0-win-x64-setup.exe') return new Response('nope', { status: 404 });
        if (mode === 'missing') return new Response('gone', { status: 404 });
        const body = new ReadableStream({
          start(controller) {
            controller.enqueue(good.subarray(0, 100_000));
            controller.enqueue(good.subarray(100_000));
            controller.close();
          },
        });
        return new Response(body, { headers: { 'content-length': String(good.length) } });
      },
    });
    base = `http://127.0.0.1:${server.port}`;
  });

  afterAll(async () => {
    server.stop(true);
    await fsp.rm(dir, { recursive: true, force: true });
  });

  const asset = () => ({
    url: `${base}/download/MeshSlice-0.3.0-win-x64-setup.exe`,
    sha256: sha(good),
  });

  test('a good file is written with its name and progress is reported; old update files are removed', async () => {
    await fsp.writeFile(path.join(dir, 'MeshSlice-0.2.0-old.exe'), 'old');
    await fsp.writeFile(path.join(dir, 'old.part'), 'part');
    const progress: UpdateProgress[] = [];
    const res = await downloadUpdate(asset(), '0.3.0', dir, (p) => progress.push(p));
    expect(res).toEqual({ ok: true, filePath: path.join(dir, 'MeshSlice-0.3.0-win-x64-setup.exe'), version: '0.3.0' });
    expect(await fsp.readFile(res.filePath!)).toEqual(good);
    expect(fs.existsSync(`${res.filePath}.part`)).toBe(false);
    expect(progress.length).toBeGreaterThan(0);
    expect(progress[progress.length - 1]).toEqual({ received: good.length, total: good.length });
    expect(fs.statSync(res.filePath!).size).toBe(good.length);
    expect(await fsp.readdir(dir)).toEqual(['MeshSlice-0.3.0-win-x64-setup.exe']);
  });

  test('left-over partial files and the last Windows Setup are removed at start', async () => {
    await fsp.writeFile(path.join(dir, 'a.part'), 'x');
    await fsp.writeFile(path.join(dir, 'MeshSlice-0.3.0-win-x64-setup.exe'), 'y');
    await fsp.writeFile(path.join(dir, 'keep.dmg'), 'z');
    await cleanUpdateParts(dir);
    const left = await fsp.readdir(dir);
    expect(left).toContain('keep.dmg');
    expect(left).not.toContain('MeshSlice-0.3.0-win-x64-setup.exe');
    await fsp.rm(path.join(dir, 'keep.dmg'));
    expect(left.some((n) => n.endsWith('.part'))).toBe(false);
    await fsp.rm(path.join(dir, 'keep.exe'), { force: true });
    await cleanUpdateParts(path.join(dir, 'missing-folder'));
  });

  test('a bad checksum deletes the file and gives a clear error', async () => {
    mode = 'good';
    const res = await downloadUpdate({ ...asset(), sha256: 'b'.repeat(64) }, '0.3.0', dir);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('SHA-256 check');
    const names = await fsp.readdir(dir);
    expect(names.some((n) => n.endsWith('.part'))).toBe(false);
    // The earlier good copy stays on disk. Remove it so the next test starts clean.
    await fsp.rm(path.join(dir, 'MeshSlice-0.3.0-win-x64-setup.exe'), { force: true });
  });

  test('a download that stops early leaves nothing behind', async () => {
    const cut = (async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(good.subarray(0, 100_000));
            controller.error(new Error('network lost'));
          },
        }),
      )) as unknown as typeof fetch;
    const res = await downloadUpdate(asset(), '0.3.0', dir, undefined, cut);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('stopped early');
    expect(await fsp.readdir(dir)).toEqual([]);
    mode = 'missing';
    const missing = await downloadUpdate(asset(), '0.3.0', dir);
    expect(missing.error).toContain('status 404');
    expect(await fsp.readdir(dir)).toEqual([]);
    mode = 'good';
  });

  test('a bad address or checksum is refused before any request', async () => {
    expect((await downloadUpdate({ url: 'file:///etc/passwd', sha256: 'a'.repeat(64) }, '0.3.0', dir)).error).toContain(
      'must start with https://',
    );
    expect((await downloadUpdate({ url: 'http://example.com/x.exe', sha256: 'a'.repeat(64) }, '0.3.0', dir)).error).toContain(
      'only for localhost',
    );
    expect((await downloadUpdate({ url: `${base}/x`, sha256: 'nope' }, '0.3.0', dir)).error).toContain('no valid SHA-256 checksum');
    let called = false;
    const res = await downloadUpdate({ url: 'http://127.0.0.1:1/x', sha256: 'a'.repeat(64) }, '0.3.0', dir, undefined, (async () => {
      called = true;
      throw new Error('down');
    }) as unknown as typeof fetch);
    expect(called).toBe(true);
    expect(res.error).toContain('Could not start the update download');
  });

  test('a file name from the address cannot leave the updates folder', async () => {
    const fakeFetch = (async () => new Response(good)) as unknown as typeof fetch;
    let res: UpdateDownloadResult = { ok: false };
    res = await downloadUpdate(
      { url: 'https://example.com/a/..%2F..%2F..%2Fevil.exe', sha256: sha(good) },
      '0.3.0',
      dir,
      undefined,
      fakeFetch,
    );
    expect(res.ok).toBe(true);
    expect(path.dirname(res.filePath!)).toBe(dir);
    expect(path.basename(res.filePath!)).not.toContain('..');
    expect(path.basename(res.filePath!)).not.toMatch(/[\\/]/);
    await fsp.rm(res.filePath!, { force: true });
  });
});

describe('install update', () => {
  let dir = '';
  let file = '';
  let dmg = '';
  beforeAll(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ms-install-test-'));
    file = path.join(dir, 'MeshSlice-0.3.0-win-x64-setup.exe');
    await fsp.writeFile(file, 'installer');
    dmg = path.join(dir, 'MeshSlice-0.3.0-mac-arm64.dmg');
    await fsp.writeFile(dmg, 'dmg');
  });
  afterAll(async () => await fsp.rm(dir, { recursive: true, force: true }));

  const fakeSpawn = (calls: { cmd: string; args: string[]; options: Record<string, unknown> }[]) =>
    ((cmd: string, args: string[], options: Record<string, unknown>) => {
      calls.push({ cmd, args, options });
      return { unref: () => undefined };
    }) as unknown as typeof import('node:child_process').spawn;

  test('packaged Windows starts a helper that waits for the app to close, then runs setup with /S', () => {
    const calls: { cmd: string; args: string[]; options: Record<string, unknown> }[] = [];
    let quit = 0;
    const res = installUpdate(file, {
      updatesDir: dir,
      packaged: true,
      platform: 'win32',
      execPath: '/opt/MeshSlice/MeshSlice.exe',
      pid: 4242,
      spawnImpl: fakeSpawn(calls),
      quit: () => {
        quit++;
      },
    });
    expect(res).toEqual({ ok: true });
    expect(quit).toBe(1);
    expect(calls.length).toBe(1);
    expect(calls[0].cmd).toBe('/opt/MeshSlice/MeshSlice.exe');
    expect(calls[0].args[0]).toBe('-e');
    const script = calls[0].args[1];
    expect(script).toContain(`const pid = 4242;`);
    expect(script).toContain(JSON.stringify(file));
    expect(script).toContain('platform = "win32"');
    expect(script).toContain("spawn(file, ['/S', '/UPDATE'], { detached: true");
    expect(calls[0].options.detached).toBe(true);
    expect((calls[0].options.env as Record<string, string>).ELECTRON_RUN_AS_NODE).toBe('1');
  });

  test('packaged Linux starts a helper that runs the .run installer with sh and starts MeshSlice again after install', async () => {
    const runFile = path.join(dir, 'MeshSlice-0.3.0-linux-x64.run');
    await fsp.writeFile(runFile, 'installer');
    const calls: { cmd: string; args: string[]; options: Record<string, unknown> }[] = [];
    let quit = 0;
    const res = installUpdate(runFile, {
      updatesDir: dir,
      packaged: true,
      platform: 'linux',
      execPath: '/opt/MeshSlice/meshslice',
      spawnImpl: fakeSpawn(calls),
      quit: () => {
        quit++;
      },
    });
    expect(res).toEqual({ ok: true });
    expect(quit).toBe(1);
    expect(calls.length).toBe(1);
    const script = calls[0].args[1];
    expect(script).toContain('platform = "linux"');
    expect(script).toContain("spawn('sh', [file]");
    expect(script).toContain("'MeshSlice', 'meshslice'");
    expect(calls[0].options.detached).toBe(true);
    const direct = updateLauncherScript(7, file, 'win32');
    expect(direct).toContain('const pid = 7;');
    expect(direct).toContain("path.join(process.env.LOCALAPPDATA || '', 'Programs', 'MeshSlice', 'MeshSlice.exe')");
  });

  test.skipIf(process.platform === 'win32')(
    'packaged macOS starts a helper that mounts the dmg, replaces the app and starts it again',
    () => {
      const calls: { cmd: string; args: string[]; options: Record<string, unknown> }[] = [];
      let quit = 0;
      const bundle = '/Applications/MeshSlice Studio.app';
      const res = installUpdate(dmg, {
        updatesDir: dir,
        packaged: true,
        platform: 'darwin',
        execPath: `${bundle}/Contents/MacOS/MeshSlice Studio`,
        appBundle: bundle,
        pid: 4343,
        spawnImpl: fakeSpawn(calls),
        quit: () => {
          quit++;
        },
      });
      expect(res).toEqual({ ok: true });
      expect(quit).toBe(1);
      expect(calls.length).toBe(1);
      expect(calls[0].cmd).toBe(`${bundle}/Contents/MacOS/MeshSlice Studio`);
      expect(calls[0].args[0]).toBe('-e');
      const script = calls[0].args[1];
      expect(script).toContain('const pid = 4343;');
      expect(script).toContain(JSON.stringify(dmg));
      expect(script).toContain('platform = "darwin"');
      expect(script).toContain(JSON.stringify(bundle));
      expect(script).toContain("if (platform === 'darwin') { installMac(() => process.exit(0)); return; }");
      expect(script).toContain("run('hdiutil', ['attach', '-nobrowse', '-noautoopen', '-readonly', file])");
      expect(script).toContain("run('ditto', [staged, target])");
      expect(script).toContain("spawn('open', [relaunch]");
      expect(calls[0].options.detached).toBe(true);
      expect((calls[0].options.env as Record<string, string>).ELECTRON_RUN_AS_NODE).toBe('1');
    },
  );

  test('a packaged install accepts only the installer type for the system', async () => {
    const zip = path.join(dir, 'MeshSlice-0.3.0-win-x64.zip');
    const run = path.join(dir, 'MeshSlice-0.3.0-linux-x64.run');
    await fsp.writeFile(zip, 'zip');
    await fsp.writeFile(run, 'run');
    // The helper is case-insensitive and names the expected type.
    expect(installerExtensionError(file, 'win32')).toBeNull();
    expect(installerExtensionError(path.join(dir, 'MeshSlice.EXE'), 'win32')).toBeNull();
    expect(installerExtensionError(run, 'win32')).toContain('Windows installer (.exe)');
    expect(installerExtensionError(zip, 'win32')).toContain('Windows installer (.exe)');
    expect(installerExtensionError(run, 'linux')).toBeNull();
    expect(installerExtensionError(file, 'linux')).toContain('Linux installer (.run)');
    expect(installerExtensionError(dmg, 'darwin')).toBeNull();
    expect(installerExtensionError(file, 'darwin')).toContain('macOS installer (.dmg)');
    expect(installerExtensionError(zip, 'darwin')).toContain('macOS installer (.dmg)');

    const calls: { cmd: string; args: string[]; options: Record<string, unknown> }[] = [];
    let quit = 0;
    const opts = {
      updatesDir: dir,
      packaged: true,
      spawnImpl: fakeSpawn(calls),
      quit: () => {
        quit++;
      },
    };
    const winZip = installUpdate(zip, { ...opts, platform: 'win32' });
    expect(winZip.ok).toBe(false);
    expect(winZip.error).toContain('Windows installer (.exe)');
    const winRun = installUpdate(run, { ...opts, platform: 'win32' });
    expect(winRun.ok).toBe(false);
    expect(winRun.error).toContain('Windows installer (.exe)');
    const linuxExe = installUpdate(file, { ...opts, platform: 'linux' });
    expect(linuxExe.ok).toBe(false);
    expect(linuxExe.error).toContain('Linux installer (.run)');
    const macZip = installUpdate(zip, { ...opts, platform: 'darwin' });
    expect(macZip.ok).toBe(false);
    expect(macZip.error).toContain('macOS installer (.dmg)');
    expect(calls.length).toBe(0);
    expect(quit).toBe(0);
  });

  test.skipIf(process.platform === 'win32')(
    'the helper runs the installer, deletes the update file and starts the app again by itself',
    async () => {
      // Use a temporary HOME so the fake Linux install place is not the real one.
      const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'ms-relaunch-test-'));
      try {
        const updates = path.join(home, 'updates');
        await fsp.mkdir(updates, { recursive: true });
        const runFile = path.join(updates, 'MeshSlice-0.3.0-linux-x64.run');
        // Fake installer: writes the new app into ~/.local/share/MeshSlice/meshslice and ends.
        const target = path.join(home, '.local', 'share', 'MeshSlice', 'meshslice');
        const marker = path.join(home, 'relaunched.txt');
        await fsp.writeFile(
          runFile,
          [
            '#!/bin/sh',
            `mkdir -p "${path.dirname(target)}"`,
            `printf '#!/bin/sh\\necho started > "${marker}"\\n' > "${target}"`,
            `chmod +x "${target}"`,
            'exit 0',
          ].join('\n'),
        );
        // A pid that does not run: the helper starts the installer at once.
        const script = updateLauncherScript(999999, runFile, 'linux', path.join(home, 'missing-copy', 'meshslice'));
        const helper = path.join(home, 'helper.cjs');
        await fsp.writeFile(helper, script);
        const { spawnSync } = await import('node:child_process');
        spawnSync(process.execPath, [helper], { env: { ...process.env, HOME: home }, timeout: 15000 });
        // The helper waits up to 10 s for the new app file; the marker must show that the app started again.
        let started = '';
        for (let i = 0; i < 60 && !started; i++) {
          started = await fsp.readFile(marker, 'utf8').catch(() => '');
          if (!started) await new Promise((r) => setTimeout(r, 250));
        }
        expect(started.trim()).toBe('started');
        // The downloaded update file is removed after the installer ends.
        expect(
          await fsp.stat(runFile).then(
            () => true,
            () => false,
          ),
        ).toBe(false);
      } finally {
        await fsp.rm(home, { recursive: true, force: true });
      }
    },
    20000,
  );

  test.skipIf(process.platform === 'win32')(
    'the helper starts the app that ran the installer when the install place has no copy',
    async () => {
      const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'ms-relaunch-fallback-'));
      try {
        const updates = path.join(home, 'updates');
        await fsp.mkdir(updates, { recursive: true });
        const runFile = path.join(updates, 'MeshSlice-0.3.0-linux-x64.run');
        await fsp.writeFile(runFile, '#!/bin/sh\nexit 0\n');
        // A zip-style copy in another folder: no ~/.local/share/MeshSlice/meshslice exists.
        const copy = path.join(home, 'extracted', 'meshslice');
        const marker = path.join(home, 'copy-started.txt');
        await fsp.mkdir(path.dirname(copy), { recursive: true });
        await fsp.writeFile(copy, `#!/bin/sh\necho copy > "${marker}"\n`);
        await fsp.chmod(copy, 0o755);
        const script = updateLauncherScript(999999, runFile, 'linux', copy);
        const helper = path.join(home, 'helper.cjs');
        await fsp.writeFile(helper, script);
        const { spawnSync } = await import('node:child_process');
        spawnSync(process.execPath, [helper], { env: { ...process.env, HOME: home }, timeout: 15000 });
        let started = '';
        for (let i = 0; i < 60 && !started; i++) {
          started = await fsp.readFile(marker, 'utf8').catch(() => '');
          if (!started) await new Promise((r) => setTimeout(r, 250));
        }
        expect(started.trim()).toBe('copy');
        expect(
          await fsp.stat(runFile).then(
            () => true,
            () => false,
          ),
        ).toBe(false);
      } finally {
        await fsp.rm(home, { recursive: true, force: true });
      }
    },
    20000,
  );

  test.skipIf(process.platform === 'win32')(
    'a setup that fails or cannot start opens the old app again and leaves a note for it',
    async () => {
      const { spawnSync } = await import('node:child_process');
      for (const [platform, content, code] of [
        ['linux', '#!/bin/sh\nexit 3\n', 3],
        // Not a program for this system, so it cannot start.
        ['win32', 'nothing to run', null],
      ] as const) {
        const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'ms-update-fails-'));
        try {
          const updates = path.join(home, 'updates');
          await fsp.mkdir(updates, { recursive: true });
          const file = path.join(updates, 'MeshSlice-0.3.0-setup');
          await fsp.writeFile(file, content);
          const copy = path.join(home, 'meshslice');
          const marker = path.join(home, 'started.txt');
          await fsp.writeFile(copy, `#!/bin/sh\necho old > "${marker}"\n`);
          await fsp.chmod(copy, 0o755);
          const helper = path.join(home, 'helper.cjs');
          await fsp.writeFile(helper, updateLauncherScript(999999, file, platform, copy));
          spawnSync(process.execPath, [helper], { env: { ...process.env, HOME: home, LOCALAPPDATA: home }, timeout: 15000 });
          let started = '';
          for (let i = 0; i < 40 && !started; i++) {
            started = await fsp.readFile(marker, 'utf8').catch(() => '');
            if (!started) await new Promise((r) => setTimeout(r, 100));
          }
          expect(started.trim()).toBe('old');
          expect(await takeFailedUpdate(updates)).toEqual({ code });
          // It is told once.
          expect(await takeFailedUpdate(updates)).toBeNull();
        } finally {
          await fsp.rm(home, { recursive: true, force: true });
        }
      }
    },
    20000,
  );

  test.skipIf(process.platform === 'win32')(
    'the helper starts the new app without ELECTRON_RUN_AS_NODE so it opens as a window',
    async () => {
      const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'ms-relaunch-env-'));
      try {
        const updates = path.join(home, 'updates');
        await fsp.mkdir(updates, { recursive: true });
        const runFile = path.join(updates, 'MeshSlice-0.3.0-linux-x64.run');
        const target = path.join(home, '.local', 'share', 'MeshSlice', 'meshslice');
        const marker = path.join(home, 'env-started.txt');
        await fsp.writeFile(runFile, '#!/bin/sh\nexit 0\n');
        // The helper runs with ELECTRON_RUN_AS_NODE=1 (the app binary in Node mode).
        // The new app must not inherit it, or Electron starts as Node and closes at once.
        await fsp.mkdir(path.dirname(target), { recursive: true });
        await fsp.writeFile(target, `#!/bin/sh\nprintf '%s' "\${ELECTRON_RUN_AS_NODE-unset}" > "${marker}"\n`);
        await fsp.chmod(target, 0o755);
        const script = updateLauncherScript(999999, runFile, 'linux');
        const helper = path.join(home, 'helper.cjs');
        await fsp.writeFile(helper, script);
        const { spawnSync } = await import('node:child_process');
        spawnSync(process.execPath, [helper], {
          env: { ...process.env, HOME: home, ELECTRON_RUN_AS_NODE: '1' },
          timeout: 15000,
        });
        let started = '';
        for (let i = 0; i < 60 && !started; i++) {
          started = await fsp.readFile(marker, 'utf8').catch(() => '');
          if (!started) await new Promise((r) => setTimeout(r, 250));
        }
        expect(started.trim()).toBe('unset');
      } finally {
        await fsp.rm(home, { recursive: true, force: true });
      }
    },
    20000,
  );

  test('the macOS helper mounts the dmg, replaces the app bundle and opens the new app', async () => {
    if (process.platform === 'win32') return;
    const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'ms-mac-helper-'));
    try {
      const updates = path.join(home, 'updates');
      await fsp.mkdir(updates, { recursive: true });
      const dmgFile = path.join(updates, 'MeshSlice-0.3.0-mac-arm64.dmg');
      await fsp.writeFile(dmgFile, 'dmg');
      const target = path.join(home, 'Applications', 'MeshSlice Studio.app');
      await fsp.mkdir(path.join(target, 'Contents', 'MacOS'), { recursive: true });
      await fsp.writeFile(path.join(target, 'Contents', 'MacOS', 'version.txt'), 'old');
      const mount = path.join(home, 'fake-mount');
      const newApp = path.join(mount, 'MeshSlice Studio.app');
      await fsp.mkdir(path.join(newApp, 'Contents', 'MacOS'), { recursive: true });
      await fsp.writeFile(path.join(newApp, 'Contents', 'MacOS', 'version.txt'), 'new');
      const bin = path.join(home, 'bin');
      await fsp.mkdir(bin, { recursive: true });
      const fake = async (name: string, body: string) => {
        const p = path.join(bin, name);
        await fsp.writeFile(p, `#!/bin/sh\n${body}\n`);
        await fsp.chmod(p, 0o755);
      };
      await fake('hdiutil', 'if [ "$1" = "attach" ]; then printf \'/dev/disk9s1\\tApple_HFS\\t%s\\n\' "$FAKE_MOUNT"; exit 0; fi\nexit 0');
      await fake('ditto', 'rm -rf "$2"\ncp -R "$1" "$2"');
      await fake('open', 'printf \'%s\' "$1" > "$HOME/opened.txt"');
      await fake('osascript', 'exit 0');
      const script = updateLauncherScript(999999, dmgFile, 'darwin', target);
      const helper = path.join(home, 'helper.cjs');
      await fsp.writeFile(helper, script);
      const { spawnSync } = await import('node:child_process');
      spawnSync(process.execPath, [helper], {
        env: {
          ...process.env,
          HOME: home,
          FAKE_MOUNT: mount,
          PATH: `${bin}:${process.env.PATH ?? ''}`,
          ELECTRON_RUN_AS_NODE: '1',
        },
        timeout: 15000,
      });
      let opened = '';
      for (let i = 0; i < 60 && !opened; i++) {
        opened = await fsp.readFile(path.join(home, 'opened.txt'), 'utf8').catch(() => '');
        if (!opened) await new Promise((r) => setTimeout(r, 250));
      }
      expect(opened.trim()).toBe(target);
      expect(await fsp.readFile(path.join(target, 'Contents', 'MacOS', 'version.txt'), 'utf8')).toBe('new');
      expect(
        await fsp.stat(dmgFile).then(
          () => true,
          () => false,
        ),
      ).toBe(false);
      expect(
        await fsp.stat(`${target}.update-backup`).then(
          () => true,
          () => false,
        ),
      ).toBe(false);
    } finally {
      await fsp.rm(home, { recursive: true, force: true });
    }
  }, 20000);

  test('a dev copy, macOS on a disk image and bad paths do not start anything', () => {
    let spawned = 0;
    let quit = 0;
    const spawnImpl = (() => {
      spawned++;
      return { unref: () => undefined };
    }) as unknown as typeof import('node:child_process').spawn;
    const quitFn = () => {
      quit++;
    };
    const dev = installUpdate(file, { updatesDir: dir, packaged: false, platform: 'win32', spawnImpl, quit: quitFn });
    expect(dev.ok).toBe(false);
    expect(dev.error).toContain('only in a packaged build');
    expect(dev.error).toContain(file);

    const macExe = installUpdate(file, { updatesDir: dir, packaged: true, platform: 'darwin', spawnImpl, quit: quitFn });
    expect(macExe.ok).toBe(false);
    expect(macExe.error).toContain('macOS installer (.dmg)');
    const macVolume = installUpdate(dmg, {
      updatesDir: dir,
      packaged: true,
      platform: 'darwin',
      execPath: '/Volumes/MeshSlice Studio/MeshSlice Studio.app/Contents/MacOS/MeshSlice Studio',
      spawnImpl,
      quit: quitFn,
    });
    expect(macVolume.ok).toBe(false);
    expect(macVolume.error).toContain('Move MeshSlice Studio to Applications');

    const elsewhere = installUpdate(file, {
      updatesDir: path.join(dir, 'other'),
      packaged: true,
      platform: 'win32',
      spawnImpl,
      quit: quitFn,
    });
    expect(elsewhere.error).toContain('was not found');
    const missing = installUpdate(path.join(dir, 'missing.exe'), {
      updatesDir: dir,
      packaged: true,
      platform: 'win32',
      spawnImpl,
      quit: quitFn,
    });
    expect(missing.error).toContain('was not found');
    expect(spawned).toBe(0);
    expect(quit).toBe(0);

    const broken = installUpdate(file, {
      updatesDir: dir,
      packaged: true,
      platform: 'win32',
      spawnImpl: (() => {
        throw new Error('no exec');
      }) as unknown as typeof import('node:child_process').spawn,
      quit: quitFn,
    });
    expect(broken.error).toContain('no exec');
    expect(quit).toBe(0);
  });
});

describe('release manifest', () => {
  test('picks the installers first, hashes the files and keeps relative links', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ms-manifest-test-'));
    try {
      await fsp.writeFile(path.join(dir, 'MeshSlice-0.3.0-win-x64.zip'), 'zip-win');
      await fsp.writeFile(path.join(dir, 'MeshSlice-0.3.0-win-x64-setup.exe'), 'setup-win');
      await fsp.writeFile(path.join(dir, 'MeshSlice-0.3.0-linux-x64.tar.gz'), 'tar-linux');
      await fsp.writeFile(path.join(dir, 'MeshSlice-0.3.0-linux-x64.run'), 'run-linux');
      const when = new Date('2026-12-23T10:00:00.000Z');
      const m = await buildReleaseManifest('0.3.0', dir, 'Notes here', when);
      expect(m.version).toBe('0.3.0');
      expect(m.notes).toBe('Notes here');
      expect(m.publishedAt).toBe('2026-12-23T10:00:00.000Z');
      expect(Object.keys(m.assets).sort()).toEqual(['linux-x64', 'win-x64']);
      expect(m.assets['win-x64']).toEqual({
        url: './MeshSlice-0.3.0-win-x64-setup.exe',
        sha256: sha('setup-win'),
        size: 9,
      });
      expect(m.assets['linux-x64']).toEqual({
        url: './MeshSlice-0.3.0-linux-x64.run',
        sha256: sha('run-linux'),
        size: 9,
      });
      const empty = await fsp.mkdtemp(path.join(os.tmpdir(), 'ms-manifest-empty-'));
      try {
        const none = await buildReleaseManifest('0.3.0', empty);
        expect(none.assets).toEqual({});
        expect(none.notes).toBe('');
      } finally {
        await fsp.rm(empty, { recursive: true, force: true });
      }
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('update check guard', () => {
  test('a check on the old feed cannot store its result after a confirmed feed change', async () => {
    const guard = new UpdateCheckGuard();
    let checked: string | null = null;
    // Mimic the main-process handler: start a check, wait for the reply, store only while current.
    const runCheck = async (token: number, feed: string) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      const res = `update from ${feed}`;
      if (guard.isCurrent(token)) checked = res;
      return res;
    };

    // 1. A check starts on the old feed.
    const oldToken = guard.start();
    const pending = runCheck(oldToken, 'https://old.example/latest.json');
    // 2. The user confirms a new feed address while the reply is still on its way.
    guard.changed();
    checked = null;
    await pending;
    expect(checked).toBeNull();

    // 3. A check started after the feed change keeps its result.
    const newToken = guard.start();
    await runCheck(newToken, 'https://new.example/latest.json');
    expect(checked).toBe('update from https://new.example/latest.json');

    // 4. A newer check makes an older check stale.
    const first = guard.start();
    const second = guard.start();
    expect(guard.isCurrent(first)).toBe(false);
    expect(guard.isCurrent(second)).toBe(true);
  });
});

describe('store update actions', () => {
  let checkResult: UpdateCheckResult;
  let downloadResult: UpdateDownloadResult;
  let installResult: UpdateInstallResult;
  const calls: string[] = [];
  let progressCb: ((p: UpdateProgress) => void) | null = null;
  let confirmResult = false;
  let confirmCalls = 0;
  const stopAnswers = answerQuestions((q) => {
    confirmCalls++;
    calls.push(`confirm:${q.action}`);
    return confirmResult;
  });
  afterAll(stopAnswers);

  beforeEach(() => {
    calls.length = 0;
    checkResult = {
      ok: true,
      currentVersion: '0.2.0',
      latestVersion: '0.3.0',
      updateAvailable: true,
      notes: 'Faster slicing.',
      asset: { url: 'http://127.0.0.1:8780/MeshSlice-0.3.0-win-x64-setup.exe', sha256: 'a'.repeat(64), size: 1000 },
      platform: 'win-x64',
    };
    downloadResult = { ok: true, filePath: '/data/updates/MeshSlice-0.3.0-win-x64-setup.exe', version: '0.3.0' };
    installResult = { ok: true };
    progressCb = null;
    confirmResult = false;
    confirmCalls = 0;
    Object.defineProperty(globalThis, 'window', {
      value: {
        api: {
          updateFeedSet: async (url: string) => {
            calls.push(`feed:${url}`);
            return { ok: true, url };
          },
          updateCheck: async () => {
            calls.push('check');
            return checkResult;
          },
          updateDownload: async () => {
            calls.push('download');
            progressCb?.({ received: 500, total: 1000 });
            return downloadResult;
          },
          updateInstall: async () => {
            calls.push('install');
            return installResult;
          },
          onUpdateProgress: (cb: (p: UpdateProgress) => void) => {
            progressCb = cb;
            return () => undefined;
          },
          setDirty: () => {},
          onSlicerProgress: () => () => {},
        },
      },
      configurable: true,
      writable: true,
    });
    useStore.setState({
      objects: [],
      selectedIds: [],
      settings: { ...DEFAULT_SETTINGS },
      busy: false,
      notice: null,
      updateFeedUrl: 'http://127.0.0.1:8780/latest.json',
      updateAutoCheck: true,
      updateInfo: null,
      updateChecking: false,
      updateDownloading: false,
      updateProgress: null,
      downloadedUpdate: null,
      updateInstallMessage: '',
      updatePrompt: null,
      dirty: false,
    });
  });

  test('a check reports a newer version and shows one notice', async () => {
    await useStore.getState().checkForUpdate(false);
    expect(calls).toEqual(['feed:http://127.0.0.1:8780/latest.json', 'check']);
    const st = useStore.getState();
    expect(st.updateInfo?.latestVersion).toBe('0.3.0');
    expect(st.updateChecking).toBe(false);
    expect(st.notice?.kind).toBe('info');
    expect(st.notice?.text).toContain('MeshSlice Studio 0.3.0 is available');
  });

  test('the start check is silent when up to date or the feed is down', async () => {
    checkResult = { ok: true, currentVersion: '0.2.0', latestVersion: '0.2.0', updateAvailable: false };
    await useStore.getState().checkForUpdate(true);
    expect(useStore.getState().notice).toBeNull();
    checkResult = { ok: false, currentVersion: '0.2.0', error: 'Could not reach the update feed.' };
    await useStore.getState().checkForUpdate(true);
    expect(useStore.getState().notice).toBeNull();
    expect(useStore.getState().updateInfo?.error).toContain('Could not reach');
    // A manual check shows the error in a notice.
    await useStore.getState().checkForUpdate(false);
    expect(useStore.getState().notice?.kind).toBe('error');
    expect(useStore.getState().notice?.text).toContain('Could not reach');
  });

  test('the start check offers to install a newer version and can be dismissed', async () => {
    await useStore.getState().checkForUpdate(true);
    expect(useStore.getState().notice).toBeNull();
    expect(useStore.getState().updatePrompt).toEqual({ version: '0.3.0', currentVersion: '0.2.0' });
    useStore.getState().dismissUpdatePrompt();
    expect(useStore.getState().updatePrompt).toBeNull();
    // A manual check keeps the notice and does not open the prompt.
    await useStore.getState().checkForUpdate(false);
    expect(useStore.getState().updatePrompt).toBeNull();
    expect(useStore.getState().notice?.text).toContain('MeshSlice Studio 0.3.0 is available');
  });

  test('at start, a version for other copies first is not offered, but a check by hand shows it', async () => {
    checkResult = { ...checkResult, early: true };
    await useStore.getState().checkForUpdate(true);
    expect(useStore.getState().updatePrompt).toBeNull();
    expect(useStore.getState().notice).toBeNull();
    await useStore.getState().checkForUpdate(false);
    expect(useStore.getState().notice?.text).toContain('MeshSlice Studio 0.3.0 is available');
  });

  test('download stores the checked file and install starts it', async () => {
    await useStore.getState().checkForUpdate(false);
    await useStore.getState().downloadUpdate();
    expect(calls[2]).toBe('download');
    let st = useStore.getState();
    expect(st.downloadedUpdate).toEqual({
      filePath: '/data/updates/MeshSlice-0.3.0-win-x64-setup.exe',
      version: '0.3.0',
    });
    expect(st.updateDownloading).toBe(false);
    progressCb?.({ received: 750, total: 1000 });
    expect(useStore.getState().updateProgress).toBeNull();

    await useStore.getState().installDownloadedUpdate();
    expect(calls[3]).toBe('install');
    st = useStore.getState();
    expect(st.notice?.text).toContain('Installing MeshSlice Studio 0.3.0');
    expect(st.updateInstallMessage).toBe('');
  });

  test('download and install errors show as notices; no asset means no download', async () => {
    await useStore.getState().checkForUpdate(false);
    downloadResult = { ok: false, error: 'The downloaded update failed its SHA-256 check.' };
    await useStore.getState().downloadUpdate();
    expect(useStore.getState().notice?.kind).toBe('error');
    expect(useStore.getState().downloadedUpdate).toBeNull();

    downloadResult = { ok: true, filePath: '/data/updates/x.exe', version: '0.3.0' };
    await useStore.getState().downloadUpdate();
    installResult = { ok: false, error: 'MeshSlice Studio can install an update by itself only in a packaged build.' };
    await useStore.getState().installDownloadedUpdate();
    expect(useStore.getState().updateInstallMessage).toContain('packaged build');
    expect(useStore.getState().notice?.kind).toBe('error');

    const before = calls.length;
    checkResult = { ok: true, currentVersion: '0.2.0', latestVersion: '0.4.0', updateAvailable: true, asset: null };
    await useStore.getState().checkForUpdate(false);
    await useStore.getState().downloadUpdate();
    expect(calls.length).toBe(before + 2);
  });

  test('a feed address the user does not confirm stops the check; a canceled install is not an error', async () => {
    Object.defineProperty(globalThis, 'window', {
      value: {
        api: {
          updateFeedSet: async (url: string) => {
            calls.push(`feed:${url}`);
            return { ok: false, error: 'The update feed address was not changed.' };
          },
          updateCheck: async () => {
            calls.push('check');
            return checkResult;
          },
          onUpdateProgress: () => () => {},
          onSlicerProgress: () => () => {},
          setDirty: () => {},
        },
      },
      configurable: true,
      writable: true,
    });
    await useStore.getState().checkForUpdate(false);
    expect(calls).toEqual(['feed:http://127.0.0.1:8780/latest.json']);
    expect(useStore.getState().updateChecking).toBe(false);
    expect(useStore.getState().notice?.kind).toBe('error');
    expect(useStore.getState().notice?.text).toContain('was not changed');

    downloadResult = { ok: true, filePath: '/data/updates/x.exe', version: '0.3.0' };
    installResult = { ok: false, canceled: true, error: 'The update install was canceled.' };
    await useStore.getState().downloadUpdate();
    useStore.setState({ notice: null });
    await useStore.getState().installDownloadedUpdate();
    expect(useStore.getState().notice).toBeNull();
    expect(useStore.getState().updateInstallMessage).toBe('');
  });

  test('install asks before it closes MeshSlice Studio with unsaved changes', async () => {
    await useStore.getState().checkForUpdate(false);
    await useStore.getState().downloadUpdate();
    useStore.setState({ dirty: true, notice: null });
    calls.length = 0;
    confirmResult = false;
    await useStore.getState().installDownloadedUpdate();
    expect(calls.includes('install')).toBe(false);
    expect(calls[0]).toContain('confirm:Install without saving');
    expect(useStore.getState().notice).toBeNull();
    confirmResult = true;
    await useStore.getState().installDownloadedUpdate();
    expect(calls.includes('install')).toBe(true);
    expect(useStore.getState().notice?.text).toContain('Installing MeshSlice Studio 0.3.0');
    expect(confirmCalls).toBe(2);
  });

  test('a new feed address clears old results; the address is kept between starts', () => {
    useStore.setState({ updateInfo: checkResult, downloadedUpdate: { filePath: '/x', version: '0.3.0' } });
    useStore.getState().setUpdateFeedUrl('  https://updates.example.com/latest.json  ');
    expect(useStore.getState().updateInfo).toBeNull();
    expect(useStore.getState().downloadedUpdate).toBeNull();
    expect(useStore.getState().updateFeedUrl).toBe('  https://updates.example.com/latest.json  ');
    useStore.getState().setUpdateAutoCheck(false);
    expect(useStore.getState().updateAutoCheck).toBe(false);
  });
});
