// Live smoke check: build, start the built app with a temporary data folder,
// add a box, slice it, draw and change a CAD part, then close the app and remove temp files.
// Run: bun run smoke            (set SMOKE_SHOTS to a folder to keep screenshots)
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectCdp, electronArgs, freePort, poll, sleep, stopElectron } from './cdp';
import { resolveElectron } from './electron-path';
import { checkCad } from './smoke-cad';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function fail(message: string): never {
  throw new Error(message);
}

type SliceResult = {
  gcodeLen: number;
  layers: number;
  noticeKind: string | null;
  noticeText: string | null;
};

/** Page expression that reads the slice result from the store. */
const READ_SLICE = `(() => {
  const s = window.__store.getState();
  return {
    gcodeLen: s.gcode ? s.gcode.length : 0,
    layers: s.preview ? s.preview.layers.length : 0,
    noticeKind: s.notice ? s.notice.kind : null,
    noticeText: s.notice ? s.notice.text : null,
  };
})()`;

let child: ChildProcess | null = null;
let userData = '';
let cdp: Awaited<ReturnType<typeof connectCdp>> | null = null;
let failures = 0;

function report(ok: boolean, label: string, detail: string): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}: ${detail}`);
  if (!ok) failures++;
}

async function stopApp(): Promise<void> {
  const proc = child;
  child = null;
  await stopElectron(proc);
}

async function cleanup(): Promise<void> {
  const client = cdp;
  cdp = null;
  if (client) {
    // Clear the unsaved flag so the window closes without a question dialog.
    await client
      .evaluate(
        `(() => { try { window.api?.setDirty?.(false); } catch {} window.__store?.setState({ dirty: false }); })()`,
      )
      .catch(() => {});
    await sleep(150);
    client.close();
  }
  await stopApp();
  if (userData) {
    const dir = userData;
    userData = '';
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

process.once('SIGINT', () => {
  void cleanup().finally(() => process.exit(130));
});

async function run(): Promise<void> {
  console.log('Building...');
  const build = spawnSync(process.execPath, [path.join(root, 'scripts/build.ts')], { cwd: root, stdio: 'inherit' });
  if (build.status !== 0) fail('The build failed.');

  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-smoke-'));
  const port = await freePort();
  const electronPath = await resolveElectron();
  console.log('Starting the app...');
  child = spawn(electronPath, electronArgs(port, userData), {
    cwd: root,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderrTail = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString()).slice(-4000);
  });
  const exitedEarly = new Promise<never>((_, reject) => {
    child?.once('close', (code) => reject(new Error(`The app closed during startup (exit code ${code}).\n${stderrTail}`)));
  });
  void exitedEarly.catch(() => {});

  cdp = await Promise.race([connectCdp(port, 30000), exitedEarly]);
  const evaluate = cdp.evaluate;

  // Wait for the renderer and its geometry kernel to be ready.
  const ready = await poll(() => evaluate<boolean>(`typeof window.__store === 'function'`), 20000);
  if (!ready) fail('The app window did not finish loading.');

  // Guard: the app must use the temporary data folder, not the real user data.
  const isolated = await fs.stat(path.join(userData, 'Local Storage')).then(() => true, () => false);
  if (!isolated) fail('The app did not use the temporary data folder.');

  // OrcaSlicer is the default but may not be installed here, so this check uses the built-in slicer.
  await evaluate(`window.__store.getState().finishSetup('builtin')`);

  // 1. Add a box.
  const added = await evaluate<{ before: number; after: number; name: string }>(`(() => {
    const store = window.__store;
    const before = store.getState().objects.length;
    store.getState().addShape('box');
    const s = store.getState();
    const last = s.objects[s.objects.length - 1];
    return { before, after: s.objects.length, name: last ? last.name : '' };
  })()`);
  report(
    added.after === added.before + 1 && added.name.length > 0,
    'add a box',
    `objects ${added.before} -> ${added.after} (${added.name})`,
  );

  // 2. Slice it and read the result.
  const sliced = await evaluate<SliceResult>(`(async () => {
    await window.__store.getState().sliceNow();
    return ${READ_SLICE};
  })()`);
  report(
    sliced.gcodeLen > 0 && sliced.layers > 0 && sliced.noticeKind !== 'error',
    'slice',
    `${sliced.layers} layers, ${sliced.gcodeLen} G-code bytes` +
      (sliced.noticeText ? `, notice: ${sliced.noticeText}` : ''),
  );

  // 3. Move the box off the bed: the slice must stop with a clear message.
  const offBed = await evaluate<SliceResult>(`(async () => {
    const store = window.__store;
    const s = store.getState();
    const o = s.objects[s.objects.length - 1];
    s.updateTransform(o.id, { position: [s.settings.bedX + 50, s.settings.bedY / 2, 0] });
    await store.getState().sliceNow();
    return ${READ_SLICE};
  })()`);
  report(
    offBed.gcodeLen === 0 &&
      offBed.noticeKind === 'error' &&
      (offBed.noticeText ?? '').includes('outside the bed'),
    'off-bed check',
    `G-code ${offBed.gcodeLen} bytes, notice: ${offBed.noticeText ?? 'none'}`,
  );

  // 4. CAD: draw a bracket, change it and export it.
  const shots = process.env.SMOKE_SHOTS;
  const client = cdp;
  await checkCad(client, report, async (name) => {
    if (!shots) return;
    const res = (await client.send('Page.captureScreenshot', { format: 'png' })) as { data: string };
    await fs.writeFile(path.join(shots, name), Buffer.from(res.data, 'base64'));
  });
}

let threw = false;
try {
  await run();
} catch (err) {
  threw = true;
  console.error(`Smoke check failed: ${err instanceof Error ? err.message : String(err)}`);
} finally {
  await cleanup();
}

if (!threw && failures === 0) {
  console.log('Smoke check passed. Temp files removed.');
  process.exitCode = 0;
} else {
  process.exitCode = 1;
}
