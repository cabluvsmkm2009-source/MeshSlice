import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { buildCadWorker, copyCadEngine } from './cad-worker';
import { resolveElectron } from './electron-path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Build main + preload once, then start Vite and Electron.
const { build: esbuild } = await import('esbuild');
const common = {
  bundle: true,
  platform: 'node' as const,
  target: 'node24',
  format: 'cjs' as const,
  external: ['electron'],
  logLevel: 'warning' as const,
};
await esbuild({ ...common, entryPoints: [path.join(root, 'electron/main.ts')], outfile: path.join(root, 'dist-electron/main.cjs') });
await esbuild({ ...common, entryPoints: [path.join(root, 'electron/preload.ts')], outfile: path.join(root, 'dist-electron/preload.cjs') });
await buildCadWorker(root, path.join(root, 'dist-electron/cad-worker.cjs'));
await copyCadEngine(root);

const server = await createServer({ root, server: { port: 5173, strictPort: true } });
await server.listen();
const url = 'http://localhost:5173';
server.printUrls();

const electronPath = await resolveElectron();
const child = spawn(electronPath, ['.'], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, VITE_DEV_SERVER_URL: url },
});
child.on('close', async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
