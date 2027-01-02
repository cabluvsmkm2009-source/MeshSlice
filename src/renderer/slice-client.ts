import wasmUrl from 'manifold-3d/manifold.wasm?url';
import type { SliceStats } from '../core/slicer';
import type { HeightRange, ObjectSettings, PrintSettings } from '../core/types';
import type { PaintTriangles, SupportPaintGroup } from '../core/paint';
import { createWorkerRpc, WORKER_UNAVAILABLE, type WorkerProgress, type WorkerReply } from './worker-rpc';

export { WORKER_UNAVAILABLE };

export interface MeshData {
  positions: Float32Array;
  indices: Uint32Array;
}

export interface SliceJob {
  objects: (MeshData & {
    id: string;
    name: string;
    settings?: Partial<ObjectSettings>;
    heightRanges?: HeightRange[];
    color?: string;
    paint?: PaintTriangles[];
    supportPaint?: SupportPaintGroup[];
    seamPaint?: Float32Array;
    fuzzyPaint?: Float32Array;
    negative?: boolean;
    modifier?: boolean;
    hostId?: string;
  })[];
  blockers: MeshData[];
  settings: PrintSettings;
}

interface SliceReply extends WorkerReply {
  gcode?: string;
  stats?: SliceStats;
}

const rpc = createWorkerRpc<SliceJob, SliceReply>(
  () => new Worker(new URL('./slice-worker.ts', import.meta.url)),
  (job) => {
    const transfer: Transferable[] = [];
    for (const o of job.objects) {
      transfer.push(o.positions.buffer, o.indices.buffer);
      for (const g of o.paint ?? []) transfer.push(g.positions.buffer);
      for (const g of o.supportPaint ?? []) transfer.push(g.positions.buffer);
      if (o.seamPaint) transfer.push(o.seamPaint.buffer);
      if (o.fuzzyPaint) transfer.push(o.fuzzyPaint.buffer);
    }
    for (const b of job.blockers) transfer.push(b.positions.buffer, b.indices.buffer);
    return { message: { wasmUrl, ...job }, transfer };
  },
);

/**
 * Slice in a background worker so the window stays responsive.
 * An aborted signal ends the worker at once.
 * Returns null when no worker can start; throws a real slice error as an Error.
 */
export async function sliceInWorker(
  job: SliceJob,
  signal?: AbortSignal,
  onProgress?: (progress: WorkerProgress) => void,
): Promise<{ gcode: string; stats: SliceStats } | null> {
  const m = await rpc(job, signal, onProgress);
  if (!m) return null;
  if (m.ok && m.gcode && m.stats) return { gcode: m.gcode, stats: m.stats };
  throw new Error(m.error ?? 'Slicing failed.');
}
