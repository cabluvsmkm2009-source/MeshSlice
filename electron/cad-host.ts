// Starts the CAD engine worker, sends it jobs and stops it when a job hangs.
import { Worker } from 'node:worker_threads';
import type { CadBuildResult, CadExportItem, CadExportResult, CadImportResult } from '../src/shared/api';
import type { CadFeature, PartMesh } from '../src/core/cadPart';

export type CadJob =
  | { op: 'build'; features: CadFeature[] }
  | { op: 'import'; data: Uint8Array }
  | { op: 'export'; items: CadExportItem[] };

interface Answer {
  value?: unknown;
  error?: string;
  featureId?: string;
}

const JOB_MS = 90_000;
/** The engine keeps the memory of old shapes, so it starts again after this many jobs. */
const MAX_JOBS = 200;

export class CadEngine {
  private worker: Worker | null = null;
  private jobs = 0;
  private nextId = 1;
  private waiting = new Map<number, (a: Answer) => void>();

  /** Paths of the bundled cad-worker.cjs and the OpenCascade WebAssembly file. */
  constructor(private files: { worker: string; wasm: string }) {}

  async build(features: CadFeature[]): Promise<CadBuildResult> {
    const a = await this.run({ op: 'build', features });
    return a.value ? { ok: true, mesh: a.value as PartMesh } : { ok: false, error: a.error!, featureId: a.featureId };
  }

  async import(data: Uint8Array): Promise<CadImportResult> {
    const a = await this.run({ op: 'import', data });
    return a.value ? { ok: true, parts: a.value as { brep: string; mesh: PartMesh }[] } : { ok: false, error: a.error };
  }

  async export(items: CadExportItem[]): Promise<CadExportResult> {
    const a = await this.run({ op: 'export', items });
    return a.value ? { ok: true, text: a.value as string } : { ok: false, error: a.error };
  }

  private run(job: CadJob): Promise<Answer> {
    if (this.jobs >= MAX_JOBS && this.waiting.size === 0) this.stop();
    const worker = this.start();
    this.jobs++;
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.stop('The CAD engine took too long and was stopped. Try a simpler change.'), JOB_MS);
      this.waiting.set(id, (a) => {
        clearTimeout(timer);
        resolve(a);
      });
      worker.postMessage({ id, job });
    });
  }

  private start(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(this.files.worker, { workerData: { wasm: this.files.wasm } });
    this.worker = w;
    this.jobs = 0;
    w.on('message', ({ id, ...answer }: Answer & { id: number }) => {
      const done = this.waiting.get(id);
      this.waiting.delete(id);
      done?.(answer);
    });
    const gone = () => {
      if (this.worker === w) this.stop();
    };
    w.on('error', gone);
    w.on('exit', gone);
    return w;
  }

  /** End the worker and free its memory. The next job starts a new one. */
  stop(error = 'The CAD engine stopped. Try again.'): void {
    const w = this.worker;
    this.worker = null;
    for (const done of this.waiting.values()) done({ error });
    this.waiting.clear();
    void w?.terminate();
  }
}
