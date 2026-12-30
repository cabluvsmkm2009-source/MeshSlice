// Headless batch slicer for MeshSlice Studio.
// Run: bun run batch [options] <model.stl|.obj|.3mf|project.meshslice>...
// Uses the built-in engine. No Electron window is needed.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import Module, { type Manifold } from 'manifold-3d';
import { setKernel } from '../src/core/kernel';
import { DEFAULT_SETTINGS, type PrintSettings } from '../src/core/types';
import { sanitizeSettings, deserializeProject } from '../src/core/project';
import { decodeProjectFile } from '../src/shared/projectCodec';
import { parseProfileFile } from '../src/core/profile';
import { parse3mf } from '../src/core/threemf';
import { manifoldFromTriangles, stlToPositions } from '../src/core/stl';
import { slice, type SliceObject } from '../src/core/slicer';
import { formatDuration } from '../src/core/printInfo';
import { resinJobFileName, sliceResin } from '../src/core/resin';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface Cli {
  inputs: string[];
  outDir: string;
  settingsFile: string | null;
  sets: string[];
  posts: string[];
  json: boolean;
  statsFile: string | null;
  layerHeight: number | null;
  infill: number | null;
  support: boolean | null;
  raft: boolean | null;
}

interface Job {
  title: string;
  outName: string;
  objects: SliceObject[];
  blockers: Manifold[];
  baseSettings: PrintSettings;
}

function usage(): string {
  return `MeshSlice batch slicer (built-in engine, no window)

Usage:
  bun run batch [options] <input.stl|.obj|.3mf|project.meshslice>...

Options:
  --out <dir>             Output folder (default: the input file folder)
  --settings <file>       Settings from a MeshSlice settings file, project file,
                          PrusaSlicer .ini or OrcaSlicer-style .json
  --set key=value         Override one setting (repeatable), e.g. --set layerHeight=0.16
  --layer-height <mm>     Shorthand for --set layerHeight=<mm>
  --infill <%>            Shorthand for --set infillDensity=<%>
  --support / --no-support
  --raft / --no-raft
  --post <script>         Run a user script on each G-code (repeatable).
                          The script gets two arguments: input .gcode path and output .gcode path.
                          .js/.ts runs with bun, .py with python3, .sh with sh, else runs directly.
                          Environment: MESHSLICE_STATS, MESHSLICE_SETTINGS, MESHSLICE_NAME.
  --stats <file>          Write a JSON summary of all outputs to this file
  --json                  Print the JSON summary to stdout
  --help                  Show this help

Each STL, OBJ or 3MF plate is centered on the bed and sliced to <name>.gcode.
A MeshSlice project JSON slices its active plate with its own objects and settings.
With printerType=resin (or a resin project) the output is a .resin.zip mask job; --post applies to G-code only.
User scripts are plain files, not Python plugins inside the app.`;
}

function parseArgs(argv: string[]): Cli {
  const cli: Cli = {
    inputs: [],
    outDir: '',
    settingsFile: null,
    sets: [],
    posts: [],
    json: false,
    statsFile: null,
    layerHeight: null,
    infill: null,
    support: null,
    raft: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value.`);
      return v;
    };
    if (a === '--help' || a === '-h') {
      console.log(usage());
      process.exit(0);
    } else if (a === '--out' || a === '-o') cli.outDir = next();
    else if (a === '--settings') cli.settingsFile = next();
    else if (a === '--set') cli.sets.push(next());
    else if (a === '--post') cli.posts.push(next());
    else if (a === '--json') cli.json = true;
    else if (a === '--stats') cli.statsFile = next();
    else if (a === '--layer-height') cli.layerHeight = Number(next());
    else if (a === '--infill') cli.infill = Number(next());
    else if (a === '--support') cli.support = true;
    else if (a === '--no-support') cli.support = false;
    else if (a === '--raft') cli.raft = true;
    else if (a === '--no-raft') cli.raft = false;
    else if (a.startsWith('-')) throw new Error(`Unknown option: ${a}`);
    else cli.inputs.push(a);
  }
  if (cli.inputs.length === 0) throw new Error('Give at least one input file. Use --help for the options.');
  return cli;
}

function parseValue(raw: string): unknown {
  const t = raw.trim();
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  if (/^-?\d+(\.\d+)?(,-?\d+(\.\d+)?)+$/.test(t)) return t.split(',').map(Number);
  return raw;
}

function applyCliSettings(base: PrintSettings, cli: Cli): PrintSettings {
  const patch: Record<string, unknown> = {};
  for (const pair of cli.sets) {
    const eq = pair.indexOf('=');
    if (eq <= 0) throw new Error(`--set needs key=value, got "${pair}".`);
    const key = pair.slice(0, eq).trim();
    if (!(key in DEFAULT_SETTINGS)) throw new Error(`Unknown setting: ${key}`);
    patch[key] = parseValue(pair.slice(eq + 1));
  }
  if (cli.layerHeight !== null) {
    if (!Number.isFinite(cli.layerHeight) || cli.layerHeight <= 0) throw new Error('--layer-height needs a positive number.');
    patch.layerHeight = cli.layerHeight;
  }
  if (cli.infill !== null) {
    if (!Number.isFinite(cli.infill)) throw new Error('--infill needs a number.');
    patch.infillDensity = cli.infill;
  }
  if (cli.support !== null) patch.support = cli.support;
  if (cli.raft !== null) patch.raft = cli.raft;
  return sanitizeSettings({ ...base, ...patch });
}

async function readSettingsFile(file: string): Promise<Partial<PrintSettings>> {
  const bytes = new Uint8Array(await fs.readFile(file));
  let text: string;
  try {
    text = decodeProjectFile(bytes);
  } catch {
    text = new TextDecoder().decode(bytes);
  }
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    try {
      const raw = JSON.parse(trimmed) as { format?: string; settings?: unknown };
      if (raw.format === 'meshslice-settings' && raw.settings && typeof raw.settings === 'object') {
        return sanitizeSettings(raw.settings);
      }
      if (raw.format === 'meshslice-project') {
        return deserializeProject(text).settings;
      }
      if (raw.settings && typeof raw.settings === 'object') return sanitizeSettings(raw.settings);
    } catch {
      // Fall through to the profile reader for JSON profiles.
    }
  }
  const parsed = parseProfileFile(text, path.basename(file));
  return parsed.patch;
}

function worldMatrix(position: [number, number, number], rotation: [number, number, number], scale: [number, number, number]): Matrix4 {
  return new Matrix4().compose(
    new Vector3(position[0], position[1], position[2]),
    new Quaternion().setFromEuler(
      new Euler(rotation[0] * (Math.PI / 180), rotation[1] * (Math.PI / 180), rotation[2] * (Math.PI / 180), 'XYZ'),
    ),
    new Vector3(scale[0], scale[1], scale[2]),
  );
}

function parseObj(text: string): Float32Array {
  const verts: [number, number, number][] = [];
  const tris: number[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    if (parts[0] === 'v' && parts.length >= 4) {
      verts.push([Number(parts[1]), Number(parts[2]), Number(parts[3])]);
    } else if (parts[0] === 'f' && parts.length >= 4) {
      const idx: number[] = [];
      for (let i = 1; i < parts.length; i++) {
        const n = Number(parts[i].split('/')[0]);
        if (!Number.isFinite(n) || n === 0) throw new Error('OBJ face has a bad vertex index.');
        idx.push(n > 0 ? n - 1 : verts.length + n);
      }
      for (let i = 1; i + 1 < idx.length; i++) {
        for (const k of [idx[0], idx[i], idx[i + 1]]) {
          const v = verts[k];
          if (!v) throw new Error('OBJ face points to a missing vertex.');
          tris.push(v[0], v[1], v[2]);
        }
      }
    }
  }
  return new Float32Array(tris);
}

function boundsOf(manifolds: Manifold[]): { min: [number, number, number]; max: [number, number, number] } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const m of manifolds) {
    const b = m.boundingBox();
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], b.min[i]);
      max[i] = Math.max(max[i], b.max[i]);
    }
  }
  return { min, max };
}

function centered(objects: SliceObject[], blockers: Manifold[], s: PrintSettings): { objects: SliceObject[]; blockers: Manifold[] } {
  const bounds = boundsOf([...objects.map((o) => o.manifold), ...blockers]);
  if (!Number.isFinite(bounds.min[0])) return { objects, blockers };
  const dx = s.bedX / 2 - (bounds.min[0] + bounds.max[0]) / 2;
  const dy = s.bedY / 2 - (bounds.min[1] + bounds.max[1]) / 2;
  const dz = -bounds.min[2];
  const shift = [dx, dy, dz] as [number, number, number];
  return {
    objects: objects.map((o) => ({ ...o, manifold: o.manifold.translate(shift) })),
    blockers: blockers.map((b) => b.translate(shift)),
  };
}

async function jobFromFile(file: string, cliSettings: PrintSettings, cli: Cli, settingsPatch: Partial<PrintSettings>): Promise<Job> {
  const bytes = await fs.readFile(file);
  const base = path.basename(file);
  const ext = path.extname(file).toLowerCase();
  const title = path.basename(file, ext);
  const settings = cliSettings;
  if (ext === '.json' || ext === '.meshslice') {
    let text: string;
    try {
      text = decodeProjectFile(new Uint8Array(bytes));
    } catch {
      throw new Error(`${base} could not be read as a MeshSlice project.`);
    }
    let raw: { format?: string };
    try {
      raw = JSON.parse(text) as { format?: string };
    } catch {
      throw new Error(`${base} is not a MeshSlice project. Use --settings for a settings file.`);
    }
    if (raw.format !== 'meshslice-project') throw new Error(`${base} is not a MeshSlice project. Use --settings for a settings file.`);
    const project = deserializeProject(text);
    const objects: SliceObject[] = [];
    const blockers: Manifold[] = [];
    for (const o of project.objects) {
      if (!o.visible) continue;
      const m = o.manifold.transform(Array.from(worldMatrix(o.position, o.rotation, o.scale).elements) as never);
      if (o.blocker) {
        blockers.push(m);
        continue;
      }
      objects.push({
        id: o.id,
        name: o.name,
        manifold: m,
        settings: o.settings,
        heightRanges: o.heightRanges,
        color: o.color,
        paint: o.paint,
        supportPaint: o.supportPaint,
        seamPaint: o.seamPaint,
        fuzzyPaint: o.fuzzyPaint,
        ...(o.negative ? { negative: true } : {}),
        ...(o.modifier ? { modifier: true } : {}),
        ...(o.hostId ? { hostId: o.hostId } : {}),
      } as SliceObject);
    }
    if (objects.length === 0) throw new Error(`${base}: the active plate is empty.`);
    const projectBase = sanitizeSettings({ ...project.settings, ...settingsPatch });
    return { title, outName: `${title}.gcode`, objects, blockers, baseSettings: applyCliSettings(projectBase, cli) };
  }
  if (ext === '.3mf') {
    const parsed = parse3mf(bytes, base);
    const plateObjs = parsed.objects.filter((o) => o.plate === 0);
    if (plateObjs.length === 0) throw new Error(`${base}: no objects found on the first plate.`);
    const models = new Map<string, string>();
    const objects: SliceObject[] = [];
    const blockers: Manifold[] = [];
    let index = 0;
    for (const o of plateObjs) {
      const m = manifoldFromTriangles(o.positions);
      if (!m) throw new Error(`${base}: "${o.name}" is not a closed mesh.`);
      index++;
      const role = o.role;
      const hostId = role && o.hostKey ? models.get(o.hostKey) : undefined;
      objects.push({
        id: `import_${index}`,
        name: o.name,
        manifold: m,
        settings: o.settings,
        color: o.color,
        paint: o.paint.map((g) => ({ color: g.color, positions: new Float32Array(g.positions) })),
        supportPaint: o.supportPaint.map((g) => ({ mode: g.mode, positions: new Float32Array(g.positions) })),
        ...(role === 'negative' ? { negative: true } : {}),
        ...(role === 'modifier' ? { modifier: true } : {}),
        ...(hostId ? { hostId } : {}),
      } as SliceObject);
      if (!role && o.hostKey && !models.has(o.hostKey)) models.set(o.hostKey, `import_${index}`);
    }
    const shifted = centered(objects, blockers, settings);
    return { title, outName: `${title}.gcode`, ...shifted, baseSettings: settings };
  }
  let positions: Float32Array;
  if (ext === '.obj') positions = parseObj(new TextDecoder().decode(bytes));
  else positions = stlToPositions(new Uint8Array(bytes));
  const m = manifoldFromTriangles(positions);
  if (!m) throw new Error(`${base}: the mesh is not a closed solid. Repair it in MeshSlice Studio first.`);
  const shifted = centered([{ id: 'import_1', name: title, manifold: m, color: '#6ea8fe' }], [], settings);
  return { title, outName: `${title}.gcode`, ...shifted, baseSettings: settings };
}

function runCommand(cmd: string, args: string[], env: Record<string, string>): Promise<{ code: number; stderr: string; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    let stdout = '';
    child.stderr.on('data', (d) => (stderr += String(d)));
    child.stdout.on('data', (d) => (stdout += String(d)));
    child.on('error', (e) => resolve({ code: -1, stderr: String(e), stdout }));
    child.on('close', (code) => resolve({ code: code ?? -1, stderr, stdout }));
  });
}

async function runPostScript(script: string, gcode: string, env: Record<string, string>, settings: PrintSettings): Promise<string> {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-post-'));
  try {
    const inPath = path.join(tmp, 'in.gcode');
    const outPath = path.join(tmp, 'out.gcode');
    await fs.writeFile(inPath, gcode, 'utf8');
    const ext = path.extname(script).toLowerCase();
    let cmd: string;
    let args: string[];
    if (ext === '.js' || ext === '.mjs' || ext === '.cjs' || ext === '.ts') {
      cmd = process.execPath;
      args = [path.resolve(script), inPath, outPath];
    } else if (ext === '.py') {
      cmd = 'python3';
      args = [path.resolve(script), inPath, outPath];
    } else if (ext === '.sh') {
      cmd = 'sh';
      args = [path.resolve(script), inPath, outPath];
    } else {
      cmd = path.resolve(script);
      args = [inPath, outPath];
    }
    const res = await runCommand(cmd, args, { ...env, MESHSLICE_SETTINGS: JSON.stringify(settings) });
    if (res.code !== 0)
      throw new Error(`Post script ${path.basename(script)} failed (exit ${res.code}): ${(res.stderr || res.stdout).trim()}`);
    const text = await fs.readFile(outPath, 'utf8').catch(() => '');
    if (!text.trim()) throw new Error(`Post script ${path.basename(script)} wrote no output file at the second argument.`);
    return text;
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function main(): Promise<void> {
  const cli = parseArgs(process.argv.slice(2));
  const wasm = await Module({ locateFile: () => path.join(root, 'node_modules/manifold-3d/manifold.wasm') });
  wasm.setup();
  setKernel(wasm);

  const settingsPatch = cli.settingsFile ? await readSettingsFile(cli.settingsFile) : {};
  const cliSettings = applyCliSettings(sanitizeSettings({ ...DEFAULT_SETTINGS, ...settingsPatch }), cli);

  const results: Array<{
    kind: 'gcode' | 'resin';
    name: string;
    path: string;
    layers: number;
    filamentMm: number;
    grams: number;
    timeSec: number;
    bytes: number;
    volumeMl?: number;
  }> = [];
  const usedOut = new Set<string>();
  const pickOut = async (outDir: string, baseName: string): Promise<string> => {
    let outName = baseName;
    let outPath = path.join(outDir, outName);
    let n = 2;
    const suffix = baseName.endsWith('.resin.zip') ? '.resin.zip' : '.gcode';
    const stem = baseName.slice(0, baseName.length - suffix.length);
    while (
      usedOut.has(outPath) ||
      (await fs
        .access(outPath)
        .then(() => true)
        .catch(() => false))
    ) {
      outName = `${stem}-${n}${suffix}`;
      outPath = path.join(outDir, outName);
      n++;
    }
    usedOut.add(outPath);
    return outPath;
  };
  for (const input of cli.inputs) {
    const file = path.resolve(input);
    await fs.access(file);
    const job = await jobFromFile(file, cliSettings, cli, settingsPatch);
    const settings = job.baseSettings;
    const outDir = path.resolve(cli.outDir || path.dirname(file));
    await fs.mkdir(outDir, { recursive: true });
    if (settings.printerType === 'resin') {
      if (cli.posts.length > 0) throw new Error('--post scripts run on G-code only and do not apply to resin jobs.');
      const rres = sliceResin(job.objects, settings, job.blockers);
      const outPath = await pickOut(outDir, resinJobFileName(job.title));
      await fs.writeFile(outPath, rres.zip);
      results.push({
        kind: 'resin',
        name: job.title,
        path: outPath,
        layers: rres.stats.layers,
        filamentMm: 0,
        grams: 0,
        timeSec: rres.stats.timeSec,
        bytes: rres.zip.length,
        volumeMl: rres.stats.volumeMl,
      });
      continue;
    }
    const res = slice(job.objects, settings, job.blockers);
    let gcode = res.gcode;
    const statsEnv = JSON.stringify({
      layers: res.stats.layers,
      filamentMm: res.stats.filamentMm,
      timeSec: res.stats.timeSec,
      extrudedMm: res.stats.extrudedMm,
      travelMm: res.stats.travelMm,
    });
    for (const script of cli.posts) {
      gcode = await runPostScript(script, gcode, { MESHSLICE_STATS: statsEnv, MESHSLICE_NAME: job.title }, settings);
    }
    const outPath = await pickOut(outDir, job.outName);
    await fs.writeFile(outPath, gcode, 'utf8');
    const area = Math.PI * Math.pow(Math.max(0.5, settings.filamentDiameter) / 2, 2);
    const grams = (res.stats.filamentMm * area * 1.24) / 1000;
    results.push({
      kind: 'gcode',
      name: job.title,
      path: outPath,
      layers: res.stats.layers,
      filamentMm: res.stats.filamentMm,
      grams,
      timeSec: res.stats.timeSec,
      bytes: new TextEncoder().encode(gcode).length,
    });
  }
  const summary = { outputs: results };
  if (cli.statsFile) await fs.writeFile(path.resolve(cli.statsFile), JSON.stringify(summary, null, 2), 'utf8');
  if (cli.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    for (const r of results) {
      if (r.kind === 'resin') {
        console.log(
          `${r.path}: resin job, ${r.layers} layers, ${(r.volumeMl ?? 0).toFixed(1)} mL model volume, ${formatDuration(r.timeSec)}`,
        );
      } else {
        console.log(
          `${r.path}: ${r.layers} layers, ${r.grams.toFixed(1)} g (${(r.filamentMm / 1000).toFixed(2)} m), ${formatDuration(r.timeSec)}`,
        );
      }
    }
  }
}

main().catch((err) => {
  console.error(`Batch slice failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
