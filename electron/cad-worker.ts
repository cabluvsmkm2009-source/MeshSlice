// Runs the CAD engine in its own thread, so the app stays responsive while a part is built.
import { parentPort, workerData } from 'node:worker_threads';
import initOpenCascade from 'replicad-opencascadejs';
import { buildPart, FeatureError, meshPart, readStep, startKernel, writeStep } from './cad-kernel';
import type { CadJob } from './cad-host';

const { wasm } = workerData as { wasm: string };
const init = initOpenCascade as unknown as (options: object) => Promise<Parameters<typeof startKernel>[0]>;

const quiet = () => undefined;
const ready = init({ locateFile: () => wasm, print: quiet, printErr: quiet }).then(startKernel);
// The first job reports the reason when the engine cannot start.
ready.catch(quiet);

async function run(job: CadJob): Promise<unknown> {
  if (job.op === 'build') return meshPart(buildPart(job.features));
  if (job.op === 'export') return writeStep(job.items);
  return (await readStep(job.data)).map((brep) => ({
    brep,
    mesh: meshPart(buildPart([{ id: 'f1', kind: 'import', brep, source: '' }])),
  }));
}

/** Jobs run one after another: some of them wait for a file in the middle. */
let last: Promise<void> = Promise.resolve();
parentPort!.on('message', ({ id, job }: { id: number; job: CadJob }) => {
  last = last.then(async () => {
    try {
      await ready;
      parentPort!.postMessage({ id, value: await run(job) });
    } catch (e) {
      // OpenCascade throws plain numbers and objects that mean nothing to people.
      const error = e instanceof Error && e.constructor.name !== 'WebAssembly.Exception' ? e.message : 'The CAD engine could not do this.';
      parentPort!.postMessage({ id, error, ...(e instanceof FeatureError ? { featureId: e.featureId } : {}) });
    }
  });
});
