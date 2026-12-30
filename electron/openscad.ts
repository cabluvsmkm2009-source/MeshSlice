// OpenSCAD command-line support: find the program and render a .scad file to an STL mesh.
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openScadCandidates, openScadFailure, parseOpenScadVersion, parseScadParams } from '../src/core/scad';
import type { OpenScadDetectResult, OpenScadRenderRequest, OpenScadRenderResult } from '../src/shared/api';

const RENDER_TIMEOUT_MS = 180000;
const DETECT_TIMEOUT_MS = 8000;

/** True when the file name is the OpenSCAD program. MeshSlice never starts a program with another name. */
export function isOpenScadProgram(filePath: string): boolean {
  const base = path.basename(String(filePath ?? '')).toLowerCase();
  return base === 'openscad' || base === 'openscad.exe' || base === 'openscad.com';
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

function run(exe: string, args: string[], timeoutMs: number, cwd?: string): Promise<RunResult> {
  return new Promise((resolve) => {
    let child: ChildProcessByStdio<null, Readable, Readable>;
    const env = { ...process.env };
    // OpenSCAD on a headless Linux machine needs the offscreen display plugin.
    if (process.platform === 'linux' && !env.QT_QPA_PLATFORM) env.QT_QPA_PLATFORM = 'offscreen';
    try {
      child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'], cwd, env, windowsHide: true });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err), timedOut: false });
      return;
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    // Keep the end of the output: error lines come last.
    const add = (text: string, chunk: unknown) => (text + String(chunk)).slice(-8000);
    child.stdout?.on('data', (d) => {
      stdout = add(stdout, d);
    });
    child.stderr?.on('data', (d) => {
      stderr = add(stderr, d);
    });
    const done = (code: number | null) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
      // Answer at once: a helper process of the program can hold the pipes open after the kill.
      child.stdout?.destroy();
      child.stderr?.destroy();
      done(null);
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: String(err), timedOut: false });
    });
    child.on('close', (code) => done(code));
  });
}

/** Find OpenSCAD: the given path first, then PATH, then the usual install places. Asks it for its version. */
export async function detectOpenScad(
  userPath = '',
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
  candidates: string[] = openScadCandidates(platform, env),
): Promise<OpenScadDetectResult> {
  const tried: string[] = [];
  const given = userPath.trim().replace(/^"|"$/g, '');
  if (given && isOpenScadProgram(given)) tried.push(given);
  for (const c of candidates) if (isOpenScadProgram(c) && !tried.includes(c)) tried.push(c);
  for (const exe of tried) {
    if (!existsSync(exe)) continue;
    const res = await run(exe, ['--version'], DETECT_TIMEOUT_MS);
    const version = parseOpenScadVersion(`${res.stdout}\n${res.stderr}`);
    // A program that names its version is OpenSCAD. Very old builds print nothing, so accept the name then.
    if (version || (res.code === 0 && /^openscad(\.exe|\.com)?$/i.test(path.basename(exe)))) {
      return { found: true, path: exe, version: version || 'of an unknown version' };
    }
  }
  return { found: false, path: '', version: '' };
}

/** Render one .scad file to STL. Never throws: failures come back as { ok: false, error }. */
export async function renderOpenScad(req: OpenScadRenderRequest, timeoutMs = RENDER_TIMEOUT_MS): Promise<OpenScadRenderResult> {
  const program = (req.program ?? '').trim().replace(/^"|"$/g, '');
  if (program && !isOpenScadProgram(program)) {
    return { ok: false, error: 'The OpenSCAD path must point to the OpenSCAD program itself (openscad, openscad.exe or OpenSCAD).' };
  }
  if (!program || !existsSync(program)) {
    return {
      ok: false,
      error:
        'The OpenSCAD program was not found. Install OpenSCAD from openscad.org, or set the program path in the OpenSCAD section on the left.',
    };
  }
  let params: string[];
  try {
    params = parseScadParams(req.params ?? '');
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  let tempDir = '';
  try {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-scad-'));
    // The file picked in the dialog is read in its own folder, so relative include and import paths work.
    let scadPath = (req.sourcePath ?? '').trim();
    if (!scadPath || !existsSync(scadPath)) {
      const safe = path.basename(req.name || 'model.scad').replace(/[^A-Za-z0-9._-]+/g, '_') || 'model.scad';
      scadPath = path.join(tempDir, safe.toLowerCase().endsWith('.scad') ? safe : `${safe}.scad`);
      await fs.writeFile(scadPath, Buffer.from(req.data));
    }
    const outPath = path.join(tempDir, 'out.stl');
    const args = ['-o', outPath];
    for (const p of params) args.push('-D', p);
    args.push(scadPath);
    const res = await run(program, args, timeoutMs, path.dirname(scadPath));
    if (res.timedOut) return { ok: false, error: openScadFailure(res.code, '', Math.max(1, Math.round(timeoutMs / 1000))) };
    if (res.code !== 0) return { ok: false, error: openScadFailure(res.code, res.stderr || res.stdout, 0) };
    if (!existsSync(outPath)) return { ok: false, error: 'OpenSCAD finished but wrote no mesh. Does the file make a solid?' };
    const stl = new Uint8Array(await fs.readFile(outPath));
    if (stl.length === 0) return { ok: false, error: 'OpenSCAD finished but wrote no mesh. Does the file make a solid?' };
    return { ok: true, stl };
  } catch (err) {
    return { ok: false, error: `OpenSCAD could not run: ${err instanceof Error ? err.message : String(err)}` };
  } finally {
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
