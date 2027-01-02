// Mesh work in a background worker, so the window keeps answering. Without a worker (tests) it runs right here.
import type { Manifold } from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { trianglesOfManifold } from '../core/direct';
import { meshKey } from '../core/lazySolid';
import { thinWallWarnings } from '../core/plate';
import { checkPlateModels, type AnalysisMapKind, type PlateCheck, type PlateModel, type PreflightSettings } from '../core/preflight';
import { deserializeProject, serializeProject, type LoadedProject } from '../core/project';
import {
  analyzeMesh,
  closeForSlice,
  repairTriangles,
  solidFromTriangles,
  type MeshReport,
  type RepairInfo,
  type RepairOptions,
} from '../core/repair';
import { parse3mf, type ThreeMfImport } from '../core/threemf';
import { manifoldPositions } from '../core/stl';
import type { PrintSettings } from '../core/types';
import type { ViewMesh } from '../core/viewMesh';
import { makeRecoveryText } from '../shared/recovery';
import { parseModelFile } from './io';
import {
  packSolidsInSteps,
  solidFromData,
  unpackSolids,
  type MeshJob,
  type MeshResults,
  type ProjectData,
  type SolidData,
} from './mesh-jobs';
import { buffersIn, createJobRunner } from './worker-rpc';

const run = createJobRunner<MeshJob>(() => new Worker(new URL('./mesh-worker.ts', import.meta.url)), { wasmUrl });
const inWorker = run as <K extends MeshJob['kind']>(
  job: Extract<MeshJob, { kind: K }>,
  transfer?: ArrayBuffer[],
) => Promise<{ result: MeshResults[K] } | null>;

/** Mesh checks and 3D view triangles of solids that did not change, by meshKey. */
const reports = new WeakMap<object, MeshReport>();
const views = new WeakMap<object, ViewMesh>();

/** Triangles for the 3D view that came with an import. They are kept only once: the view owns them from then on. */
export function takeViewMesh(solid: Manifold): ViewMesh | undefined {
  const key = meshKey(solid);
  const view = views.get(key);
  views.delete(key);
  return view;
}

function keep(data: SolidData | null): RepairInfo | null {
  if (!data) return null;
  const manifold = solidFromData(data);
  const key = data.mesh.positions;
  reports.set(key, data.report);
  views.set(key, data.view);
  return { ...data.repair, manifold };
}

/** Read an STL or OBJ file and close its mesh. Null when it does not enclose anything. */
export async function readModelFile(
  file: { name: string; ext: string; data: Uint8Array },
  opts?: { forSlice?: boolean },
): Promise<RepairInfo | null> {
  const done = await inWorker({
    kind: 'file',
    name: file.name,
    ext: file.ext,
    data: file.data,
    ...(opts?.forSlice ? { forSlice: true } : {}),
  });
  if (done) return keep(done.result);
  const soup = parseModelFile(file);
  return opts?.forSlice ? closeForSlice(soup) : solidFromTriangles(soup);
}

export interface Read3mf {
  file: ThreeMfImport;
  /** One closed solid for each object of the file, or null. */
  solids: (RepairInfo | null)[];
}

export async function read3mf(file: { name: string; data: Uint8Array }, opts?: { forSlice?: boolean }): Promise<Read3mf> {
  const done = await inWorker({ kind: '3mf', name: file.name, data: file.data, ...(opts?.forSlice ? { forSlice: true } : {}) });
  if (done) return { file: done.result.file, solids: done.result.solids.map(keep) };
  const parsed = parse3mf(file.data, file.name);
  return solidsOf3mf(parsed, opts);
}

export async function solidsOf3mf(file: ThreeMfImport, opts?: { forSlice?: boolean }): Promise<Read3mf> {
  return {
    file,
    solids: await closeMeshes(
      file.objects.map((o) => o.positions),
      opts,
    ),
  };
}

/** Close triangle meshes, one solid for each. */
export async function closeMeshes(soups: Float32Array[], opts?: { forSlice?: boolean }): Promise<(RepairInfo | null)[]> {
  const done = await inWorker({ kind: 'solids', soups, ...(opts?.forSlice ? { forSlice: true } : {}) });
  return done ? done.result.map(keep) : soups.map((soup) => repairTriangles(soup, opts));
}

/** Repair triangle meshes with options: weld fine cracks or build a new surface. */
export async function repairMeshes(soups: Float32Array[], options?: RepairOptions): Promise<(RepairInfo | null)[]> {
  const done = await inWorker({ kind: 'repair', soups, ...(options ? { options } : {}) });
  return done ? done.result.map(keep) : soups.map((soup) => repairTriangles(soup, options));
}

/** Mesh checks of solids. A solid that did not change is not checked again. */
export async function meshReports(solids: Manifold[]): Promise<MeshReport[]> {
  const todo = [...new Map(solids.filter((s) => !reports.has(meshKey(s))).map((s) => [meshKey(s), s])).values()];
  if (todo.length) {
    const meshes = todo.map((s) => manifoldPositions(s));
    const done = await inWorker({ kind: 'reports', meshes }, buffersIn(meshes));
    const found = done?.result ?? todo.map((s) => analyzeMesh(trianglesOfManifold(s)));
    todo.forEach((s, i) => reports.set(meshKey(s), found[i]));
  }
  return solids.map((s) => reports.get(meshKey(s)) as MeshReport);
}

/** Warnings about walls that are too thin to print well. */
export async function thinWalls(models: { name: string; manifold: Manifold }[], settings: PrintSettings): Promise<string[]> {
  const meshes = models.filter((m) => !m.manifold.isEmpty()).map(({ name, manifold }) => ({ name, mesh: manifoldPositions(manifold) }));
  const done = await inWorker({ kind: 'thinWalls', models: meshes, settings }, buffersIn(meshes));
  return done ? done.result : thinWallWarnings(models, settings);
}

/** The checks before slicing, for all models of a plate. */
export async function checkModels(models: PlateModel[], settings: PreflightSettings, map: AnalysisMapKind | 'none'): Promise<PlateCheck> {
  const done = await inWorker({ kind: 'preflight', models, settings, map });
  return done ? done.result : checkPlateModels(models, settings, map);
}

/** Project file bytes. With a recovery name it is the text of the recovery copy. */
export async function projectBytes({ objects, settings, extra }: ProjectData, recoveryName?: string): Promise<Uint8Array | string> {
  const packed = await packSolidsInSteps({ objects, otherPlates: extra.otherPlates });
  const meshes = [packed.objects, ...(packed.otherPlates ?? []).map((p) => p.objects)]
    .flat()
    .flatMap((o) => [o.manifold, o.base, o.cadSolid]);
  const project = {
    objects: packed.objects,
    settings,
    extra: { ...extra, ...(packed.otherPlates ? { otherPlates: packed.otherPlates } : {}) },
  } as ProjectData;
  const done = await inWorker({ kind: 'save', project, ...(recoveryName === undefined ? {} : { recoveryName }) }, buffersIn(meshes));
  if (done) return done.result;
  const text = serializeProject(objects, settings, extra);
  return recoveryName === undefined ? text : makeRecoveryText(recoveryName, text);
}

export async function readProject(text: string): Promise<LoadedProject> {
  const done = await inWorker({ kind: 'open', text });
  if (!done) return deserializeProject(text);
  for (const { mesh, view } of done.result.views) views.set(mesh.positions, view);
  return unpackSolids(done.result.project);
}
