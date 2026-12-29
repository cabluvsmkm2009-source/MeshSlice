import { build } from 'esbuild';
import fsp from 'node:fs/promises';
import path from 'node:path';

/** Bundle the CAD engine worker. The engine looks for its own file address, which CommonJS code does not have. */
export async function buildCadWorker(root: string, outfile: string): Promise<void> {
  await build({
    entryPoints: [path.join(root, 'electron/cad-worker.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'cjs',
    logLevel: 'warning',
    define: { 'import.meta.url': 'workerFileUrl' },
    banner: { js: "const workerFileUrl = require('node:url').pathToFileURL(__filename).href;" },
  });
}

/** Copy the CAD engine (LGPL-2.1) as a separate file that can be replaced, with its licenses. */
export async function copyCadEngine(root: string): Promise<void> {
  const dist = path.join(root, 'dist');
  await fsp.mkdir(dist, { recursive: true });
  const engine = path.join(root, 'node_modules', 'replicad-opencascadejs');
  await fsp.copyFile(path.join(engine, 'dist/replicad_single.wasm'), path.join(dist, 'opencascade.wasm'));
  await fsp.copyFile(path.join(engine, 'LICENSE'), path.join(dist, 'license.opencascade.txt'));
  await fsp.copyFile(path.join(root, 'node_modules/replicad/LICENSE'), path.join(dist, 'license.replicad.txt'));
}
