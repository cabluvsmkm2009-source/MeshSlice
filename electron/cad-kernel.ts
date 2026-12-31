// The exact CAD engine: OpenCascade (WebAssembly) driven through replicad. Curves stay true curves here;
// triangles are only made for the 3D view and the slicer. It runs in a worker thread (cad-worker.ts).
import * as rc from 'replicad';
import type { CadFeature, PartMesh } from '../src/core/cadPart';
import type { CadExportItem } from '../src/shared/api';
import { buildPartFromCache, partEdges, partFaces } from './cad-kernel-features';
import { volumeOf } from './cad-kernel-shape';
import { getOc, setOc } from './cad-kernel-state';
import type { Named, Oc } from './cad-kernel-types';

export { FeatureError } from './cad-kernel-types';

export function startKernel(instance: Oc): void {
  setOc(instance);
  rc.setOC(instance);
}

export function buildPart(features: CadFeature[]): Named {
  return buildPartFromCache(features);
}

/** Triangles, faces and edges of a part for the 3D view and the slicer. */
export function meshPart(part: Named): PartMesh {
  const faces = partFaces(part);
  // Fine enough for printing: at most 0.02 mm away from the true curve.
  const mesh = part.shape.mesh({ tolerance: 0.02, angularTolerance: 0.2 });
  const order = new Map(part.shape.faces.map((f, i) => [f.hashCode, i]));
  const tris = mesh.triangles;
  const positions = new Float32Array(tris.length * 3);
  const triFace = new Uint32Array(tris.length / 3);
  tris.forEach((v, i) => positions.set(mesh.vertices.slice(v * 3, v * 3 + 3), i * 3));
  for (const g of mesh.faceGroups) triFace.fill(order.get(g.faceId) ?? 0, g.start / 3, (g.start + g.count) / 3);
  return {
    positions,
    triFace,
    volume: volumeOf(part.shape),
    faces: faces.map(({ shape: _s, names: _n, ...f }) => f),
    edges: partEdges(part).map(({ shape: _s, sides: _d, ...e }) => e),
  };
}

// ---- STEP files ----

function solidsOf(shape: rc.AnyShape): rc.AnyShape[] {
  return [...rc.iterTopo(shape.wrapped, 'solid')].map((s) => rc.cast(rc.downcast(s)));
}

/** Every solid of a STEP file as a feature that keeps its exact curves. */
export async function readStep(data: Uint8Array): Promise<string[]> {
  const shape = await rc.importSTEP(new Blob([data as Uint8Array<ArrayBuffer>]));
  return solidsOf(shape).map((s) => s.serialize());
}

export async function writeStep(items: CadExportItem[]): Promise<string> {
  const oc = getOc();
  const shapes = [];
  for (const it of items) {
    let shape: rc.AnyShape;
    if (it.features) shape = buildPart(it.features).shape;
    else {
      const all = solidsOf(await rc.importSTEP(new Blob([it.facets!])));
      shape = all.length === 1 ? all[0] : rc.makeCompound(all);
    }
    if (it.matrix) {
      const m = it.matrix;
      const t = new oc.gp_Trsf();
      t.SetValues(m[0], m[4], m[8], m[12], m[1], m[5], m[9], m[13], m[2], m[6], m[10], m[14]);
      shape = rc.cast(rc.downcast(new oc.BRepBuilderAPI_Transform(shape.wrapped, t, true, false).Shape()));
    }
    shapes.push({ shape, name: it.name, color: it.color });
  }
  const session = new oc.XSControl_WorkSession();
  const writer = new oc.STEPCAFControl_Writer(session, false);
  writer.SetColorMode(true);
  writer.SetNameMode(true);
  oc.Interface_Static.SetIVal('write.surfacecurve.mode', 1);
  oc.Interface_Static.SetIVal('write.step.assembly', 2);
  // AP214 is the version that the most CAD programs read.
  oc.Interface_Static.SetIVal('write.step.schema', 4);
  const doc = rc.createAssembly(shapes as never);
  const file = 'export.step';
  if (!writer.Perform(doc.wrapped, file, new oc.Message_ProgressRange())) throw new Error('The STEP file could not be written.');
  const text = new TextDecoder().decode(oc.FS.readFile(`/${file}`));
  oc.FS.unlink(`/${file}`);
  return text;
}
