// Work on meshes that can take seconds: reading files, checking and closing meshes, and reading and writing
// projects. The background worker runs these, so results are plain data that can be sent between threads.
import type { Box, Manifold } from 'manifold-3d';
import { lazySolid, lazySolidAt, type SolidMesh } from '../core/lazySolid';
import { thinWallWarnings } from '../core/plate';
import { checkPlateModels, type AnalysisMapKind, type PlateCheck, type PlateModel, type PreflightSettings } from '../core/preflight';
import { deserializeProject, serializeProject, type LoadedProject, type ProjectExtra, type ProjectObjectInput } from '../core/project';
import { analyzeMesh, repairTriangles, type MeshReport, type RepairInfo, type RepairOptions } from '../core/repair';
import { parse3mf, type ThreeMfImport } from '../core/threemf';
import type { PrintSettings } from '../core/types';
import { viewMesh, type ViewMesh } from '../core/viewMesh';
import { makeRecoveryText } from '../shared/recovery';
import { parseModelFile } from './io';

/** A closed solid as plain data, moved so it stands on the middle of its own zero point. */
export interface SolidData {
  mesh: SolidMesh;
  /** Size and place in the file. */
  box: Box;
  view: ViewMesh;
  report: MeshReport;
  repair: Omit<RepairInfo, 'manifold' | 'report'>;
}

/** A project whose solids are plain meshes. Solids that are the same object stay the same object. */
export interface ProjectData {
  objects: ProjectObjectInput[];
  settings: PrintSettings;
  extra: ProjectExtra;
}

export type MeshJob =
  | { kind: 'file'; name: string; ext: string; data: Uint8Array; forSlice?: boolean }
  | { kind: '3mf'; name: string; data: Uint8Array; forSlice?: boolean }
  | { kind: 'solids'; soups: Float32Array[]; forSlice?: boolean }
  | { kind: 'repair'; soups: Float32Array[]; options?: RepairOptions }
  | { kind: 'reports'; meshes: SolidMesh[] }
  | { kind: 'thinWalls'; models: { name: string; mesh: SolidMesh }[]; settings: PrintSettings }
  | { kind: 'preflight'; models: PlateModel[]; settings: PreflightSettings; map: AnalysisMapKind | 'none' }
  | { kind: 'save'; project: ProjectData; recoveryName?: string }
  | { kind: 'open'; text: string };

export interface MeshResults {
  file: SolidData | null;
  '3mf': { file: ThreeMfImport; solids: (SolidData | null)[] };
  solids: (SolidData | null)[];
  repair: (SolidData | null)[];
  reports: MeshReport[];
  thinWalls: string[];
  preflight: PlateCheck;
  save: Uint8Array;
  /** The project with plain meshes, and the 3D view triangles of each mesh. */
  open: { project: LoadedProject; views: { mesh: SolidMesh; view: ViewMesh }[] };
}

const plainMesh = (solid: Manifold): SolidMesh => {
  const { vertProperties, triVerts, numProp } = solid.getMesh();
  if (numProp === 3) return { positions: vertProperties, indices: triVerts };
  const positions = new Float32Array((vertProperties.length / numProp) * 3);
  for (let i = 0; i < positions.length; i++) positions[i] = vertProperties[Math.floor(i / 3) * numProp + (i % 3)];
  return { positions, indices: triVerts };
};

function solidData(soup: Float32Array, options?: RepairOptions): SolidData | null {
  const made = repairTriangles(soup, options);
  if (!made) return null;
  const { manifold, report, ...repair } = made;
  const { min, max } = manifold.boundingBox();
  const mesh = plainMesh(manifold);
  manifold.delete();
  const move = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, min[2]];
  for (let i = 0; i < mesh.positions.length; i++) mesh.positions[i] -= move[i % 3];
  return {
    mesh,
    box: { min: [...min], max: [...max] } as Box,
    view: viewMesh(mesh),
    report: report ?? analyzeMesh(soupOf(mesh)),
    repair,
  };
}

function soupOf({ positions, indices }: SolidMesh): Float32Array {
  const out = new Float32Array(indices.length * 3);
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i] * 3;
    out[i * 3] = positions[v];
    out[i * 3 + 1] = positions[v + 1];
    out[i * 3 + 2] = positions[v + 2];
  }
  return out;
}

type Swap = (solid: unknown) => unknown;

/** Copy a project with each different solid replaced once. */
function swapSolids<T extends { objects: ProjectObjectInput[]; otherPlates?: { objects: ProjectObjectInput[] }[] }>(
  project: T,
  swap: Swap,
): T {
  const known = new Map<unknown, unknown>();
  const once = (solid: unknown) => {
    if (!known.has(solid)) known.set(solid, swap(solid));
    return known.get(solid) as Manifold;
  };
  const objects = (list: ProjectObjectInput[]) =>
    list.map((o) => ({
      ...o,
      manifold: once(o.manifold),
      ...(o.base ? { base: once(o.base) } : {}),
      ...(o.cadSolid ? { cadSolid: once(o.cadSolid) } : {}),
    }));
  return {
    ...project,
    objects: objects(project.objects),
    ...(project.otherPlates ? { otherPlates: project.otherPlates.map((p) => ({ ...p, objects: objects(p.objects) })) } : {}),
  };
}

/** Replace the solids of a project by their triangles, so the project can go to another thread. */
export const packSolids = <T extends { objects: ProjectObjectInput[] }>(project: T): T =>
  swapSolids(project, (solid) => plainMesh(solid as Manifold));

/** Like packSolids, but yields to the window after each different solid so a big save stays responsive. */
export async function packSolidsInSteps<T extends { objects: ProjectObjectInput[]; otherPlates?: { objects: ProjectObjectInput[] }[] }>(
  project: T,
  yieldNow: () => Promise<void> = () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
): Promise<T> {
  const all = [...project.objects, ...(project.otherPlates ?? []).flatMap((plate) => plate.objects)];
  const unique = new Set<Manifold>();
  for (const object of all) {
    for (const solid of [object.manifold, object.base, object.cadSolid]) {
      if (solid) unique.add(solid);
    }
  }
  const packed = new Map<unknown, SolidMesh>();
  for (const solid of unique) {
    packed.set(solid, plainMesh(solid));
    await yieldNow();
  }
  return swapSolids(project, (solid) => packed.get(solid) as SolidMesh);
}

/** Make solids again from the triangles that packSolids left. */
export const unpackSolids = <T extends { objects: ProjectObjectInput[] }>(project: T): T =>
  swapSolids(project, (mesh) => lazySolid(mesh as SolidMesh));

/** The solid of a result, at its place in the file. Moving it to its own zero point gives back the same triangles. */
export function solidFromData(data: SolidData): Manifold {
  const { min, max } = data.box;
  return lazySolidAt(data.mesh, [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, min[2]], data.box);
}

function run(job: MeshJob): MeshResults[MeshJob['kind']] {
  switch (job.kind) {
    case 'file':
      return solidData(parseModelFile(job), job.forSlice ? { forSlice: true } : undefined);
    case '3mf': {
      const file = parse3mf(job.data, job.name);
      const solids = file.objects.map((o) => solidData(o.positions, job.forSlice ? { forSlice: true } : undefined));
      return { file: { ...file, objects: file.objects.map((o) => ({ ...o, positions: new Float32Array(0) })) }, solids };
    }
    case 'solids':
      return job.soups.map((soup) => solidData(soup, job.forSlice ? { forSlice: true } : undefined));
    case 'repair':
      return job.soups.map((soup) => solidData(soup, job.options));
    case 'reports':
      return job.meshes.map((m) => analyzeMesh(soupOf(m)));
    case 'thinWalls': {
      const models = job.models.map(({ name, mesh }) => ({ name, manifold: lazySolid(mesh) }));
      return thinWallWarnings(models, job.settings);
    }
    case 'preflight':
      return checkPlateModels(job.models, job.settings, job.map);
    case 'save': {
      const { objects, settings, extra } = job.project;
      // The writer only reads the triangles of a solid.
      const { objects: ready, otherPlates } = swapSolids({ objects, otherPlates: extra.otherPlates }, (mesh) => {
        const { positions, indices } = mesh as SolidMesh;
        return { getMesh: () => ({ numProp: 3, vertProperties: positions, triVerts: indices }) };
      });
      const text = serializeProject(ready, settings, { ...extra, ...(otherPlates ? { otherPlates } : {}) } as ProjectExtra);
      return new TextEncoder().encode(job.recoveryName === undefined ? text : makeRecoveryText(job.recoveryName, text));
    }
    case 'open': {
      const project = packSolids(deserializeProject(job.text));
      const meshes = [project.objects, ...project.otherPlates.map((p) => p.objects)].flat().map((o) => o.manifold as unknown as SolidMesh);
      return { project, views: [...new Set(meshes)].map((mesh) => ({ mesh, view: viewMesh(mesh) })) };
    }
  }
}

export const runMeshJob = run as <K extends MeshJob['kind']>(job: Extract<MeshJob, { kind: K }>) => MeshResults[K];
