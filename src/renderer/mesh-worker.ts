import Module from 'manifold-3d';
import { setKernel } from '../core/kernel';
import { runMeshJob, type MeshJob } from './mesh-jobs';
import { buffersIn, WORKER_UNAVAILABLE } from './worker-rpc';

let ready: Promise<void> | null = null;

function initKernel(url: string): Promise<void> {
  return Module({ locateFile: () => url }).then((wasm) => {
    wasm.setup();
    setKernel(wasm);
  });
}

self.onmessage = async (e: MessageEvent<{ id: number; wasmUrl: string; job: MeshJob }>) => {
  const { id, wasmUrl, job } = e.data;
  const post = (reply: Record<string, unknown>, transfer: Transferable[] = []) =>
    (self as unknown as Worker).postMessage({ id, ...reply }, transfer);
  try {
    ready ??= initKernel(wasmUrl);
    await ready;
  } catch {
    ready = null;
    // Tell the window that the geometry kernel did not start; it then does the work itself.
    post({ ok: false, error: WORKER_UNAVAILABLE });
    return;
  }
  try {
    const result = runMeshJob(job as never);
    post({ ok: true, result }, buffersIn(result));
  } catch (err) {
    post({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
