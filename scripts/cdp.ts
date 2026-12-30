// Shared DevTools and process helpers for live Electron checks (smoke and UI check).
import { spawnSync, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { resolveElectron } from './electron-path';

/** A packaged app to check instead of the built files, for example an installed copy. */
export const PACKAGED_APP = process.env.MESHSLICE_APP ? path.resolve(process.env.MESHSLICE_APP) : '';

/** Build the app first. Skipped with --no-build (already built) and for a packaged app. */
export function buildFirst(root: string): void {
  if (PACKAGED_APP || process.argv.includes('--no-build')) return;
  console.log('Building...');
  const build = spawnSync(process.execPath, [path.join(root, 'scripts/build.ts')], { cwd: root, stdio: 'inherit' });
  if (build.status !== 0) throw new Error('The build failed.');
}

/** Program that runs the app: the packaged app, or Electron with the built files. */
export async function appProgram(): Promise<string> {
  return PACKAGED_APP || resolveElectron();
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Retry fn every 150 ms until it returns a truthy value or the time is out. */
export async function poll<T>(fn: () => Promise<T | undefined | false>, timeoutMs: number): Promise<T | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn().catch(() => undefined);
    if (value) return value;
    await sleep(150);
  }
  return undefined;
}

export function freePort(): Promise<number> {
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

/** Electron arguments for the built app. Headless Linux (CI with Xvfb) needs no sandbox and software WebGL. macOS uses a simulated keychain. */
export function electronArgs(port: number, userData: string): string[] {
  const linuxFlags =
    process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'] : [];
  // Real macOS keychain access can stop on a permission window, for example after an Electron update.
  const macFlags = process.platform === 'darwin' ? ['--use-mock-keychain'] : [];
  // Extra Chromium flags, for example --disable-gpu to check a computer without a graphics card.
  const extra = (process.env.MESHSLICE_FLAGS ?? '').split(' ').filter(Boolean);
  return [
    ...linuxFlags,
    ...macFlags,
    ...extra,
    ...(PACKAGED_APP ? [] : ['.']),
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userData}`,
  ];
}

/** Stop the app process: SIGTERM first, SIGKILL after 5 seconds. */
export async function stopElectron(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => proc.once('close', () => resolve()));
  proc.kill('SIGTERM');
  const force = setTimeout(() => {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
  }, 5000);
  await Promise.race([exited, sleep(6000)]);
  clearTimeout(force);
}

type EvalReply = {
  result?: { value?: unknown };
  exceptionDetails?: { text?: string; exception?: { description?: string } };
};

export type CdpEvent = (method: string, params: Record<string, any>) => void;

async function findPage(port: number, type = 'page'): Promise<string | undefined> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json`);
    const targets = (await res.json()) as Array<{ type?: string; url?: string; webSocketDebuggerUrl?: string }>;
    return targets.find((t) => t.type === type && t.webSocketDebuggerUrl && !t.url?.startsWith('devtools:'))?.webSocketDebuggerUrl;
  } catch {
    return undefined; // The app is not ready to answer yet.
  }
}

/** Join the first app page over the DevTools protocol, or the main process (type 'node') when it runs with --inspect. Optional onEvent gets non-reply events. */
export async function connectCdp(port: number, timeoutMs: number, onEvent?: CdpEvent, type: 'page' | 'node' = 'page') {
  const wsUrl = await poll(() => findPage(port, type), timeoutMs);
  if (!wsUrl) throw new Error(`The app did not open a window in ${timeoutMs / 1000} s.`);

  const ws = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', () => reject(new Error('Could not connect to the app DevTools port.')), { once: true });
  });

  let nextId = 1;
  const pending = new Map<number, { resolve: (value: any) => void; reject: (err: Error) => void }>();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data)) as {
      id?: number;
      result?: unknown;
      error?: { message?: string };
      method?: string;
      params?: Record<string, any>;
    };
    if (typeof msg.id === 'number') {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message ?? 'DevTools call failed.'));
      else p.resolve(msg.result);
      return;
    }
    if (msg.method && onEvent) onEvent(msg.method, msg.params ?? {});
  });
  // An app that ends sends no more replies: end the calls that still wait, or the check would wait forever.
  const gone = () => new Error('The app closed the DevTools connection.');
  ws.addEventListener('close', () => {
    for (const p of pending.values()) p.reject(gone());
    pending.clear();
  });

  const send = (method: string, params: Record<string, unknown> = {}): Promise<any> =>
    new Promise((resolve, reject) => {
      if (ws.readyState !== WebSocket.OPEN) return reject(gone());
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const evaluate = async <T>(expression: string): Promise<T> => {
    const reply = (await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      ...(type === 'node' ? { includeCommandLineAPI: true } : {}),
    })) as EvalReply;
    if (reply.exceptionDetails) {
      const text = reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text ?? 'Script error';
      throw new Error(`App script failed: ${text}`);
    }
    return reply.result?.value as T;
  };

  return { evaluate, send, close: () => ws.close() };
}
