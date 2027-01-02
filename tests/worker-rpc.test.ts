import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { WORKER_UNAVAILABLE, buffersIn, createJobRunner, createWorkerRpc, type WorkerReply } from '../src/renderer/worker-rpc';

type Reply = WorkerReply & { result?: unknown };

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((e: MessageEvent<Reply>) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  terminated = false;
  posted: { message: Record<string, unknown>; transfer: Transferable[] }[] = [];

  constructor() {
    FakeWorker.instances.push(this);
  }

  postMessage(message: Record<string, unknown>, transfer: Transferable[] = []) {
    this.posted.push({ message, transfer });
  }

  terminate() {
    this.terminated = true;
  }

  reply(data: Reply) {
    this.onmessage?.({ data } as MessageEvent<Reply>);
  }

  fail() {
    this.onerror?.(new Event('error'));
  }
}

const g = globalThis as unknown as Record<string, unknown>;
let savedWorker: PropertyDescriptor | undefined;
let savedDocument: PropertyDescriptor | undefined;

function installWorker(worker: typeof FakeWorker | undefined) {
  savedWorker = Object.getOwnPropertyDescriptor(g, 'Worker');
  savedDocument = Object.getOwnPropertyDescriptor(g, 'document');
  if (worker) {
    Object.defineProperty(g, 'Worker', { value: worker, configurable: true, writable: true });
  } else {
    delete g.Worker;
  }
  if (typeof g.document === 'undefined') {
    Object.defineProperty(g, 'document', { value: {}, configurable: true, writable: true });
  }
}

beforeEach(() => {
  FakeWorker.instances = [];
  savedWorker = undefined;
  savedDocument = undefined;
});

afterEach(() => {
  if (savedWorker) Object.defineProperty(g, 'Worker', savedWorker);
  else delete g.Worker;
  if (savedDocument) Object.defineProperty(g, 'document', savedDocument);
  else delete g.document;
});

describe('worker helpers', () => {
  test('buffersIn collects each ArrayBuffer once, including nested views', () => {
    const a = new ArrayBuffer(8);
    const b = new ArrayBuffer(4);
    const view = new Float32Array(a);
    const out = buffersIn({ a: view, nested: [view, new Uint8Array(b)], text: 'x', empty: null });
    expect(out).toHaveLength(2);
    expect(out).toContain(a);
    expect(out).toContain(b);
  });

  test('createJobRunner returns null when no worker can start', async () => {
    installWorker(undefined);
    await expect(createJobRunner(() => new FakeWorker() as unknown as Worker)('job')).resolves.toBeNull();
  });

  test('createJobRunner returns the worker result and sends extra fields', async () => {
    installWorker(FakeWorker);
    const run = createJobRunner<{ n: number }>(() => new FakeWorker() as unknown as Worker, { kind: 'mesh' });
    const promise = run({ n: 2 });
    const worker = FakeWorker.instances[0];
    expect(worker.posted[0].message).toMatchObject({ kind: 'mesh', job: { n: 2 } });
    expect(typeof worker.posted[0].message.id).toBe('number');
    worker.reply({ id: worker.posted[0].message.id as number, ok: true, result: 42 });
    await expect(promise).resolves.toEqual({ result: 42 });
  });

  test('progress messages reach the caller and do not finish the request', async () => {
    installWorker(FakeWorker);
    const rpc = createWorkerRpc<number, Reply>(
      () => new FakeWorker() as unknown as Worker,
      (n) => ({ message: { n }, transfer: [] }),
    );
    const seen: { fraction: number | null; label: string }[] = [];
    const promise = rpc(1, undefined, (p) => seen.push(p));
    const worker = FakeWorker.instances[0];
    const id = worker.posted[0].message.id as number;
    worker.reply({ id, progress: { fraction: 0.5, label: 'Half' } } as unknown as Reply);
    worker.reply({ id, progress: { fraction: null, label: 'Busy' } } as unknown as Reply);
    expect(seen).toEqual([
      { fraction: 0.5, label: 'Half' },
      { fraction: null, label: 'Busy' },
    ]);
    worker.reply({ id, ok: true, result: 7 });
    await expect(promise).resolves.toMatchObject({ ok: true, result: 7 });
  });

  test('a worker error is thrown, and WORKER_UNAVAILABLE makes the next call return null', async () => {
    installWorker(FakeWorker);
    const run = createJobRunner<string>(() => new FakeWorker() as unknown as Worker);
    const first = run('bad');
    const worker = FakeWorker.instances[0];
    worker.reply({ id: worker.posted[0].message.id as number, ok: false, error: 'bad job' });
    await expect(first).rejects.toThrow('bad job');

    const second = run('no worker');
    worker.reply({ id: worker.posted[1].message.id as number, ok: false, error: WORKER_UNAVAILABLE });
    await expect(second).resolves.toBeNull();
    await expect(run('fallback')).resolves.toBeNull();
  });

  test('a worker that fails to start or post falls back cleanly', async () => {
    installWorker(FakeWorker);
    const starts = createWorkerRpc<number, Reply>(
      () => {
        throw new Error('cannot start');
      },
      (n) => ({ message: { n }, transfer: [] }),
    );
    await expect(starts(1)).resolves.toBeNull();

    const throwing = createWorkerRpc<number, Reply>(
      () => {
        const w = new FakeWorker();
        w.postMessage = () => {
          throw new Error('clone failed');
        };
        return w as unknown as Worker;
      },
      (n) => ({ message: { n }, transfer: [] }),
    );
    await expect(throwing(1)).rejects.toThrow(WORKER_UNAVAILABLE);
  });

  test('an aborted request ends the worker and rejects with the abort reason', async () => {
    installWorker(FakeWorker);
    const rpc = createWorkerRpc<number, Reply>(
      () => new FakeWorker() as unknown as Worker,
      (n) => ({ message: { n }, transfer: [] }),
    );
    const controller = new AbortController();
    const promise = rpc(1, controller.signal);
    const worker = FakeWorker.instances[0];
    const reason = new Error('stop now');
    controller.abort(reason);
    await expect(promise).rejects.toBe(reason);
    expect(worker.terminated).toBe(true);

    const already = new AbortController();
    already.abort('already stopped');
    await expect(rpc(2, already.signal)).rejects.toBe('already stopped');

    const other = rpc(3);
    FakeWorker.instances[1].fail();
    await expect(other).rejects.toThrow(WORKER_UNAVAILABLE);
  });
});
