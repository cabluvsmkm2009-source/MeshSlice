import Module from 'manifold-3d';
import { setKernel } from '../core/kernel';
import { manifoldFromTriangles } from '../core/stl';
import { slice, type SliceStats } from '../core/slicer';
import type { WorkerProgress } from './worker-rpc';
import type { HeightRange, ObjectSettings, PrintSettings } from '../core/types';
import type { PaintTriangles, SupportPaintGroup } from '../core/paint';

interface MeshData {
  positions: Float32Array;
  indices: Uint32Array;
}

interface SliceRequest {
  id: number;
  wasmUrl: string;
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

interface SliceReply {
  id: number;
  ok?: boolean;
  gcode?: string;
  stats?: SliceStats;
  error?: string;
  progress?: WorkerProgress;
}

let ready: Promise<void> | null = null;

function initKernel(url: string): Promise<void> {
  return Module({ locateFile: () => url }).then((wasm) => {
    wasm.setup();
    setKernel(wasm);
  });
}

self.onmessage = async (e: MessageEvent<SliceRequest>) => {
  const req = e.data;
  const reply = (res: Omit<SliceReply, 'id'>) => (self as unknown as Worker).postMessage({ id: req.id, ...res });
  try {
    if (!ready) ready = initKernel(req.wasmUrl);
    await ready;
    let sent = -1;
    const progress = (p: WorkerProgress) => reply({ progress: p });
    const objects = req.objects.map((o) => {
      const manifold = manifoldFromTriangles(o.positions, o.indices);
      if (!manifold) throw new Error(`Object "${o.name}" is not a closed solid.`);
      return {
        id: o.id,
        name: o.name,
        manifold,
        settings: o.settings,
        heightRanges: o.heightRanges,
        color: o.color,
        paint: o.paint,
        supportPaint: o.supportPaint,
        seamPaint: o.seamPaint,
        fuzzyPaint: o.fuzzyPaint,
        negative: o.negative,
        modifier: o.modifier,
        hostId: o.hostId,
      };
    });
    const blockers = req.blockers.map((b) => {
      const manifold = manifoldFromTriangles(b.positions, b.indices);
      if (!manifold) throw new Error('A support blocker is not a closed solid.');
      return manifold;
    });
    // Layer messages are small, but a thin layer height makes many of them: skip near copies.
    const res = slice(objects, req.settings, blockers, (fraction, label) => {
      if (fraction < 1 && fraction - sent < 0.01) return;
      sent = fraction;
      progress({ fraction, label });
    });
    reply({ ok: true, gcode: res.gcode, stats: res.stats });
  } catch (err) {
    reply({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
