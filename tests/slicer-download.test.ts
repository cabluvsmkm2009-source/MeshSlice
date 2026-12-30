import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectExternalSlicers, isOwnedAppRun, runExternalSlicer } from '../electron/external-slicer';
import {
  downloadSlicer,
  fetchRelease,
  installedSlicerPath,
  slicerDownloadInfo,
  slicerInstallDir,
  slicerRelease,
} from '../electron/slicer-download';
import { DEFAULT_SETTINGS, type ExternalEngine } from '../src/core/types';
import type { ExternalSliceRequest, SlicerDownloadProgress } from '../src/shared/api';
import { engineForPath, slicerBusyText, slicerPercent } from '../src/shared/slicer';
import { useStore } from '../src/renderer/store';

let tmp = '';
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'meshslice-slicer-test-'));
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function touch(file: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '');
  return file;
}

describe('slicer download table', () => {
  test('each supported system has official downloads with a pinned size and hash', () => {
    const cases: [NodeJS.Platform, string][] = [
      ['darwin', 'arm64'],
      ['darwin', 'x64'],
      ['win32', 'x64'],
      ['linux', 'x64'],
    ];
    for (const [platform, arch] of cases) {
      for (const engine of ['orca', 'prusaslicer'] as ExternalEngine[]) {
        const r = slicerRelease(engine, platform, arch);
        expect(r).not.toBeNull();
        expect(r!.engine).toBe(engine);
        expect(r!.url.startsWith('https://github.com/')).toBe(true);
        expect(r!.size).toBeGreaterThan(50_000_000);
        expect(r!.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(r!.version.length).toBeGreaterThan(0);
      }
    }
  });

  test('unsupported systems get no download entry', () => {
    expect(slicerRelease('orca', 'linux', 'arm64')).toBeNull();
    expect(slicerRelease('orca', 'freebsd', 'x64')).toBeNull();
    expect(slicerDownloadInfo(undefined, 'linux', 'arm64').every((d) => !d.available)).toBe(true);
    const info = slicerDownloadInfo(undefined, 'win32', 'x64');
    expect(info.find((d) => d.engine === 'orca')?.available).toBe(true);
    expect(info.find((d) => d.engine === 'orca')?.version).toBe('2.5.4');
    expect(info.find((d) => d.engine === 'orca')?.sizeBytes).toBeGreaterThan(50_000_000);
    expect(info.find((d) => d.engine === 'orca')?.installed).toBe(false);
  });

  test('an installed download reports an error on unsupported systems', async () => {
    const res = await downloadSlicer('orca', { userDataDir: path.join(tmp, 'none'), platform: 'linux', arch: 'arm64' });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('OrcaSlicer');
    expect(res.error).toContain('no automatic download');
  });

  test('a downloaded slicer is used again without a new download', async () => {
    const data = path.join(tmp, 'again');
    const exe = touch(path.join(slicerInstallDir(data, 'prusaslicer'), 'PrusaSlicer.app/Contents/MacOS/PrusaSlicer'));
    const res = await downloadSlicer('prusaslicer', { userDataDir: data, platform: 'darwin', arch: 'arm64' });
    expect(res.ok).toBe(true);
    expect(res.slicer).toEqual({ engine: 'prusaslicer', label: 'PrusaSlicer', path: exe });
  });
});

describe('downloaded slicer lookup', () => {
  test('macOS apps', () => {
    const data = path.join(tmp, 'mac');
    expect(installedSlicerPath(data, 'orca', 'darwin', 'arm64')).toBeNull();
    const orca = touch(path.join(slicerInstallDir(data, 'orca'), 'OrcaSlicer.app/Contents/MacOS/OrcaSlicer'));
    const prusa = touch(path.join(slicerInstallDir(data, 'prusaslicer'), 'PrusaSlicer.app/Contents/MacOS/PrusaSlicer'));
    expect(installedSlicerPath(data, 'orca', 'darwin', 'arm64')).toBe(orca);
    expect(installedSlicerPath(data, 'orca', 'darwin', 'x64')).toBe(orca);
    expect(installedSlicerPath(data, 'prusaslicer', 'darwin', 'arm64')).toBe(prusa);
    expect(installedSlicerPath(data, 'orca', 'win32', 'x64')).toBeNull();
    const info = slicerDownloadInfo(data, 'darwin', 'arm64');
    expect(info.find((d) => d.engine === 'orca')?.installed).toBe(true);
    expect(info.find((d) => d.engine === 'prusaslicer')?.installed).toBe(true);
    expect(slicerDownloadInfo(path.join(data, 'other'), 'darwin', 'arm64').some((d) => d.installed)).toBe(false);
  });

  test('Windows programs', () => {
    const data = path.join(tmp, 'win');
    const orca = touch(path.join(slicerInstallDir(data, 'orca'), 'orca-slicer.exe'));
    const prusa = touch(path.join(slicerInstallDir(data, 'prusaslicer'), 'PrusaSlicer-2.9.6/prusa-slicer-console.exe'));
    expect(installedSlicerPath(data, 'orca', 'win32', 'x64')).toBe(orca);
    expect(installedSlicerPath(data, 'prusaslicer', 'win32', 'x64')).toBe(prusa);
  });

  test('Linux AppImage extract', () => {
    const data = path.join(tmp, 'linux');
    // AppRun is preferred, the real binary is the fallback.
    const bin = touch(path.join(slicerInstallDir(data, 'prusaslicer'), 'squashfs-root/usr/bin/prusa-slicer'));
    expect(installedSlicerPath(data, 'prusaslicer', 'linux', 'x64')).toBe(bin);
    const appRun = touch(path.join(slicerInstallDir(data, 'orca'), 'squashfs-root/AppRun'));
    expect(installedSlicerPath(data, 'orca', 'linux', 'x64')).toBe(appRun);
    expect(installedSlicerPath(data, 'orca', 'linux', 'arm64')).toBeNull();
  });

  test('detection lists the downloaded copies', () => {
    const data = path.join(tmp, 'detect');
    const orca = touch(path.join(slicerInstallDir(data, 'orca'), 'orca-slicer.exe'));
    const prusa = touch(path.join(slicerInstallDir(data, 'prusaslicer'), 'PrusaSlicer-2.9.6/prusa-slicer-console.exe'));
    const found = detectExternalSlicers(data, 'win32', 'x64');
    expect(found.find((f) => f.engine === 'orca')?.path).toBe(orca);
    expect(found.find((f) => f.engine === 'prusaslicer')?.path).toBe(prusa);
    expect(found.find((f) => f.engine === 'orca')?.label).toBe('OrcaSlicer');
    expect(found.find((f) => f.engine === 'prusaslicer')?.label).toBe('PrusaSlicer');
  });
});

/** Run fn with a fake window.api, the way the renderer sees it. */
async function withRendererApi<T>(api: Record<string, unknown>, fn: () => Promise<T>): Promise<T> {
  const g = globalThis as Record<string, unknown>;
  const prev = Object.getOwnPropertyDescriptor(g, 'window');
  Object.defineProperty(g, 'window', { value: { api }, configurable: true, writable: true });
  try {
    return await fn();
  } finally {
    if (prev) Object.defineProperty(g, 'window', prev);
    else delete g.window;
  }
}

const CLEAN = {
  busy: false,
  busyText: '',
  settings: { ...DEFAULT_SETTINGS, engine: 'builtin' },
  detectedSlicers: [],
  slicerDownloads: [],
  slicerProgress: null,
  notice: null,
  past: [],
  future: [],
};

describe('downloadSlicer store action', () => {
  test('a finished download sets the engine and the program path', async () => {
    const slicer = { engine: 'orca' as const, label: 'OrcaSlicer', path: '/data/slicers/orca/OrcaSlicer' };
    const prusa = { engine: 'prusaslicer' as const, label: 'PrusaSlicer', path: '/data/slicers/prusaslicer/PrusaSlicer' };
    await withRendererApi({ downloadSlicer: async () => ({ ok: true, slicer }), detectSlicers: async () => [slicer, prusa] }, async () => {
      useStore.setState({ ...CLEAN });
      const running = useStore.getState().downloadSlicer('orca');
      expect(useStore.getState().busy).toBe(true);
      expect(useStore.getState().busyText).toContain('Downloading OrcaSlicer');
      await running;
      const st = useStore.getState();
      expect(st.busy).toBe(false);
      expect(st.busyText).toBe('');
      expect(st.slicerProgress).toBeNull();
      expect(st.settings.engine).toBe('orca');
      expect(st.settings.externalPath).toBe('/data/slicers/orca/OrcaSlicer');
      // The full list is refreshed, so both programs show as chips.
      expect(st.detectedSlicers).toEqual([slicer, prusa]);
      expect(st.notice?.kind).toBe('info');
      expect(st.notice?.text).toContain('OrcaSlicer is ready');
      useStore.setState({ ...CLEAN });
    });
  });

  test('the finished download is listed even when detection fails', async () => {
    const slicer = { engine: 'orca' as const, label: 'OrcaSlicer', path: '/data/slicers/orca/OrcaSlicer' };
    await withRendererApi({ downloadSlicer: async () => ({ ok: true, slicer }) }, async () => {
      useStore.setState({ ...CLEAN });
      await useStore.getState().downloadSlicer('orca');
      expect(useStore.getState().detectedSlicers).toEqual([slicer]);
      useStore.setState({ ...CLEAN });
    });
  });

  test('a failed download shows the error and keeps the engine', async () => {
    await withRendererApi({ downloadSlicer: async () => ({ ok: false, error: 'No internet.' }) }, async () => {
      useStore.setState({ ...CLEAN });
      await useStore.getState().downloadSlicer('prusaslicer');
      const st = useStore.getState();
      expect(st.busy).toBe(false);
      expect(st.slicerProgress).toBeNull();
      expect(st.settings.engine).toBe('builtin');
      expect(st.settings.externalPath).toBe('');
      expect(st.notice).toEqual({ kind: 'error', text: 'No internet.' });
      useStore.setState({ ...CLEAN });
    });
  });

  test('the download list and found apps are loaded from the main process', async () => {
    const list = [{ engine: 'orca' as const, available: true, version: '2.5.4', sizeBytes: 100, installed: true }];
    const prusa = { engine: 'prusaslicer' as const, label: 'PrusaSlicer', path: '/data/slicers/prusaslicer/PrusaSlicer' };
    await withRendererApi({ slicerDownloads: async () => list, detectSlicers: async () => [prusa] }, async () => {
      useStore.setState({ ...CLEAN, settings: { ...DEFAULT_SETTINGS, engine: 'prusaslicer' } });
      await useStore.getState().loadSlicerDownloads();
      expect(useStore.getState().slicerDownloads).toEqual(list);
      expect(useStore.getState().detectedSlicers).toEqual([prusa]);
      // An empty path is filled with the found program of the chosen engine.
      expect(useStore.getState().settings.externalPath).toBe(prusa.path);
      useStore.setState({ ...CLEAN });
    });
  });

  test('choosing an engine picks a program path for that engine', () => {
    const orca = { engine: 'orca' as const, label: 'OrcaSlicer', path: '/data/slicers/orca/OrcaSlicer.app/Contents/MacOS/OrcaSlicer' };
    const prusa = {
      engine: 'prusaslicer' as const,
      label: 'PrusaSlicer',
      path: '/data/slicers/prusaslicer/PrusaSlicer.app/Contents/MacOS/PrusaSlicer',
    };
    const st = () => useStore.getState();
    useStore.setState({ ...CLEAN, detectedSlicers: [orca, prusa] });
    st().selectEngine('orca');
    expect(st().settings.engine).toBe('orca');
    expect(st().settings.externalPath).toBe(orca.path);
    st().selectEngine('prusaslicer');
    expect(st().settings.engine).toBe('prusaslicer');
    expect(st().settings.externalPath).toBe(prusa.path);
    // Built-in keeps the path for the next switch back.
    st().selectEngine('builtin');
    expect(st().settings.engine).toBe('builtin');
    expect(st().settings.externalPath).toBe(prusa.path);
    // No matching program found: the other engine's path is not kept.
    useStore.setState({ ...CLEAN, detectedSlicers: [], settings: { ...DEFAULT_SETTINGS, engine: 'orca', externalPath: orca.path } });
    st().selectEngine('prusaslicer');
    expect(st().settings.engine).toBe('prusaslicer');
    expect(st().settings.externalPath).toBe('');
    // A typed path that already belongs to the engine is kept.
    useStore.setState({
      ...CLEAN,
      detectedSlicers: [],
      settings: { ...DEFAULT_SETTINGS, engine: 'builtin', externalPath: '/opt/my/orca-slicer' },
    });
    st().selectEngine('orca');
    expect(st().settings.externalPath).toBe('/opt/my/orca-slicer');
    useStore.setState({ ...CLEAN });
  });
});

describe('slicer progress and paths', () => {
  test('program paths are matched to their engine', () => {
    expect(engineForPath('')).toBeNull();
    expect(engineForPath('/usr/bin/unknown')).toBeNull();
    expect(engineForPath('/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer')).toBe('orca');
    expect(engineForPath('C:\\Program Files\\Prusa3D\\PrusaSlicer\\prusa-slicer.exe')).toBe('prusaslicer');
    expect(engineForPath('/data/slicers/prusaslicer/PrusaSlicer.app/Contents/MacOS/PrusaSlicer')).toBe('prusaslicer');
    expect(engineForPath('/data/slicers/orca/squashfs-root/AppRun')).toBe('orca');
    expect(engineForPath('/data/slicers/prusaslicer/squashfs-root/AppRun')).toBe('prusaslicer');
    // A path with a slicer word in a folder name is not a slicer program.
    expect(engineForPath('/tmp/orca-evil')).toBeNull();
    expect(engineForPath('/usr/bin/sh')).toBeNull();
    expect(engineForPath('/tmp/slicers/orca/run.sh')).toBeNull();
    expect(engineForPath('/opt/not-orca/AppRun')).toBeNull();
  });

  test('progress text shows the percentage and the unpack step', () => {
    expect(slicerPercent({ received: 50, total: 200 })).toBe(25);
    expect(slicerPercent({ received: 50, total: 0 })).toBe(0);
    expect(slicerPercent({ received: 999, total: 100 })).toBe(100);
    expect(slicerBusyText({ engine: 'orca', phase: 'download', received: 180, total: 360 })).toBe('Downloading OrcaSlicer\u2026 50%');
    expect(slicerBusyText({ engine: 'prusaslicer', phase: 'unpack', received: 1, total: 1 })).toBe('Unpacking PrusaSlicer\u2026');
  });
});

describe('slicer download check', () => {
  test('size and hash are checked before an archive is used', async () => {
    const dir = path.join(tmp, 'fetch');
    fs.mkdirSync(dir, { recursive: true });
    const bytes = new TextEncoder().encode('official archive bytes');
    const base = {
      ...slicerRelease('orca', 'darwin', 'arm64')!,
      url: 'https://example.test/archive.bin',
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
    const events: SlicerDownloadProgress[] = [];
    const okFile = path.join(dir, 'ok.bin');
    await fetchRelease(
      base,
      okFile,
      (p) => events.push(p),
      async () => new Response(bytes),
    );
    expect(new Uint8Array(fs.readFileSync(okFile))).toEqual(bytes);
    expect(events.length).toBeGreaterThan(0);
    expect(events[events.length - 1].received).toBe(bytes.length);
    expect(events[events.length - 1].total).toBe(bytes.length);

    const file = (name: string) => path.join(dir, name);
    await expect(
      fetchRelease(
        { ...base, size: bytes.length + 10 },
        file('size.bin'),
        () => undefined,
        async () => new Response(bytes),
      ),
    ).rejects.toThrow('incomplete');
    await expect(
      fetchRelease(
        { ...base, sha256: '0'.repeat(64) },
        file('hash.bin'),
        () => undefined,
        async () => new Response(bytes),
      ),
    ).rejects.toThrow('expected official file');
    await expect(
      fetchRelease(
        base,
        file('status.bin'),
        () => undefined,
        async () => new Response('nope', { status: 404 }),
      ),
    ).rejects.toThrow('status 404');
    await expect(
      fetchRelease(
        base,
        file('net.bin'),
        () => undefined,
        async () => {
          throw new Error('offline');
        },
      ),
    ).rejects.toThrow('Could not reach GitHub');
  });
});

describe('AppRun program check', () => {
  test('an AppRun file runs only from the slicer folder MeshSlice installed it in', async () => {
    const data = path.join(tmp, 'apprun-data');
    const own = path.join(data, 'slicers', 'orca', 'squashfs-root', 'AppRun');
    touch(own);
    expect(installedSlicerPath(data, 'orca', 'linux', 'x64')).toBe(own);
    // The copy in MeshSlice's own slicer folder is accepted on Linux.
    expect(isOwnedAppRun(own, 'orca', data, 'linux', 'x64')).toBe(true);
    // Another engine folder, a missing data folder and another path are refused.
    expect(isOwnedAppRun(own, 'prusaslicer', data, 'linux', 'x64')).toBe(false);
    expect(isOwnedAppRun(own, 'orca', undefined, 'linux', 'x64')).toBe(false);
    expect(isOwnedAppRun(path.join(data, 'slicers', 'prusaslicer', 'squashfs-root', 'AppRun'), 'orca', data, 'linux', 'x64')).toBe(false);
    const foreign = path.join(tmp, 'apprun-other', 'slicers', 'orca', 'squashfs-root', 'AppRun');
    expect(isOwnedAppRun(foreign, 'orca', data, 'linux', 'x64')).toBe(false);
    // A backslash in the file name cannot hide AppRun from the check.
    const hidden = path.join(tmp, 'apprun-hidden', 'slicers', 'orca', 'foo\\AppRun');
    expect(isOwnedAppRun(hidden, 'orca', data, 'linux', 'x64')).toBe(false);

    const req = (p: string): ExternalSliceRequest => ({
      engine: 'orca',
      path: p,
      objects: [],
      blockers: [],
      settings: { ...DEFAULT_SETTINGS, engine: 'builtin' },
    });
    const foreignFile = touch(foreign);
    const hiddenFile = touch(hidden);
    const goodFile = touch(path.join(tmp, 'apprun-bin', 'orca-slicer'));

    // The real slicer call refuses a foreign AppRun before it starts anything.
    const foreignRes = await runExternalSlicer(req(foreignFile), data);
    expect(foreignRes.ok).toBe(false);
    expect(foreignRes.error).toContain('not the slicer MeshSlice Studio installed');
    const hiddenRes = await runExternalSlicer(req(hiddenFile), data);
    expect(hiddenRes.ok).toBe(false);
    expect(hiddenRes.error).toContain('not the slicer MeshSlice Studio installed');
    const noData = await runExternalSlicer(req(foreignFile));
    expect(noData.ok).toBe(false);
    expect(noData.error).toContain('not the slicer MeshSlice Studio installed');
    // A normal slicer program name passes the program checks and stops at the empty plate.
    const good = await runExternalSlicer(req(goodFile), data);
    expect(good.ok).toBe(false);
    expect(good.error).toContain('Nothing to slice');
  });
});
