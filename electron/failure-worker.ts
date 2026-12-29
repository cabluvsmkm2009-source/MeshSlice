// Runs the failure detection model in its own thread, so the app stays responsive.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';
import * as ort from 'onnxruntime-web/wasm';
import { failureScore } from '../src/core/failureScore';

const { model, wasmDir } = workerData as { model: string; wasmDir: string };
ort.env.wasm.wasmPaths = pathToFileURL(wasmDir + path.sep).href;
ort.env.wasm.numThreads = 1;

const ready = (async () => {
  const fs = await import('node:fs/promises');
  return ort.InferenceSession.create(await fs.readFile(model), { executionProviders: ['wasm'] });
})();
// The first request reports the reason when the model cannot be loaded.
ready.catch(() => undefined);

/** Picture as RGB planes with values from 0 to 1, size x size. */
parentPort!.on('message', async (msg: { id: number; planes: Float32Array; size: number }) => {
  try {
    const session = await ready;
    const input = new ort.Tensor('float32', msg.planes, [1, 3, msg.size, msg.size]);
    const out = await session.run({ [session.inputNames[0]]: input });
    const [boxes, confs] = session.outputNames.map((n) => out[n].data as Float32Array);
    parentPort!.postMessage({ id: msg.id, score: failureScore(boxes, confs) });
  } catch (e) {
    parentPort!.postMessage({ id: msg.id, error: e instanceof Error ? e.message : String(e) });
  }
});
