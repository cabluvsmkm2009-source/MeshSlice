// Download OrcaSlicer and PrusaSlicer from their official GitHub releases into
// the MeshSlice data folder, so they do not have to be installed by hand.
// Runs in the Electron main process. No Electron import: the functions are
// plain Node and can be tested on their own.
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, type Dirent } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ExternalEngine } from '../src/core/types';
import type { SlicerDownloadInfo, SlicerDownloadProgress, SlicerDownloadResult } from '../src/shared/api';
import { SLICER_NAMES } from '../src/shared/slicer';

type ArchiveKind = 'dmg' | 'zip' | 'appimage';

export interface SlicerRelease {
  engine: ExternalEngine;
  version: string;
  url: string;
  file: string;
  /** Expected size in bytes. */
  size: number;
  /** SHA-256 of the official file, checked after the download. */
  sha256: string;
  kind: ArchiveKind;
}

/**
 * Pinned official releases. PrusaSlicer 2.9.8 is the current stable release
 * (3.0 is beta and is not pinned; set its path in Slicer settings to use it).
 * PrusaSlicer 2.9.x has no standalone Linux build (only Flatpak), so Linux
 * gets PrusaSlicer 2.8.1, the last release with a Linux AppImage. Windows and
 * Linux downloads are not run in the macOS test environment.
 */
const RELEASES: Record<string, Partial<Record<ExternalEngine, SlicerRelease>>> = {
  darwin: {
    orca: {
      engine: 'orca',
      version: '2.5.4',
      url: 'https://github.com/OrcaSlicer/OrcaSlicer/releases/download/v2.5.4/OrcaSlicer_Mac_universal_V2.5.4.dmg',
      file: 'OrcaSlicer-2.5.4.dmg',
      size: 359720947,
      sha256: 'f66f3cc9879bdbc829a813a7e7890c62b163a28606b17742aa93426630cc7c64',
      kind: 'dmg',
    },
    prusaslicer: {
      engine: 'prusaslicer',
      version: '2.9.8',
      url: 'https://github.com/prusa3d/PrusaSlicer/releases/download/version_2.9.8/PrusaSlicer-2.9.8.dmg',
      file: 'PrusaSlicer-2.9.8.dmg',
      size: 153916373,
      sha256: '5197755e24f3f11d354b8920b95dbaed20049ad4cea70656d2a7f7e98171a2c3',
      kind: 'dmg',
    },
  },
  'win32-x64': {
    orca: {
      engine: 'orca',
      version: '2.5.4',
      url: 'https://github.com/OrcaSlicer/OrcaSlicer/releases/download/v2.5.4/OrcaSlicer_Windows_V2.5.4_x64_portable.zip',
      file: 'OrcaSlicer-2.5.4-win64.zip',
      size: 202134508,
      sha256: '8378dc73f1915dd7bb7dae8fcb6c660e6e8aa875e47cdc4ba5340d344bebcf2d',
      kind: 'zip',
    },
    prusaslicer: {
      engine: 'prusaslicer',
      version: '2.9.8',
      url: 'https://github.com/prusa3d/PrusaSlicer/releases/download/version_2.9.8/PrusaSlicer-2.9.8.zip',
      file: 'PrusaSlicer-2.9.8-win64.zip',
      size: 106606548,
      sha256: '225b91c988d06b0d6a41baf3bbe213dd6c0b6d4d3513f2f693d564207d080246',
      kind: 'zip',
    },
  },
  'linux-x64': {
    orca: {
      engine: 'orca',
      version: '2.5.4',
      url: 'https://github.com/OrcaSlicer/OrcaSlicer/releases/download/v2.5.4/OrcaSlicer_Linux_AppImage_Ubuntu2404_V2.5.4.AppImage',
      file: 'OrcaSlicer-2.5.4.AppImage',
      size: 201214456,
      sha256: 'aea86c5739040cec064a9e39b60ed3ac2eaa9e8955d2f5a72a2dc021cb91f594',
      kind: 'appimage',
    },
    prusaslicer: {
      engine: 'prusaslicer',
      version: '2.8.1',
      url: 'https://github.com/prusa3d/PrusaSlicer/releases/download/version_2.8.1/PrusaSlicer-2.8.1%2Blinux-x64-older-distros-GTK3-202409181354.AppImage',
      file: 'PrusaSlicer-2.8.1.AppImage',
      size: 94549184,
      sha256: 'cd5999ee476d8e1a19278af89a25c0b2cd9c66acb10422ae79ca2a181c55cffa',
      kind: 'appimage',
    },
  },
};

/** Program file paths inside the install folder, first match wins. */
const EXE_PATHS: Record<string, Partial<Record<ExternalEngine, string[]>>> = {
  darwin: {
    orca: ['OrcaSlicer.app/Contents/MacOS/OrcaSlicer'],
    prusaslicer: ['PrusaSlicer.app/Contents/MacOS/PrusaSlicer'],
  },
  'win32-x64': {
    orca: ['orca-slicer.exe'],
    prusaslicer: [
      'PrusaSlicer-2.9.8/prusa-slicer-console.exe',
      'PrusaSlicer-2.9.8/prusa-slicer.exe',
      'PrusaSlicer-2.9.6/prusa-slicer-console.exe',
      'prusa-slicer-console.exe',
      'PrusaSlicer-2.9.6/prusa-slicer.exe',
      'prusa-slicer.exe',
    ],
  },
  'linux-x64': {
    orca: ['squashfs-root/AppRun', 'squashfs-root/bin/orca-slicer', 'squashfs-root/usr/bin/orca-slicer'],
    prusaslicer: ['squashfs-root/AppRun', 'squashfs-root/usr/bin/prusa-slicer', 'squashfs-root/bin/prusa-slicer'],
  },
};

/** Data folder key for a system, e.g. darwin, win32-x64, linux-x64. */
export function platformKey(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
  if (platform === 'darwin') return 'darwin';
  return `${platform}-${arch}`;
}

export function slicerRelease(
  engine: ExternalEngine,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): SlicerRelease | null {
  return RELEASES[platformKey(platform, arch)]?.[engine] ?? null;
}

/** What the Slicer settings panel needs to know about downloads on this system. */
export function slicerDownloadInfo(
  userDataDir?: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): SlicerDownloadInfo[] {
  return (Object.keys(SLICER_NAMES) as ExternalEngine[]).map((engine) => {
    const r = slicerRelease(engine, platform, arch);
    return {
      engine,
      available: !!r,
      version: r?.version ?? '',
      sizeBytes: r?.size ?? 0,
      installed: !!userDataDir && installedSlicerPath(userDataDir, engine, platform, arch) !== null,
    };
  });
}

export function slicerInstallDir(userDataDir: string, engine: ExternalEngine): string {
  return path.join(userDataDir, 'slicers', engine);
}

/** Program file of a downloaded slicer, or null when it is not there. */
export function installedSlicerPath(
  userDataDir: string,
  engine: ExternalEngine,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | null {
  const rels = EXE_PATHS[platformKey(platform, arch)]?.[engine] ?? [];
  const dir = slicerInstallDir(userDataDir, engine);
  for (const rel of rels) {
    const exe = path.join(dir, rel);
    if (existsSync(exe)) return exe;
  }
  return null;
}

export interface SlicerDownloadOptions {
  /** Electron userData folder. Files go to <userDataDir>/slicers/<engine>. */
  userDataDir: string;
  platform?: NodeJS.Platform;
  arch?: string;
  onProgress?: (p: SlicerDownloadProgress) => void;
}

export async function downloadSlicer(engine: ExternalEngine, opts: SlicerDownloadOptions): Promise<SlicerDownloadResult> {
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const release = slicerRelease(engine, platform, arch);
  const label = SLICER_NAMES[engine];
  if (!release) {
    return {
      ok: false,
      error: `There is no automatic download of ${label} for this system. Set the program path by hand, or use the built-in engine.`,
    };
  }
  const already = installedSlicerPath(opts.userDataDir, engine, platform, arch);
  if (already) return { ok: true, slicer: { engine, label, path: already } };

  const progress = (p: SlicerDownloadProgress) => {
    try {
      opts.onProgress?.(p);
    } catch {
      // A broken progress listener must not stop the download.
    }
  };
  const dir = slicerInstallDir(opts.userDataDir, engine);
  const work = path.join(opts.userDataDir, 'slicers', `.download-${engine}`);
  const archive = path.join(work, release.file);
  try {
    await fs.rm(work, { recursive: true, force: true });
    await fs.mkdir(work, { recursive: true });
    progress({ engine, phase: 'download', received: 0, total: release.size });
    await fetchRelease(release, archive, progress);
    progress({ engine, phase: 'unpack', received: release.size, total: release.size });
    await fs.rm(dir, { recursive: true, force: true });
    await fs.mkdir(dir, { recursive: true });
    await unpack(release, archive, dir, work);
    const exe = installedSlicerPath(opts.userDataDir, engine, platform, arch);
    if (!exe) throw new Error('The unpacked program is missing its start file.');
    return { ok: true, slicer: { engine, label, path: exe } };
  } catch (err) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `Could not install ${label}: ${msg}` };
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Download one release to a file and check its size and SHA-256. Exported for tests. */
export async function fetchRelease(
  release: SlicerRelease,
  dest: string,
  onProgress: (p: SlicerDownloadProgress) => void,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  let res: Response;
  try {
    res = await fetchImpl(release.url, { redirect: 'follow', signal: AbortSignal.timeout(30 * 60 * 1000) });
  } catch {
    throw new Error('Could not reach GitHub. Check the internet connection and try again.');
  }
  if (!res.ok || !res.body) {
    throw new Error(`The download server gave status ${res.status}. Check the internet connection and try again.`);
  }
  const reader = res.body.getReader();
  const hash = createHash('sha256');
  const fh = await fs.open(dest, 'w');
  try {
    let received = 0;
    let last = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.length === 0) continue;
      hash.update(value);
      await fh.write(value);
      received += value.length;
      const now = Date.now();
      if (now - last >= 200) {
        last = now;
        onProgress({ engine: release.engine, phase: 'download', received, total: release.size });
      }
    }
    onProgress({ engine: release.engine, phase: 'download', received, total: release.size });
    if (received !== release.size) {
      throw new Error(`The download is incomplete (${received} of ${release.size} bytes). Try again.`);
    }
    if (hash.digest('hex') !== release.sha256) {
      throw new Error('The downloaded file is not the expected official file. Try again.');
    }
  } finally {
    await fh.close().catch(() => undefined);
  }
}

/** Find an .app bundle in a mounted disk image, up to three folders deep. */
function findApp(root: string, appName: string): string | null {
  const queue: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }];
  while (queue.length > 0) {
    const { dir, depth } = queue.shift()!;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      // Symlinks (for example the Applications link) are not folders to search.
      if (!e.isDirectory()) continue;
      const p = path.join(dir, e.name);
      if (e.name === appName) return p;
      if (depth < 3 && !e.name.endsWith('.app')) queue.push({ dir: p, depth: depth + 1 });
    }
  }
  return null;
}

async function unpack(release: SlicerRelease, archive: string, dir: string, work: string): Promise<void> {
  if (release.kind === 'dmg') {
    // macOS disk image: mount it read-only, copy the .app bundle, then detach.
    const mnt = path.join(work, 'mnt');
    await fs.mkdir(mnt, { recursive: true });
    await run('hdiutil', ['attach', '-nobrowse', '-readonly', '-noverify', '-mountpoint', mnt, archive]);
    try {
      const app = release.engine === 'orca' ? 'OrcaSlicer.app' : 'PrusaSlicer.app';
      // Some disk images hold the .app in a subfolder (Prusa: "Original Prusa Drivers").
      const src = findApp(mnt, app);
      if (!src) throw new Error(`${app} was not found in the disk image.`);
      // ditto keeps signatures, links and permissions intact.
      await run('ditto', [src, path.join(dir, app)]);
    } finally {
      await run('hdiutil', ['detach', mnt, '-quiet']).catch(() => run('hdiutil', ['detach', mnt, '-force']).catch(() => undefined));
    }
    return;
  }
  if (release.kind === 'zip') {
    // tar (bsdtar) reads zip files and ships with Windows 10+, macOS and Linux.
    // By full path on Windows: another tar on PATH, such as the one from Git, cannot read zip files or "C:" paths.
    const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    await run(tar, ['-xf', archive, '-C', dir]);
    return;
  }
  // AppImage: extract the contents, so the program runs without FUSE.
  await fs.chmod(archive, 0o755);
  await run(archive, ['--appimage-extract'], dir);
  const appRun = path.join(dir, 'squashfs-root', 'AppRun');
  if (existsSync(appRun)) await fs.chmod(appRun, 0o755).catch(() => undefined);
}

function run(cmd: string, args: string[], cwd?: string, timeoutMs = 10 * 60 * 1000): Promise<void> {
  return new Promise((resolve, reject) => {
    let child: ChildProcessByStdio<null, Readable, Readable>;
    try {
      child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      reject(err);
      return;
    }
    let output = '';
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve();
    };
    timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // The process already ended.
      }
      finish(new Error(`${path.basename(cmd)} took too long.`));
    }, timeoutMs);
    child.stdout?.on('data', (d) => (output += String(d)));
    child.stderr?.on('data', (d) => (output += String(d)));
    child.on('error', (err) => finish(err));
    child.on('close', (code) => {
      if (code === 0) finish();
      else finish(new Error(`${path.basename(cmd)} failed (exit ${code ?? '?'}). ${output.trim().slice(-400)}`));
    });
  });
}
