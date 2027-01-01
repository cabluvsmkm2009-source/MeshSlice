// Make builds of MeshSlice for Windows and Linux (x64) from macOS or Linux.
// On macOS it also makes macOS app bundles (Apple Silicon and Intel) as a dmg and a zip.
// Uses the official Electron archive for each target. Also makes a Windows installer (NSIS)
// and a Linux installer (.run). Options: --only <id,id> makes only those targets, --out <folder> writes
// them somewhere other than release/, --no-build packages the files that are already built. Developer signing is optional: see sign-mac.ts and sign-windows.ts.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import './build';
import { UPDATE_PUBLIC_KEYS } from '../electron/feed-signature';
import { macSigning, notarizeApp, signAndNotarizeDmg, signMacApp } from './sign-mac';
import { signWindowsFile, signingEnabled } from './sign-windows';
import { buildReleaseManifest } from './release-manifest';
import { checkedDownload, ChecksumError } from './checked-download';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(await fsp.readFile(path.join(root, 'package.json'), 'utf8')) as {
  version: string;
  description: string;
};
// Another version number, for a check that needs a newer app than this one.
if (process.argv.includes('--app-version')) pkg.version = process.argv[process.argv.indexOf('--app-version') + 1] ?? pkg.version;
const electronPkg = JSON.parse(await fsp.readFile(path.join(root, 'node_modules/electron/package.json'), 'utf8')) as { version: string };
const electronVersion = electronPkg.version;
// Electron's own list. It comes with the npm package, which bun.lock pins by its hash.
const electronChecksums = JSON.parse(await fsp.readFile(path.join(root, 'node_modules/electron/checksums.json'), 'utf8')) as Record<
  string,
  string
>;
const option = (flag: string): string => {
  const at = process.argv.indexOf(flag);
  return at >= 0 ? (process.argv[at + 1] ?? '') : '';
};
const only = option('--only').split(',').filter(Boolean);
const wanted = (id: string): boolean => only.length === 0 || only.includes(id);
const releaseDir = option('--out') ? path.resolve(option('--out')) : path.join(root, 'release');
const stageRoot = path.join(releaseDir, '.stage');
const cacheDir =
  process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library/Caches/meshslice-electron-dist')
    : path.join(os.homedir(), '.cache/meshslice-electron-dist');

// Read the signing settings first, so a wrong setup stops the run before the long work.
const macSign = process.platform === 'darwin' ? macSigning() : null;
const winSigned = signingEnabled();

interface Target {
  id: string;
  electronZip: string;
  exeName: string;
  appExe: string;
  tar: boolean;
  readme: string;
}

const TARGETS: Target[] = [
  {
    id: 'win-x64',
    electronZip: `electron-v${electronVersion}-win32-x64.zip`,
    exeName: 'electron.exe',
    appExe: 'MeshSlice.exe',
    tar: false,
    readme: [
      'MeshSlice Studio test build for Windows (64-bit)',
      '',
      '1. Extract this zip to a folder.',
      '2. Run MeshSlice.exe.',
      '',
      ...(winSigned
        ? []
        : ['This build is not signed. Windows SmartScreen can show a warning:', 'click "More info", then "Run anyway".', '']),
    ].join('\r\n'),
  },
  {
    id: 'linux-x64',
    electronZip: `electron-v${electronVersion}-linux-x64.zip`,
    exeName: 'electron',
    appExe: 'meshslice',
    tar: true,
    readme: [
      'MeshSlice Studio test build for Linux (64-bit)',
      '',
      '1. Extract this archive to a folder.',
      '2. Run ./meshslice',
      '',
      'If Electron stops with a sandbox error, run:',
      '  sudo chown root:root chrome-sandbox',
      '  sudo chmod 4755 chrome-sandbox',
      'or start the app with:  ./meshslice --no-sandbox',
      '',
    ].join('\n'),
  },
];

function run(cmd: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv): void {
  const res = spawnSync(cmd, args, { cwd, stdio: 'inherit', env });
  if (res.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (exit ${res.status ?? '?'})`);
}

function hasCommand(name: string): boolean {
  return spawnSync('which', [name], { stdio: 'ignore' }).status === 0;
}

function download(zipName: string): Promise<string> {
  const url = `https://github.com/electron/electron/releases/download/v${electronVersion}/${zipName}`;
  return checkedDownload(url, path.join(cacheDir, zipName), electronChecksums[zipName]);
}

function archiveBase(id: string): string {
  return path.join(releaseDir, `MeshSlice-${pkg.version}-${id}`);
}

async function packageTarget(t: Target): Promise<void> {
  const zipPath = await download(t.electronZip);
  const appDir = path.join(stageRoot, 'MeshSlice');
  await fsp.rm(stageRoot, { recursive: true, force: true });
  await fsp.mkdir(appDir, { recursive: true });
  run('unzip', ['-q', zipPath, '-d', appDir], stageRoot);

  // Remove the Electron demo app and give the launcher the product name.
  await fsp.rm(path.join(appDir, 'resources', 'default_app.asar'), { force: true });
  await fsp.rename(path.join(appDir, t.exeName), path.join(appDir, t.appExe));

  const appFolder = path.join(appDir, 'resources', 'app');
  await fsp.mkdir(appFolder, { recursive: true });
  await fsp.cp(path.join(root, 'dist'), path.join(appFolder, 'dist'), { recursive: true });
  await fsp.cp(path.join(root, 'dist-electron'), path.join(appFolder, 'dist-electron'), { recursive: true });
  const appPkg = {
    // productName stays 'MeshSlice': Electron uses it for the app data folder and the keychain key
    // ('MeshSlice Safe Storage'). The root package.json has the same productName for dev runs.
    name: 'meshslice',
    productName: 'MeshSlice',
    version: pkg.version,
    description: pkg.description,
    main: 'dist-electron/main.cjs',
  };
  await fsp.writeFile(path.join(appFolder, 'package.json'), `${JSON.stringify(appPkg, null, 2)}\n`);
  await fsp.writeFile(path.join(appDir, 'READ-ME.txt'), t.readme);
  // Windows shortcut icon (the app exe itself keeps the Electron icon).
  if (t.id === 'win-x64') await fsp.copyFile(path.join(root, 'build/icon.ico'), path.join(appDir, 'MeshSlice.ico'));
  if (t.id === 'win-x64' && signWindowsFile(path.join(appDir, t.appExe))) {
    console.log(`Signed ${t.appExe}`);
  }

  const outZip = `${archiveBase(t.id)}.zip`;
  await fsp.rm(outZip, { force: true });
  run('zip', ['-r', '-y', '-q', outZip, 'MeshSlice'], stageRoot);
  console.log(`Made ${path.relative(root, outZip)}`);
  if (t.tar) {
    const outTar = `${archiveBase(t.id)}.tar.gz`;
    await fsp.rm(outTar, { force: true });
    run('tar', ['-czf', outTar, 'MeshSlice'], stageRoot);
    console.log(`Made ${path.relative(root, outTar)}`);
    await makeLinuxInstaller(outTar, `${archiveBase(t.id)}.run`);
  }
  if (t.id === 'win-x64') await makeWinInstaller(t);
  await fsp.rm(stageRoot, { recursive: true, force: true });
}

/** Self-extracting Linux installer: shell header + the app tar.gz. */
async function makeLinuxInstaller(tarPath: string, outRun: string): Promise<void> {
  const template = await fsp.readFile(path.join(root, 'scripts/linux-installer.sh'), 'utf8');
  const header = template.replace(/__VERSION__/g, pkg.version);
  await fsp.rm(outRun, { force: true });
  await fsp.writeFile(outRun, Buffer.concat([Buffer.from(header, 'utf8'), await fsp.readFile(tarPath)]));
  await fsp.chmod(outRun, 0o755);
  console.log(`Made ${path.relative(root, outRun)}`);
}

const NSIS_VERSION = '3.0.4.2';
/** SHA-256 of that release's nsis archive. Change it together with the version. */
const NSIS_SHA256 = 'a2ec86beacc2f3141be3906e1eee288476916f70f1f2df8900b487365a578199';

/** Find or fetch makensis (NSIS). The prebuilt archive is cached next to the Electron zips. */
async function findNsis(): Promise<{ exe: string; env?: NodeJS.ProcessEnv } | null> {
  if (hasCommand('makensis')) return { exe: 'makensis' };
  if (process.platform !== 'darwin' && process.platform !== 'linux') return null;
  const dir = path.join(cacheDir, `nsis-${NSIS_VERSION}`);
  const exe = path.join(dir, process.platform === 'darwin' ? 'mac/makensis' : 'linux/makensis');
  // Unpack on every run, so only files from the checked archive are used.
  const extractor: ((archive: string) => [string, string[]]) | null = hasCommand('bsdtar')
    ? (archive) => ['bsdtar', ['-xf', archive, '-C', dir]]
    : hasCommand('7z')
      ? (archive) => ['7z', ['x', '-y', `-o${dir}`, archive]]
      : hasCommand('7za')
        ? (archive) => ['7za', ['x', '-y', `-o${dir}`, archive]]
        : null;
  if (!extractor) {
    console.log('Skipped Windows installer: no 7z extractor (bsdtar or 7z) found.');
    return null;
  }
  const archive = await checkedDownload(
    `https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis-${NSIS_VERSION}/nsis-${NSIS_VERSION}.7z`,
    path.join(cacheDir, `nsis-${NSIS_VERSION}.7z`),
    NSIS_SHA256,
  );
  await fsp.rm(dir, { recursive: true, force: true });
  await fsp.mkdir(dir, { recursive: true });
  const [cmd, args] = extractor(archive);
  run(cmd, args, cacheDir);
  await fsp.chmod(exe, 0o755).catch(() => undefined);
  if (!fs.existsSync(exe)) return null;
  return { exe, env: { ...process.env, NSISDIR: dir } };
}

/** Windows installer from the staged app folder (stageRoot/MeshSlice). */
async function makeWinInstaller(t: Target): Promise<void> {
  if (!fs.existsSync(path.join(stageRoot, 'MeshSlice'))) return;
  let nsis: { exe: string; env?: NodeJS.ProcessEnv } | null;
  try {
    nsis = await findNsis();
  } catch (err) {
    if (err instanceof ChecksumError) throw err;
    console.log(`Skipped Windows installer: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  if (!nsis) {
    console.log('Skipped Windows installer: NSIS is not available on this machine.');
    return;
  }
  const uninstallList = path.join(stageRoot, 'uninstall-list.nsh');
  const entries = await fsp.readdir(path.join(stageRoot, 'MeshSlice'), { withFileTypes: true });
  await fsp.writeFile(uninstallList, entries.map((e) => `${e.isDirectory() ? 'RMDir /r' : 'Delete'} "$INSTDIR\\${e.name}"\n`).join(''));
  const outExe = `${archiveBase(t.id)}-setup.exe`;
  await fsp.rm(outExe, { force: true });
  const fileVersion = `${pkg.version.replace(/[^0-9.]/g, '')}.0`;
  const sizeKb = await dirSizeKb(path.join(stageRoot, 'MeshSlice'));
  run(
    nsis.exe,
    [
      `-DAPP_VERSION=${pkg.version}`,
      `-DAPP_FILE_VERSION=${fileVersion}`,
      `-DAPP_SIZE_KB=${sizeKb}`,
      `-DOUT_FILE=${outExe}`,
      `-DSTAGE_DIR=${stageRoot}`,
      `-DUNINSTALL_LIST=${uninstallList}`,
      `-DICON_FILE=${path.join(root, 'build/icon.ico')}`,
      path.join(root, 'scripts/installer.nsi'),
    ],
    stageRoot,
    nsis.env,
  );
  console.log(`Made ${path.relative(root, outExe)}`);
  if (signWindowsFile(outExe)) console.log(`Signed ${path.basename(outExe)}`);
}

async function dirSizeKb(dir: string): Promise<number> {
  let bytes = 0;
  const walk = async (d: string): Promise<void> => {
    for (const entry of await fsp.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) await walk(p);
      else if (entry.isFile()) bytes += (await fsp.stat(p)).size;
    }
  };
  await walk(dir);
  return Math.ceil(bytes / 1024);
}

interface MacTarget {
  id: string;
  electronZip: string;
}

/** macOS app bundle (MeshSlice Studio.app), as a zip and as a dmg with an Applications link. */
async function packageMacTarget(t: MacTarget): Promise<void> {
  const zipPath = await download(t.electronZip);
  const stageDir = path.join(releaseDir, '.stage-mac');
  const appDir = path.join(stageDir, 'MeshSlice Studio.app');
  await fsp.rm(stageDir, { recursive: true, force: true });
  await fsp.mkdir(stageDir, { recursive: true });
  run('unzip', ['-q', zipPath, '-d', stageDir], stageDir);
  // The archive holds Electron.app: give the bundle and its main program the product name.
  await fsp.rename(path.join(stageDir, 'Electron.app'), appDir);
  await fsp.rename(path.join(appDir, 'Contents', 'MacOS', 'Electron'), path.join(appDir, 'Contents', 'MacOS', 'MeshSlice Studio'));
  await fsp.copyFile(path.join(root, 'build/icon.icns'), path.join(appDir, 'Contents', 'Resources', 'icon.icns'));
  const plistPath = path.join(appDir, 'Contents', 'Info.plist');
  const plist = (await fsp.readFile(plistPath, 'utf8'))
    .replace(/(<key>CFBundleExecutable<\/key>\s*<string>)[^<]*(<\/string>)/, '$1MeshSlice Studio$2')
    .replace(/(<key>CFBundleName<\/key>\s*<string>)[^<]*(<\/string>)/, '$1MeshSlice Studio$2')
    .replace(/(<key>CFBundleDisplayName<\/key>\s*<string>)[^<]*(<\/string>)/, '$1MeshSlice Studio$2')
    .replace(/(<key>CFBundleIconFile<\/key>\s*<string>)[^<]*(<\/string>)/, '$1icon$2')
    .replace(/(<key>CFBundleIdentifier<\/key>\s*<string>)[^<]*(<\/string>)/, '$1com.meshslice.app$2')
    .replace(/(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]*(<\/string>)/, `$1${pkg.version}$2`)
    .replace(/(<key>CFBundleVersion<\/key>\s*<string>)[^<]*(<\/string>)/, `$1${pkg.version}$2`);
  await fsp.writeFile(plistPath, plist);

  // Remove the Electron demo app and add the built MeshSlice app.
  await fsp.rm(path.join(appDir, 'Contents', 'Resources', 'default_app.asar'), { force: true });
  const appFolder = path.join(appDir, 'Contents', 'Resources', 'app');
  await fsp.mkdir(appFolder, { recursive: true });
  await fsp.cp(path.join(root, 'dist'), path.join(appFolder, 'dist'), { recursive: true });
  await fsp.cp(path.join(root, 'dist-electron'), path.join(appFolder, 'dist-electron'), { recursive: true });
  const appPkg = {
    // productName stays 'MeshSlice': Electron uses it for the app data folder and the keychain key
    // ('MeshSlice Safe Storage'). The root package.json has the same productName for dev runs.
    name: 'meshslice',
    productName: 'MeshSlice',
    version: pkg.version,
    description: pkg.description,
    main: 'dist-electron/main.cjs',
  };
  await fsp.writeFile(path.join(appFolder, 'package.json'), `${JSON.stringify(appPkg, null, 2)}\n`);
  if (macSign) {
    signMacApp(appDir, macSign.identity, path.join(root, 'build/entitlements.mac.plist'));
    notarizeApp(appDir, macSign.profile);
    console.log(`Signed and notarized the ${t.id} app`);
  } else {
    // Ad-hoc signature so the renamed bundle starts on Apple Silicon. The app is not notarized.
    run('codesign', ['--force', '--deep', '--sign', '-', appDir], stageDir);
  }

  const outZip = `${archiveBase(t.id)}.zip`;
  await fsp.rm(outZip, { force: true });
  run('zip', ['-r', '-y', '-q', outZip, 'MeshSlice Studio.app'], stageDir);
  console.log(`Made ${path.relative(root, outZip)}`);

  // dmg: the app plus a link to Applications and a short READ-ME.
  const dmgDir = path.join(releaseDir, '.stage-dmg');
  await fsp.rm(dmgDir, { recursive: true, force: true });
  await fsp.mkdir(dmgDir, { recursive: true });
  run('cp', ['-R', appDir, path.join(dmgDir, 'MeshSlice Studio.app')], stageDir);
  run('ln', ['-s', '/Applications', path.join(dmgDir, 'Applications')], dmgDir);
  await fsp.writeFile(
    path.join(dmgDir, 'READ-ME.txt'),
    [
      `MeshSlice Studio ${pkg.version} for macOS (${t.id.replace('mac-', '')})`,
      '',
      '1. Drag MeshSlice Studio to the Applications folder.',
      '2. Open MeshSlice Studio from Applications.',
      '',
      ...(macSign
        ? []
        : [
            'This build is not signed or notarized. The first time, right-click MeshSlice Studio',
            'in Applications and choose Open, then Open again. Or run:',
            '  xattr -dr com.apple.quarantine "/Applications/MeshSlice Studio.app"',
            '',
          ]),
    ].join('\n'),
  );
  const outDmg = `${archiveBase(t.id)}.dmg`;
  await fsp.rm(outDmg, { force: true });
  run('hdiutil', ['create', '-volname', 'MeshSlice Studio', '-srcfolder', dmgDir, '-ov', '-format', 'UDZO', outDmg], releaseDir);
  if (macSign) signAndNotarizeDmg(outDmg, macSign);
  console.log(`Made ${path.relative(root, outDmg)}`);

  await fsp.rm(stageDir, { recursive: true, force: true });
  await fsp.rm(dmgDir, { recursive: true, force: true });
}

await fsp.mkdir(releaseDir, { recursive: true });
const macIds = (process.platform === 'darwin' ? ['mac-arm64', 'mac-x64'] : []).filter(wanted);
const targets = TARGETS.filter((t) => wanted(t.id));
const macZip = (id: string): string => `electron-v${electronVersion}-${id.replace('mac-', 'darwin-')}.zip`;
// Fetch all Electron archives at once; the steps below then find them in the cache.
await Promise.all([...targets.map((t) => t.electronZip), ...macIds.map(macZip)].map(download));
for (const t of targets) await packageTarget(t);
if (process.platform === 'darwin') {
  for (const id of macIds) await packageMacTarget({ id, electronZip: macZip(id) });
} else {
  console.log('Skipped macOS packages: they need macOS (hdiutil and codesign).');
}
// Update feed MeshSlice reads: upload this file next to the packages in release/.
const manifest = await buildReleaseManifest(pkg.version, releaseDir, process.env.MESHSLICE_RELEASE_NOTES ?? '');
const manifestPath = path.join(releaseDir, 'latest.json');
await fsp.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Made ${path.relative(root, manifestPath)}`);
if (UPDATE_PUBLIC_KEYS.length === 0) {
  console.log('Do not publish this: it has no key for updates, so installed copies could not update (see Signing the update feed).');
} else {
  console.log('Sign the feed before you publish it: bun run update-key sign <key file> <folder>/latest.json');
}
if (!winSigned) console.log('Windows build is not signed (see Code signing in docs/developer-guide.md).');
if (process.platform === 'darwin' && !macSign)
  console.log('macOS build is not signed or notarized (see Code signing in docs/developer-guide.md).');
console.log(`Packages are in ${path.relative(root, releaseDir)}/`);
