import { build as esbuild } from 'esbuild';
import { build as viteBuild } from 'vite';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function buildElectron(): Promise<void> {
  const common = {
    bundle: true,
    platform: 'node' as const,
    target: 'node20',
    format: 'cjs' as const,
    external: ['electron'],
    sourcemap: false,
    logLevel: 'warning' as const,
  };
  await esbuild({
    ...common,
    entryPoints: [path.join(root, 'electron/main.ts')],
    outfile: path.join(root, 'dist-electron/main.cjs'),
  });
  await esbuild({
    ...common,
    entryPoints: [path.join(root, 'electron/preload.ts')],
    outfile: path.join(root, 'dist-electron/preload.cjs'),
  });
  // App icon: the main process and the Linux window use this PNG.
  await fsp.copyFile(path.join(root, 'build/icon.png'), path.join(root, 'dist-electron/icon.png'));
}

export async function buildAll(): Promise<void> {
  await buildElectron();
  await viteBuild({ root, logLevel: 'warn' });
  // STEP reader: the main process loads this WASM file from dist/. Ship its licenses too.
  const occt = path.join(root, 'node_modules', 'occt-import-js', 'dist');
  for (const name of ['occt-import-js.wasm', 'license.occt.txt', 'license.occt-import-js.txt']) {
    await fsp.copyFile(path.join(occt, name), path.join(root, 'dist', name));
  }
}

await buildAll();
console.log('Build complete: dist/ and dist-electron/');
