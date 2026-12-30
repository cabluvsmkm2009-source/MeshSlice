// A model file that the person downloads by button. It is checked against a known SHA-256 sum before use.
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FailureModelInfo, PrinterActionResult } from '../src/shared/api';

export interface ModelSource {
  url: string;
  file: string;
  size: number;
  sha256: string;
}

export class ModelFile {
  private downloading: Promise<PrinterActionResult> | null = null;

  constructor(
    private folder: string,
    private model: ModelSource,
    /** Names for messages: the model, and the site it comes from. */
    private names: { model: string; site: string },
    private fetchImpl: typeof fetch = fetch,
  ) {}

  get file(): string {
    return path.join(this.folder, this.model.file);
  }

  async info(): Promise<FailureModelInfo> {
    const st = await fs.stat(this.file).catch(() => null);
    return { installed: st?.size === this.model.size, sizeBytes: this.model.size };
  }

  download(onProgress: (part: number) => void): Promise<PrinterActionResult> {
    this.downloading ??= this.fetchModel(onProgress).finally(() => (this.downloading = null));
    return this.downloading;
  }

  async remove(): Promise<void> {
    await fs.rm(this.file, { force: true });
  }

  private async fetchModel(onProgress: (part: number) => void): Promise<PrinterActionResult> {
    if ((await this.info()).installed) return { ok: true };
    const part = `${this.file}.part`;
    try {
      await fs.mkdir(this.folder, { recursive: true });
      const res = await this.fetchImpl(this.model.url, { signal: AbortSignal.timeout(30 * 60_000) }).catch(() => null);
      if (!res?.ok || !res.body) throw new Error(`${this.names.site} did not send the file. Check the internet connection and try again.`);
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
      return { ok: false, error: `The ${this.names.model} was not installed. ${e instanceof Error ? e.message : String(e)}` };
    }
  }
}
