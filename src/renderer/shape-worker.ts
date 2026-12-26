import Module from 'manifold-3d';
import { setKernel } from '../core/kernel';
import { manifoldFromTriangles, manifoldPositions } from '../core/stl';
import { applyShapeOp, type ShapeOpKind } from '../core/shapeOps';
import { WORKER_UNAVAILABLE } from './worker-rpc';

interface ShapeRequest {
  id: number;
  wasmUrl: string;
  kind: ShapeOpKind;
  amount: number;
  positions: Float32Array;
  indices: Uint32Array;
  drainDiameter?: number;
  drainCount?: number;
}

interface ShapeReply {
  id: number;
  ok: boolean;
  positions?: Float32Array;
  indices?: Uint32Array;
  error?: string;
}

let ready: Promise<void> | null = null;

function initKernel(url: string): Promise<void> {
  return Module({ locateFile: () => url }).then((wasm) => {
    wasm.setup();
    setKernel(wasm);
  });
}

self.onmessage = async (e: MessageEvent<ShapeRequest>) => {
  const req = e.data;
  const reply = (res: Omit<ShapeReply, 'id'>, transfer: Transferable[] = []) =>
    (self as unknown as Worker).postMessage({ id: req.id, ...res }, transfer);
  try {
    if (!ready) ready = initKernel(req.wasmUrl);
    await ready;
  } catch {
    ready = null;
    // Tell the client the kernel did not start; it then runs the shape operation on the main thread.
    reply({ ok: false, error: WORKER_UNAVAILABLE });
    return;
  }
  try {
    const solid = manifoldFromTriangles(req.positions, req.indices);
    if (!solid) throw new Error('The model is not a closed solid.');
    const out = applyShapeOp(req.kind, solid, req.amount, {
      drainDiameter: req.drainDiameter,
      drainCount: req.drainCount,
    });
    if (out.isEmpty()) throw new Error('The result is empty. Use a smaller size or wall.');
    const { positions, indices } = manifoldPositions(out);
    reply({ ok: true, positions, indices }, [positions.buffer, indices.buffer]);
  } catch (err) {
    reply({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
