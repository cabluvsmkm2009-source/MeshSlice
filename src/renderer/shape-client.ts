import wasmUrl from 'manifold-3d/manifold.wasm?url';
import type { ShapeOpKind } from '../core/shapeOps';
import { createWorkerRpc, type WorkerReply } from './worker-rpc';

interface ShapeReply extends WorkerReply {
  positions?: Float32Array;
  indices?: Uint32Array;
}

interface ShapeJob {
  kind: ShapeOpKind;
  amount: number;
  positions: Float32Array;
  indices: Uint32Array;
  drainDiameter?: number;
  drainCount?: number;
}

const rpc = createWorkerRpc<ShapeJob, ShapeReply>(
  () => new Worker(new URL('./shape-worker.ts', import.meta.url)),
  (job) => ({ message: { wasmUrl, ...job }, transfer: [job.positions.buffer, job.indices.buffer] }),
);

/**
 * Run hollow, round or chamfer in a background worker so the window stays responsive.
 * Returns null when no worker can start; throws a real error as an Error.
 */
export async function shapeOpInWorker(
  kind: ShapeOpKind,
  amount: number,
  positions: Float32Array,
  indices: Uint32Array,
  drain?: { diameter: number; count?: number },
): Promise<{ positions: Float32Array; indices: Uint32Array } | null> {
  const m = await rpc({ kind, amount, positions, indices, drainDiameter: drain?.diameter, drainCount: drain?.count });
  if (!m) return null;
  if (m.ok && m.positions && m.indices) return { positions: m.positions, indices: m.indices };
  throw new Error(m.error ?? 'The shape operation failed.');
}
