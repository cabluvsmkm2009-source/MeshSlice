import type { Manifold } from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { applyShapeOp, type HollowOptions, type ShapeOpKind } from '../core/shapeOps';
import { manifoldFromTriangles, manifoldPositions } from '../core/stl';
import { createWorkerRpc, WORKER_UNAVAILABLE, type WorkerReply } from './worker-rpc';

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

/** Run a shape operation on a world solid, off the main thread when possible, and keep the old base height. */
export async function shapeOpWorld(kind: ShapeOpKind, world: Manifold, amount: number, drain?: HollowOptions): Promise<Manifold> {
  let result: Manifold | null = null;
  try {
    const { positions, indices } = manifoldPositions(world);
    const res = await shapeOpInWorker(
      kind,
      amount,
      positions,
      indices,
      drain ? { diameter: drain.drainDiameter ?? 0, count: drain.drainCount } : undefined,
    );
    if (res) {
      result = manifoldFromTriangles(res.positions, res.indices);
      if (!result) throw new Error('The result is not a closed solid.');
    }
  } catch (err) {
    if (!(err instanceof Error && err.message === WORKER_UNAVAILABLE)) throw err;
  }
  if (!result) result = applyShapeOp(kind, world, amount, drain);
  if (result.isEmpty()) throw new Error('The result is empty. Use a smaller size or wall.');
  // Expanding shapes such as thicken grow below the old bottom: keep the model at its old base height.
  const baseZ = world.boundingBox().min[2];
  const grown = result.boundingBox();
  if (Math.abs(grown.min[2] - baseZ) > 1e-9) {
    const seated = result.translate([0, 0, baseZ - grown.min[2]]);
    result.delete();
    result = seated;
  }
  return result;
}
