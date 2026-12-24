// Shared background worker plumbing: one worker per call site, request ids and the fallback signal.

/** Error message used when no worker can start; the caller then runs the work on the main thread. */
export const WORKER_UNAVAILABLE = 'WORKER_UNAVAILABLE';

export interface WorkerReply {
  id: number;
  ok: boolean;
  error?: string;
}

interface Pending<Reply> {
  resolve: (m: Reply) => void;
  reject: (e: Error) => void;
}

/**
 * Make a request function for one worker. The worker starts on the first call.
 * A request resolves to null when no worker can run here (tests), so the caller works on the main thread.
 * Keep `start` as `() => new Worker(new URL('./worker.ts', import.meta.url))` so the bundler finds the worker.
 */
export function createWorkerRpc<Payload, Reply extends WorkerReply>(
  start: () => Worker,
  pack: (payload: Payload) => { message: Record<string, unknown>; transfer: Transferable[] },
): (payload: Payload) => Promise<Reply | null> {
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

  return (payload) => {
    const w = getWorker();
    if (!w) return Promise.resolve(null);
    const id = ++seq;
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
      });
      const { message, transfer } = pack(payload);
      try {
        w.postMessage({ id, ...message }, transfer);
      } catch {
        waiting.delete(id);
        reject(new Error(WORKER_UNAVAILABLE));
      }
    });
  };
}
