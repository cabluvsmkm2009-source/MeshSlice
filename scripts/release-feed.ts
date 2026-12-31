// Build latest.json for a folder that holds all packages of a release, and print what it points to.
// Usage: bun run release-feed -- --dir <folder> [--notes <text>]
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReleaseManifest } from './release-manifest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const option = (flag: string): string => {
  const at = process.argv.indexOf(flag);
  return at >= 0 ? (process.argv[at + 1] ?? '') : '';
};
const dir = path.resolve(option('--dir') || path.join(root, 'release'));
const notes = option('--notes');
const pkg = JSON.parse(await fsp.readFile(path.join(root, 'package.json'), 'utf8')) as { version: string };
const manifest = await buildReleaseManifest(pkg.version, dir, notes);
const systems = ['win-x64', 'linux-x64', 'mac-arm64', 'mac-x64'];
const missing = systems.filter((id) => !manifest.assets[id]);
if (missing.length > 0) {
  console.error(`The release is not complete: no package for ${missing.join(', ')} in ${dir}.`);
  process.exit(1);
}
const file = path.join(dir, 'latest.json');
await fsp.writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Made ${path.relative(root, file)} for version ${pkg.version}.`);
for (const [id, asset] of Object.entries(manifest.assets)) {
  console.log(`${id}: ${asset.url} (${asset.size} bytes) sha256 ${asset.sha256}`);
}
