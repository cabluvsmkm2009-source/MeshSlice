// Build release/latest.json: the update feed MeshSlice reads to find a newer version.
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { UpdateAsset } from '../src/shared/api';

export type ReleaseAsset = UpdateAsset & { size: number };

export interface ReleaseManifest {
  version: string;
  notes: string;
  publishedAt: string;
  assets: Record<string, ReleaseAsset>;
}

/** Picked in this order for each system: the installer first, then the archive. */
const RELEASE_FILES: Record<string, (version: string) => string[]> = {
  'win-x64': (v) => [`MeshSlice-${v}-win-x64-setup.exe`, `MeshSlice-${v}-win-x64.zip`],
  'linux-x64': (v) => [`MeshSlice-${v}-linux-x64.run`, `MeshSlice-${v}-linux-x64.tar.gz`, `MeshSlice-${v}-linux-x64.zip`],
  'mac-arm64': (v) => [`MeshSlice-${v}-mac-arm64.dmg`, `MeshSlice-${v}-mac-arm64.zip`],
  'mac-x64': (v) => [`MeshSlice-${v}-mac-x64.dmg`, `MeshSlice-${v}-mac-x64.zip`],
};

function sha256(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * Make the manifest from the files in releaseDir. File addresses are relative to
 * the manifest, so the folder can be uploaded as one piece. notes can be ''.
 */
export async function buildReleaseManifest(
  version: string,
  releaseDir: string,
  notes = '',
  now: Date = new Date(),
): Promise<ReleaseManifest> {
  const assets: Record<string, ReleaseAsset> = {};
  for (const [key, names] of Object.entries(RELEASE_FILES)) {
    for (const name of names(version)) {
      let data: Buffer;
      try {
        data = await fsp.readFile(path.join(releaseDir, name));
      } catch {
        continue;
      }
      assets[key] = { url: `./${name}`, sha256: sha256(data), size: data.length };
      break;
    }
  }
  return { version, notes, publishedAt: now.toISOString(), assets };
}
