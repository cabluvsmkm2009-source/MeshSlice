// Live smoke check: build, start the built app with a temporary data folder,
// add a box, slice it, check the result, then close the app and remove temp files.
// Run: bun run smoke
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveElectron } from './electron-path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function fail(message: string): never {
  throw new Error(message);
}

/** Retry fn every 200 ms until it returns a truthy value or the time is out. */
async function poll<T>(fn: () => Promise<T | undefined | false>, timeoutMs: number): Promise<T | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn().catch(() => undefined);
    if (value) return value;
    await sleep(200);
  }
  return undefined;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

type EvalReply = {
  result?: { value?: unknown };
  exceptionDetails?: { text?: string; exception?: { description?: string } };
};

async function findPage(port: number): Promise<string | undefined> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json`);
    const targets = (await res.json()) as Array<{ type?: string; url?: string; webSocketDebuggerUrl?: string }>;
    return targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl && !t.url?.startsWith('devtools:'))
      ?.webSocketDebuggerUrl;
  } catch {
    return undefined; // The app is not ready to answer yet.
  }
}

/** Join the first app page over the DevTools protocol, then retry until it answers. */
async function connectCdp(port: number, timeoutMs: number) {
  const wsUrl = await poll(() => findPage(port), timeoutMs);
  if (!wsUrl) fail(`The app did not open a window in ${timeoutMs / 1000} s.`);

  const ws = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', () => reject(new Error('Could not connect to the app DevTools port.')), { once: true });
  });

  let nextId = 1;
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (err: Error) => void }>();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data)) as { id?: number; result?: unknown; error?: { message?: string } };
    const p = typeof msg.id === 'number' ? pending.get(msg.id) : undefined;
    if (!p) return;
    pending.delete(msg.id!);
    if (msg.error) p.reject(new Error(msg.error.message ?? 'DevTools call failed.'));
    else p.resolve(msg.result);
  });

  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<unknown>((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const evaluate = async <T>(expression: string): Promise<T> => {
    const reply = (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })) as EvalReply;
    if (reply.exceptionDetails) {
      const text = reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text ?? 'Script error';
      throw new Error(`App script failed: ${text}`);
    }
    return reply.result?.value as T;
  };

  return { evaluate, close: () => ws.close() };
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
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => proc.once('close', () => resolve()));
  proc.kill('SIGTERM');
  const force = setTimeout(() => {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
  }, 5000);
  await exited;
  clearTimeout(force);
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
  // Headless Linux (CI with Xvfb) has no sandbox permission or GPU. Use software WebGL.
  const linuxFlags =
    process.platform === 'linux'
      ? ['--no-sandbox', '--disable-gpu', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage']
      : [];
  const args = [...linuxFlags, '.', `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`];
  child = spawn(electronPath, args, {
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
