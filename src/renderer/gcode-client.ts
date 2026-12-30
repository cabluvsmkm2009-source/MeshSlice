import { runGcodeJob, type GcodeJob, type GcodeResults } from './gcode-jobs';
import { createJobRunner } from './worker-rpc';

const inWorker = createJobRunner<GcodeJob>(() => new Worker(new URL('./gcode-worker.ts', import.meta.url)));

/** Read G-code in the background worker, or here when no worker can run. */
export async function readGcode<K extends GcodeJob['kind']>(job: Extract<GcodeJob, { kind: K }>): Promise<GcodeResults[K]> {
  const done = await inWorker(job);
  return done ? (done.result as GcodeResults[K]) : runGcodeJob(job);
}
