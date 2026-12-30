// Runs the image model for one picture in its own thread, so the app stays responsive.
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';
import * as ort from 'onnxruntime-web/wasm';

const { model, wasmDir, planes, size } = workerData as { model: string; wasmDir: string; planes: Float32Array[]; size: number };
ort.env.wasm.wasmPaths = pathToFileURL(wasmDir + path.sep).href;
ort.env.wasm.numThreads = 1;

async function read(): Promise<Float32Array[]> {
  const session = await ort.InferenceSession.create(await fs.readFile(model), { executionProviders: ['wasm'] });
  const pieces: Float32Array[] = [];
  for (const p of planes) {
    const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', p, [1, 3, size, size]) });
    pieces.push(Float32Array.from(out[session.outputNames[0]].data as Float32Array));
  }
  return pieces;
}

read().then(
  (pieces) => parentPort!.postMessage({ pieces }),
  (e) => parentPort!.postMessage({ error: e instanceof Error ? e.message : String(e) }),
);
