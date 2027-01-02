// Shared background worker plumbing: one worker per call site, request ids and the fallback signal.

/** Error message used when no worker can start; the caller then runs the work on the main thread. */
export const WORKER_UNAVAILABLE = 'WORKER_UNAVAILABLE';

export interface WorkerProgress {
  /** Share of the work done, 0 to 1, or null when it cannot be measured. */
  fraction: number | null;
  /** What the work does now. */
  label: string;
}

export interface WorkerReply {
  id: number;
  ok: boolean;
  error?: string;
  /** Sent by the worker while the work runs, before the final reply with `ok`. */
  progress?: WorkerProgress;
}

type ProgressHandler = (progress: WorkerProgress) => void;

interface Pending<Reply> {
  resolve: (m: Reply) => void;
  reject: (e: Error) => void;
  onProgress?: ProgressHandler;
}

/**
 * Make a request function for one worker. The worker starts on the first call.
 * A request resolves to null when no worker can run here (tests), so the caller works on the main thread.
 * An aborted signal ends the worker, and with it every request that it had. The next request starts a new one.
 * Keep `start` as `() => new Worker(new URL('./worker.ts', import.meta.url))` so the bundler finds the worker.
 */
export function createWorkerRpc<Payload, Reply extends WorkerReply>(
  start: () => Worker,
  pack: (payload: Payload) => { message: Record<string, unknown>; transfer: Transferable[] },
): (payload: Payload, signal?: AbortSignal, onProgress?: ProgressHandler) => Promise<Reply | null> {
  let worker: Worker | null = null;
  let broken = false;
  let seq = 0;
  const waiting = new Map<number, Pending<Reply>>();

  const fail = () => {
    broken = true;
    worker = null;
    for (const p of waiting.values()) p.reject(new Error(WORKER_UNAVAILABLE));
    waiting.clear();
  };

  const getWorker = (): Worker | null => {
    if (broken || typeof Worker === 'undefined' || typeof document === 'undefined') return null;
    if (worker) return worker;
    try {
      worker = start();
      worker.onmessage = (e: MessageEvent<Reply>) => {
        const m = e.data;
        const p = waiting.get(m.id);
        if (!p) return;
        // A progress message comes while the work runs; the reply with ok ends it.
        if (m.progress) {
          p.onProgress?.(m.progress);
          return;
        }
        waiting.delete(m.id);
        p.resolve(m);
      };
      worker.onerror = fail;
      return worker;
    } catch {
      broken = true;
      return null;
    }
  };

  return (payload, signal, onProgress) => {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const w = getWorker();
    if (!w) return Promise.resolve(null);
    const id = ++seq;
    const cancel = () => {
      if (!waiting.has(id)) return;
      w.terminate();
      worker = null;
      for (const p of waiting.values()) p.reject(signal?.reason);
      waiting.clear();
    };
    signal?.addEventListener('abort', cancel);
    return new Promise<Reply | null>((resolve, reject) => {
      waiting.set(id, {
        resolve: (m) => {
          // The worker loaded but could not start the geometry kernel. Stop using it and run on the main thread.
          if (!m.ok && m.error === WORKER_UNAVAILABLE) {
            fail();
            reject(new Error(WORKER_UNAVAILABLE));
            return;
          }
          resolve(m);
        },
        reject,
        ...(onProgress ? { onProgress } : {}),
      });
      const { message, transfer } = pack(payload);
      try {
        w.postMessage({ id, ...message }, transfer);
      } catch {
        waiting.delete(id);
        reject(new Error(WORKER_UNAVAILABLE));
      }
    }).finally(() => signal?.removeEventListener('abort', cancel));
  };
}

interface JobReply extends WorkerReply {
  result?: unknown;
}

/**
 * Make a runner for a worker that takes one job per message. Gives null when no worker can run, so the caller does
 * the job itself. `transfer` hands memory over to the worker, and the caller loses it.
 */
export function createJobRunner<Job>(
  start: () => Worker,
  extra: Record<string, unknown> = {},
): (job: Job, transfer?: ArrayBuffer[]) => Promise<{ result: unknown } | null> {
  const rpc = createWorkerRpc<{ job: Job; transfer: ArrayBuffer[] }, JobReply>(start, ({ job, transfer }) => ({
    message: { ...extra, job },
    transfer,
  }));
  return async (job, transfer = []) => {
    let reply: JobReply | null;
    try {
      reply = await rpc({ job, transfer });
    } catch (err) {
      if (err instanceof Error && err.message === WORKER_UNAVAILABLE) return null;
      throw err;
    }
    if (!reply) return null;
    if (!reply.ok) throw new Error(reply.error ?? 'The background worker failed.');
    return { result: reply.result };
  };
}

/** The memory blocks inside a value, to hand them over to another thread without a copy. */
export function buffersIn(value: unknown, found = new Set<ArrayBuffer>()): ArrayBuffer[] {
  if (ArrayBuffer.isView(value)) {
    if (value.buffer instanceof ArrayBuffer) found.add(value.buffer);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) if (v && typeof v === 'object') buffersIn(v, found);
  }
  return [...found];
}
