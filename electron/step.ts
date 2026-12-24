// STEP reader in the Electron main process. The CAD kernel (OpenCascade, as WebAssembly)
// is loaded once, on the first STEP import. It runs here because the renderer page policy
// (CSP) blocks the function builder that embind, a part of the kernel, uses at startup.
import fs from 'node:fs';
import path from 'node:path';
import occtimport from 'occt-import-js';
import { parseStep, type StepKernel } from '../src/core/step';
import type { ParseStepResult } from '../src/shared/api';

let wasmPath: string | null = null;
let kernelPromise: Promise<StepKernel> | null = null;

/** Tell the reader where occt-import-js.wasm is (the build copies it into dist/). */
export function setStepWasmPath(p: string): void {
  wasmPath = p;
  kernelPromise = null;
}

function kernelFile(): string {
  // Dev fallback: run from the project folder without a build copy of the file.
  if (wasmPath && fs.existsSync(wasmPath)) return wasmPath;
  return path.join(process.cwd(), 'node_modules', 'occt-import-js', 'dist', 'occt-import-js.wasm');
}

function loadKernel(): Promise<StepKernel> {
  if (!kernelPromise) {
    kernelPromise = occtimport({ locateFile: () => kernelFile() }).catch((err) => {
      kernelPromise = null;
      throw err;
    });
  }
  return kernelPromise;
}

/** Read one STEP file for the renderer. Never throws: failures come back as { ok: false, error }. */
export async function parseStepInMain(fileName: string, data: Uint8Array): Promise<ParseStepResult> {
  try {
    let kernel: StepKernel;
    try {
      kernel = await loadKernel();
    } catch {
      return { ok: false, error: 'The STEP reader could not start. Try the import again.' };
    }
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    return { ok: true, parts: parseStep(bytes, fileName, kernel) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
