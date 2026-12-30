import { runGcodeJob, type GcodeJob } from './gcode-jobs';
import { buffersIn } from './worker-rpc';

self.onmessage = (e: MessageEvent<{ id: number; job: GcodeJob }>) => {
  const { id, job } = e.data;
  const post = (reply: Record<string, unknown>, transfer: Transferable[] = []) =>
    (self as unknown as Worker).postMessage({ id, ...reply }, transfer);
  try {
    const result = runGcodeJob(job as never);
    post({ ok: true, result }, buffersIn(result));
  } catch (err) {
    post({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
