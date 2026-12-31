// Live check of a real update: an installed app downloads a newer version from a feed on this computer, installs it
// and opens again. It installs into the real place and uses the real settings folder, so it runs only on GitHub.
// Run: bun run update-check -- --setup <installer to begin with> --next <folder with the newer packages>
// A first installer that checks signatures gets a test key in place of the real one.
//   --signed   it must check them, and it holds back a version that is for other copies first: try both
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { connectCdp, freePort, poll, sleep } from './cdp';
import { buildReleaseManifest } from './release-manifest';
import { makeKey, signText } from './update-key-file';

if (!process.env.CI) throw new Error('This check changes the installed app of this computer. It runs only on GitHub.');
const win = process.platform === 'win32';
if (!win && process.platform !== 'linux') throw new Error('This check knows Windows and Linux only.');

const option = (flag: string): string => {
  const at = process.argv.indexOf(flag);
  if (at < 0 || !process.argv[at + 1]) throw new Error(`${flag} is missing.`);
  return path.resolve(process.argv[at + 1]);
};
const firstSetup = option('--setup');
const nextDir = option('--next');
const signed = process.argv.includes('--signed');

const home = os.homedir();
const appDir = win ? path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'MeshSlice') : path.join(home, '.local/share/MeshSlice');
const program = path.join(appDir, win ? 'MeshSlice.exe' : 'meshslice');
const data = win ? path.join(process.env.APPDATA ?? '', 'MeshSlice') : path.join(home, '.config/MeshSlice');
const versionOf = () =>
  (JSON.parse(fs.readFileSync(path.join(appDir, 'resources/app/package.json'), 'utf8')) as { version: string }).version;
const nextFile = fs.readdirSync(nextDir).find((f) => f.endsWith(win ? '-setup.exe' : '.run'));
const nextVersion = /^MeshSlice-(.+?)-(?:win|linux)-x64/.exec(nextFile ?? '')?.[1];
if (!nextVersion) throw new Error(`No installer in ${nextDir}.`);

let failed = 0;
function check(ok: boolean, label: string, detail: unknown = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `: ${JSON.stringify(detail)}`}`);
  if (!ok) failed++;
}

// ---- The first version ----

const install = win ? spawnSync(firstSetup, ['/S'], { stdio: 'inherit' }) : spawnSync('sh', [firstSetup], { stdio: 'inherit' });
if (install.status !== 0) throw new Error(`The first installer ended with ${install.status}.`);
const firstVersion = versionOf();
console.log(`Installed ${firstVersion}; updating to ${nextVersion}`);

// The Electron files are often the same in two versions. Mark some, to see that Setup really replaces them. Data at the
// end of a program does no harm.
const MARK = 'mark of the old version';
const marked = win ? ['MeshSlice.exe', 'ffmpeg.dll', 'vk_swiftshader.dll'] : ['meshslice', 'libffmpeg.so'];
for (const name of marked) {
  // Adding to a file that is not there would make a new one, which no Setup replaces.
  if (!fs.existsSync(path.join(appDir, name))) throw new Error(`The installed app has no ${name}.`);
  fs.appendFileSync(path.join(appDir, name), MARK);
}
const stillMarked = () =>
  marked.filter((name) => fs.readFileSync(path.join(appDir, name)).subarray(-MARK.length).toString('latin1') === MARK);

const key = makeKey();
const mainFile = path.join(appDir, 'resources/app/dist-electron/main.cjs');
const code = fs.readFileSync(mainFile, 'utf8');
const patched = code.replace(/(UPDATE_PUBLIC_KEYS = )\[[^\]]*\]/, `$1[${JSON.stringify(key.publicKey)}]`);
if (patched !== code) fs.writeFileSync(mainFile, patched);
else if (signed) throw new Error('The installed app has no list of keys.');

// ---- The feed ----

const feed = await buildReleaseManifest(nextVersion, nextDir, 'Update check');
let manifest = JSON.stringify(feed);
let signature = signText(manifest, signed ? makeKey().privateKey : key.privateKey);
/** The page asks for the feed at each start, with its version. So this also shows that the new app works. */
const askedBy: string[] = [];
const server = http.createServer((req, res) => {
  const name = path.basename(new URL(req.url ?? '/', 'http://localhost').pathname);
  if (name === 'latest.json') {
    askedBy.push(req.headers['user-agent'] ?? '');
    res.end(manifest);
  } else if (name === 'latest.json.sig') {
    res.end(signature);
  } else {
    fs.createReadStream(path.join(nextDir, name))
      .on('error', () => res.writeHead(404).end())
      .pipe(res);
  }
});
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
const feedPort = (server.address() as AddressInfo).port;
fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(path.join(data, 'update-feed.json'), JSON.stringify({ url: `http://127.0.0.1:${feedPort}/latest.json` }));

// ---- The update ----

const [port, inspect] = [await freePort(), await freePort()];
const app = spawn(program, [`--remote-debugging-port=${port}`, `--inspect=${inspect}`], { detached: true, stdio: 'ignore' });
const page = await connectCdp(port, 90_000);
const main = await connectCdp(inspect, 20_000, undefined, 'node');
// The question before the install is a window of the system. Answer it with Install update.
await main.evaluate(
  `(globalThis.process.mainModule ?? { require }).require('electron').dialog.showMessageBox = async () => ({ response: 1 }); true`,
);
main.close(); // An app with a debugger attached does not end.
type Reply = { ok: boolean; error?: string; latestVersion?: string; early?: boolean };
await poll(() => page.evaluate<boolean>(`typeof window.__store === 'function' && !!document.querySelector('.topbar')`), 60_000);
if (signed) {
  const wrong = await page.evaluate<Reply>('window.api.updateCheck()');
  check(!wrong.ok && !!wrong.error?.includes('wrong signature'), 'a feed signed with another key is refused', wrong);
  const refused = await page.evaluate<Reply>('window.api.updateDownload()');
  check(!refused.ok, 'and nothing can be downloaded from it', refused);
  manifest = JSON.stringify({ ...feed, share: 0 });
  signature = signText(manifest, key.privateKey);
  const early = await page.evaluate<Reply>('window.api.updateCheck()');
  check(early.ok && early.early === true, 'a version for other copies first is marked as early', early);
  manifest = JSON.stringify({ ...feed, share: 100 });
  signature = signText(manifest, key.privateKey);
}
const found = await page.evaluate<Reply>('window.api.updateCheck()');
check(found.ok && found.latestVersion === nextVersion && !found.early, 'the app finds the new version', found);
const got = await page.evaluate<Reply>('window.api.updateDownload()');
check(got.ok, 'it downloads the new version', got);
const started = Date.now();
await page.evaluate(`void window.api.updateInstall(); true`);
await sleep(500);
page.close();
check(!!(await poll(async () => app.exitCode !== null || app.signalCode !== null, 40_000)), 'the old app closes');

const opened = await poll(async () => askedBy.includes(`MeshSlice/${nextVersion}`), 120_000);
check(!!opened, `the new app opens by itself and works (${Math.round((Date.now() - started) / 1000)} s)`, askedBy);
check(versionOf() === nextVersion, 'the new version is installed', versionOf());
check(stillMarked().length === 0, 'every program file was replaced', stillMarked());
check(!fs.existsSync(path.join(data, 'updates/update-failed.json')), 'no failure was noted');
const log = path.join(data, 'logs/problems.log');
if (fs.existsSync(log)) console.log(`Problem log:\n${fs.readFileSync(log, 'utf8')}`);

// The new app is not a child of this check. On this throwaway computer it is the only one.
if (win) spawnSync('taskkill', ['/IM', 'MeshSlice.exe', '/F', '/T'], { stdio: 'ignore' });
else spawnSync('pkill', ['-f', program], { stdio: 'ignore' });
await sleep(2000);
fs.rmSync(path.join(data, 'update-feed.json'), { force: true });
server.close();
console.log(failed ? `\n${failed} problem(s).` : '\nThe update works.');
process.exit(failed ? 1 : 0);
