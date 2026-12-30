// Writes the models of a plate as files that an external slicer reads.
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { trianglesToBinarySTL } from '../src/core/stl';
import type { MeshBytes } from '../src/shared/api';
import { buildPlate3mf, needsPlate3mf, type MfInput } from './three-mf';

export interface PlateFilesJob {
  /** Folder for the files. */
  folder: string;
  plate: MfInput;
}

/** Makes the files and gives their paths. */
export type PlateWriter = (job: PlateFilesJob, signal?: AbortSignal) => Promise<string[]>;

function stlBytes(mesh: MeshBytes): Uint8Array {
  if (mesh instanceof Uint8Array) return mesh;
  const soup = new Float32Array(mesh.indices.length * 3);
  mesh.indices.forEach((v, i) => soup.set(mesh.positions.subarray(v * 3, v * 3 + 3), i * 3));
  return trianglesToBinarySTL(soup);
}

export function writePlateFiles({ folder, plate }: PlateFilesJob): string[] {
  // OrcaSlicer always gets the plate file: its warnings then use the object names. A 3MF also carries
  // per-object settings, colors, paint and support blockers.
  if (plate.engine === 'orca' || needsPlate3mf(plate.objects, plate.blockers, plate.settings)) {
    const file = path.join(folder, 'plate.3mf');
    fs.writeFileSync(file, buildPlate3mf(plate, true));
    return [file];
  }
  return plate.objects.map((o, i) => {
    const file = path.join(folder, `object_${i}.stl`);
    fs.writeFileSync(file, stlBytes(o.stl));
    return file;
  });
}

/** Write the files in a worker, so the app keeps answering. The worker ends after the job and gives its memory back. */
export function plateWriter(workerFile: string): PlateWriter {
  return (job, signal) =>
    new Promise((resolve, reject) => {
      const worker = new Worker(workerFile, { workerData: job });
      const stop = () => void worker.terminate();
      signal?.addEventListener('abort', stop);
      if (signal?.aborted) stop();
      worker.once('exit', () => signal?.removeEventListener('abort', stop));
      worker.once('message', (files: string[]) => resolve(files));
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('The plate file could not be written.')));
    });
}
