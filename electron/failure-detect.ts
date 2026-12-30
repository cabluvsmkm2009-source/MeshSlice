// Look for a failed print in a camera picture, on this computer and without an account.
// The model comes from the Obico project (AGPL-3.0). It is not part of MeshSlice: the person
// downloads it, and it stays a separate file in the app data folder.
import { Worker } from 'node:worker_threads';
import type { FailureCheckResult, FailureModelInfo, PrinterActionResult } from '../src/shared/api';
import { ModelFile, type ModelSource } from './model-file';

export const FAILURE_MODEL = {
  url: 'https://github.com/TheSpaghettiDetective/obico-server/releases/download/ml-models-2026-11-23/model-weights-5a6b1be1fa.onnx',
  file: 'obico-failure-5a6b1be1fa.onnx',
  size: 202_223_918,
  sha256: '0a6ebd8e30dbf6a450c50f9c0a5406f04ba7eb1c99fd5996e888c78bb383b9aa',
};
/** Width and height of the picture the model takes. */
export const MODEL_SIZE = 416;
const CHECK_MS = 60_000;

export interface FailureHost {
  /** Folder for the model file. */
  folder: string;
  /** Bundled failure-worker.cjs. */
  worker: string;
  /** Folder with the ONNX Runtime files. */
  wasmDir: string;
  /** Decode a JPEG or PNG, stretch it to size x size and return BGRA bytes. null when it cannot be read. */
  decode: (image: Buffer, size: number) => Uint8Array | null;
}

/** BGRA bytes to RGB planes with values from 0 to 1. */
export function toPlanes(bgra: Uint8Array, size: number): Float32Array {
  const n = size * size;
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    out[i] = bgra[i * 4 + 2] / 255;
    out[n + i] = bgra[i * 4 + 1] / 255;
    out[2 * n + i] = bgra[i * 4] / 255;
  }
  return out;
}

export class FailureDetector {
  private worker: Worker | null = null;
  private nextId = 1;
  private waiting = new Map<number, (r: FailureCheckResult) => void>();

  private model: ModelFile;

  constructor(
    private host: FailureHost,
    model: ModelSource = FAILURE_MODEL,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.model = new ModelFile(host.folder, model, { model: 'failure detection model', site: 'GitHub' }, fetchImpl);
  }

  info(): Promise<FailureModelInfo> {
    return this.model.info();
  }

  download(onProgress: (part: number) => void): Promise<PrinterActionResult> {
    return this.model.download(onProgress);
  }

  async remove(): Promise<void> {
    this.stop();
    await this.model.remove();
  }

  /** Score one picture given as a data URL. */
  async check(dataUrl: string): Promise<FailureCheckResult> {
    if (!(await this.info()).installed) return { ok: false, error: 'Download the failure detection model first.' };
    const image = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
    const pixels = this.host.decode(image, MODEL_SIZE);
    if (!pixels) return { ok: false, error: 'The camera picture could not be read.' };
    const worker = this.start();
    const id = this.nextId++;
    const planes = toPlanes(pixels, MODEL_SIZE);
    const res = await new Promise<FailureCheckResult>((resolve) => {
      const timer = setTimeout(() => {
        this.stop();
        resolve({ ok: false, error: 'The camera check took too long.' });
      }, CHECK_MS);
      this.waiting.set(id, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      worker.postMessage({ id, planes, size: MODEL_SIZE }, [planes.buffer as ArrayBuffer]);
    });
    return res.ok ? { ...res, dataUrl } : res;
  }

  private start(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(this.host.worker, { workerData: { model: this.model.file, wasmDir: this.host.wasmDir } });
    this.worker = w;
    w.on('message', (m: { id: number; score?: number; error?: string }) => {
      const done = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      done?.(
        typeof m.score === 'number'
          ? { ok: true, score: m.score }
          : { ok: false, error: `The camera check failed: ${m.error ?? 'unknown reason'}` },
      );
    });
    const gone = () => {
      if (this.worker === w) this.stop();
    };
    w.on('error', gone);
    w.on('exit', gone);
    return w;
  }

  /** End the worker and free its memory. */
  stop(): void {
    const w = this.worker;
    this.worker = null;
    for (const done of this.waiting.values()) done({ ok: false, error: 'The camera check stopped.' });
    this.waiting.clear();
    void w?.terminate();
  }
}
