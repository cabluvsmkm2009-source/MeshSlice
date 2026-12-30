// Look for a failed print in a camera picture, on this computer and without an account.
// The model comes from the Obico project (AGPL-3.0). It is not part of MeshSlice: the person
// downloads it, and it stays a separate file in the app data folder.
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { FailureCheckResult, FailureModelInfo, PrinterActionResult } from '../src/shared/api';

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
  private downloading: Promise<PrinterActionResult> | null = null;

  constructor(
    private host: FailureHost,
    private model = FAILURE_MODEL,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  private get file(): string {
    return path.join(this.host.folder, this.model.file);
  }

  async info(): Promise<FailureModelInfo> {
    const st = await fs.stat(this.file).catch(() => null);
    return { installed: st?.size === this.model.size, sizeBytes: this.model.size };
  }

  download(onProgress: (part: number) => void): Promise<PrinterActionResult> {
    this.downloading ??= this.fetchModel(onProgress).finally(() => (this.downloading = null));
    return this.downloading;
  }

  private async fetchModel(onProgress: (part: number) => void): Promise<PrinterActionResult> {
    if ((await this.info()).installed) return { ok: true };
    const part = `${this.file}.part`;
    try {
      await fs.mkdir(this.host.folder, { recursive: true });
      const res = await this.fetchImpl(this.model.url, { signal: AbortSignal.timeout(30 * 60_000) }).catch(() => null);
      if (!res?.ok || !res.body) throw new Error('GitHub did not send the file. Check the internet connection and try again.');
      const hash = createHash('sha256');
      const out = await fs.open(part, 'w');
      let got = 0;
      let last = 0;
      try {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          got += value.length;
          if (got > this.model.size) break;
          hash.update(value);
          await out.write(value);
          if (Date.now() - last > 200) {
            last = Date.now();
            onProgress(got / this.model.size);
          }
        }
      } finally {
        await out.close();
      }
      if (got !== this.model.size || hash.digest('hex') !== this.model.sha256) {
        throw new Error('The download is not the expected file. Try again.');
      }
      await fs.rename(part, this.file);
      onProgress(1);
      return { ok: true };
    } catch (e) {
      await fs.rm(part, { force: true }).catch(() => undefined);
      return { ok: false, error: `The failure detection model was not installed. ${e instanceof Error ? e.message : String(e)}` };
    }
  }

  async remove(): Promise<void> {
    this.stop();
    await fs.rm(this.file, { force: true });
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
    const w = new Worker(this.host.worker, { workerData: { model: this.file, wasmDir: this.host.wasmDir } });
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
