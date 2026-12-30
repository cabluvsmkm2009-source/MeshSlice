// Fix this print: read the camera picture of a failed print, on this computer and without an account.
// The image model is CLIP by OpenAI. It is not part of MeshSlice: the person downloads it.
import { Worker } from 'node:worker_threads';
import { judgePicture, PICTURE_COLUMNS, PICTURE_ROWS } from '../src/core/pictureProblem';
import type { FailureModelInfo, PictureReadResult, PrinterActionResult } from '../src/shared/api';
import { ModelFile, type ModelSource } from './model-file';

export const PICTURE_MODEL: ModelSource = {
  url: 'https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/6b7c523703ae26e39be4b03774966f8571c7f523/onnx/vision_model_quantized.onnx',
  file: 'clip-vit-base-patch32-583fd1110a.onnx',
  size: 89_117_001,
  sha256: '583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299',
};
/** Width and height of the picture the model takes. */
export const PICTURE_SIZE = 224;
const READ_MS = 120_000;
// Average and spread of the pictures CLIP learned from: red, green, blue.
const MEAN = [0.48145466, 0.4578275, 0.40821073];
const SPREAD = [0.26862954, 0.26130258, 0.27577711];

export interface PictureHost {
  /** Folder for the model file. */
  folder: string;
  /** Bundled picture-worker.cjs. */
  worker: string;
  /** Folder with the ONNX Runtime files. */
  wasmDir: string;
  /** Cut a JPEG or PNG into columns x rows pieces, each stretched to size x size, as BGRA bytes. null when it cannot be read. */
  pieces: (image: Buffer, columns: number, rows: number, size: number) => Uint8Array[] | null;
}

/** BGRA bytes to the RGB planes CLIP takes. */
export function clipPlanes(bgra: Uint8Array, size: number): Float32Array {
  const n = size * size;
  const out = new Float32Array(n * 3);
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < n; i++) out[c * n + i] = (bgra[i * 4 + 2 - c] / 255 - MEAN[c]) / SPREAD[c];
  }
  return out;
}

export class PictureReader {
  private model: ModelFile;
  private running = new Set<Worker>();

  constructor(
    private host: PictureHost,
    model: ModelSource = PICTURE_MODEL,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.model = new ModelFile(host.folder, model, { model: 'image model', site: 'Hugging Face' }, fetchImpl);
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

  /** Name the problem in one picture given as a data URL. */
  async read(dataUrl: unknown): Promise<PictureReadResult> {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) return { ok: false, error: 'There is no picture to read.' };
    if (!(await this.info()).installed) return { ok: false, error: 'Download the image model first.' };
    const image = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
    const pieces = this.host.pieces(image, PICTURE_COLUMNS, PICTURE_ROWS, PICTURE_SIZE);
    if (!pieces) return { ok: false, error: 'The camera picture could not be read.' };
    const res = await this.run(pieces.map((p) => clipPlanes(p, PICTURE_SIZE)));
    if (!Array.isArray(res)) return { ok: false, error: res.error };
    const answer = judgePicture(res);
    return answer ? { ok: true, ...answer } : { ok: false, error: 'The image model gave no usable answer.' };
  }

  /** One worker for one picture: a failed print is rare, so the memory is free again right after it. */
  private run(planes: Float32Array[]): Promise<Float32Array[] | { error: string }> {
    return new Promise((resolve) => {
      const w = new Worker(this.host.worker, {
        workerData: { model: this.model.file, wasmDir: this.host.wasmDir, planes, size: PICTURE_SIZE },
      });
      this.running.add(w);
      const end = (r: Float32Array[] | { error: string }) => {
        clearTimeout(timer);
        this.running.delete(w);
        resolve(r);
        void w.terminate();
      };
      const timer = setTimeout(() => end({ error: 'Reading the picture took too long.' }), READ_MS);
      w.on('message', (m: { pieces?: Float32Array[]; error?: string }) =>
        end(m.pieces ?? { error: `The picture could not be read: ${m.error ?? 'unknown reason'}` }),
      );
      w.on('error', (e) => end({ error: `The picture could not be read: ${e.message}` }));
      w.on('exit', () => end({ error: 'Reading the picture stopped.' }));
    });
  }

  /** End running work and free its memory. */
  stop(): void {
    for (const w of this.running) void w.terminate();
  }
}
