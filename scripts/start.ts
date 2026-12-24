// Start the built app. Works without Node on PATH (uses Bun's resolved Electron binary).
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveElectron } from './electron-path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electronPath = await resolveElectron();
const extra = process.argv.slice(2);
const child = spawn(electronPath, ['.', ...extra], { cwd: root, stdio: 'inherit' });
child.on('close', (code) => process.exit(code ?? 0));
