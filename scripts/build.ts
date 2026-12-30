import { build as esbuild } from 'esbuild';
import { build as viteBuild } from 'vite';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCadWorker, copyCadEngine } from './cad-worker';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function buildElectron(): Promise<void> {
  const common = {
    bundle: true,
    platform: 'node' as const,
    target: 'node24',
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
  await esbuild({
    ...common,
    entryPoints: [path.join(root, 'electron/plate-worker.ts')],
    outfile: path.join(root, 'dist-electron/plate-worker.cjs'),
  });
  await esbuild({
    ...common,
    entryPoints: [path.join(root, 'electron/failure-worker.ts')],
    outfile: path.join(root, 'dist-electron/failure-worker.cjs'),
    // The runtime reads import.meta.url only to find files it gets from wasmPaths here.
    logOverride: { 'empty-import-meta': 'silent' },
  });
  await esbuild({
    ...common,
    entryPoints: [path.join(root, 'electron/picture-worker.ts')],
    outfile: path.join(root, 'dist-electron/picture-worker.cjs'),
    // The runtime reads import.meta.url only to find files it gets from wasmPaths here.
    logOverride: { 'empty-import-meta': 'silent' },
  });
  await buildCadWorker(root, path.join(root, 'dist-electron/cad-worker.cjs'));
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
  await copyCadEngine(root);
  // Failure detection runtime (MIT), loaded by the failure worker.
  const ort = path.join(root, 'node_modules', 'onnxruntime-web', 'dist');
  for (const name of ['ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs']) {
    await fsp.copyFile(path.join(ort, name), path.join(root, 'dist', name));
  }
  await fsp.copyFile(path.join(root, 'build/license.onnxruntime-web.txt'), path.join(root, 'dist/license.onnxruntime-web.txt'));
}

// --no-build: package.ts can use files that are already built.
if (!process.argv.includes('--no-build')) {
  await buildAll();
  console.log('Build complete: dist/ and dist-electron/');
}
