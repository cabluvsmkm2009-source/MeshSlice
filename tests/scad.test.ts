import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'manifold-3d';
import { getKernel, setKernel } from '../src/core/kernel';
import { manifoldsToBinarySTL } from '../src/core/stl';
import { solidFromTriangles } from '../src/core/repair';
import { parseModelFile } from '../src/renderer/io';
import { openScadCandidates, openScadFailure, parseOpenScadVersion, parseScadParams, isScadExt } from '../src/core/scad';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { useStore, worldManifold } from '../src/renderer/store';
import { loadStoredState, saveStoredState } from '../src/renderer/persist';
import { detectOpenScad, renderOpenScad } from '../electron/openscad';
import type { OpenScadRenderResult } from '../src/shared/api';

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

const tmpRoots: string[] = [];
const tmpDir = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-scad-test-'));
  tmpRoots.push(d);
  return d;
};

afterAll(() => {
  for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true });
  delete (globalThis as { window?: unknown }).window;
});

/** A 10 mm cube as binary STL bytes, to act as the output of a fake OpenSCAD program. */
const cubeStl = (): Uint8Array => {
  const { Manifold } = getKernel();
  return manifoldsToBinarySTL([Manifold.cube([10, 10, 10], true).translate([5, 5, 5])]);
};

interface FakeOptions {
  stlFile?: string;
  logFile?: string;
  copySourceTo?: string;
  version?: string;
  exitCode?: number;
  stderr?: string;
  sleepSeconds?: number;
}

/** Write a small shell script that acts like the openscad command line. */
function fakeOpenScad(dir: string, opts: FakeOptions, name = 'openscad'): string {
  const file = path.join(dir, name);
  const lines = ['#!/bin/sh'];
  if (opts.version !== undefined) {
    lines.push(`if [ "$1" = "--version" ]; then echo 'OpenSCAD version ${opts.version}'; exit 0; fi`);
  }
  if (opts.logFile) lines.push(`printf '%s\\n' "$@" > '${opts.logFile}'`);
  if (opts.sleepSeconds) lines.push(`sleep ${opts.sleepSeconds}`);
  if (opts.stderr) lines.push(`echo '${opts.stderr}' >&2`);
  if (opts.exitCode !== undefined) lines.push(`exit ${opts.exitCode}`);
  lines.push('out=""', 'last=""');
  lines.push('while [ $# -gt 0 ]; do');
  lines.push('  if [ "$1" = "-o" ]; then out="$2"; shift; fi');
  lines.push('  last="$1"; shift');
  lines.push('done');
  if (opts.copySourceTo) lines.push(`cat "$last" > '${opts.copySourceTo}'`);
  if (opts.stlFile) lines.push(`cp '${opts.stlFile}' "$out"`);
  fs.writeFileSync(file, lines.join('\n') + '\n', { mode: 0o755 });
  return file;
}

describe('OpenSCAD parameters', () => {
  test('name=value pairs split on ; and new lines, and quoted ; stays inside the value', () => {
    expect(parseScadParams('')).toEqual([]);
    expect(parseScadParams('  ;  \n ')).toEqual([]);
    expect(parseScadParams('size=30')).toEqual(['size=30']);
    expect(parseScadParams(' size = 30 ; holes=4 ')).toEqual(['size=30', 'holes=4']);
    expect(parseScadParams('size=30\nheight=5\r\n$fn=64')).toEqual(['size=30', 'height=5', '$fn=64']);
    expect(parseScadParams('label="a; b"; $fn=64')).toEqual(['label="a; b"', '$fn=64']);
    expect(parseScadParams('text="say \\"hi\\""; n=2')).toEqual(['text="say \\"hi\\""', 'n=2']);
  });

  test('bad pairs give clear errors', () => {
    expect(() => parseScadParams('size')).toThrow('Parameter "size" is not in the form name=value.');
    expect(() => parseScadParams('=4')).toThrow('is not in the form name=value.');
    expect(() => parseScadParams('2x=4')).toThrow('Parameter name "2x" is not valid.');
    expect(() => parseScadParams('size=')).toThrow('Parameter "size" has no value.');
    expect(() => parseScadParams('label="open')).toThrow('A text value is missing its closing quote.');
  });

  test('the usual install places are tried for each system', () => {
    const mac = openScadCandidates('darwin', { PATH: '/my/bin:/usr/bin', HOME: '/Users/me' });
    expect(mac[0]).toBe('/my/bin/openscad');
    expect(mac).toContain('/Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD');
    expect(mac).toContain('/Users/me/Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD');
    expect(mac).toContain('/opt/homebrew/bin/openscad');
    const win = openScadCandidates('win32', {
      PATH: 'C:\\Tools',
      ProgramFiles: 'C:\\Program Files',
      LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local',
    });
    expect(win[0]).toBe('C:\\Tools\\openscad.com');
    expect(win[1]).toBe('C:\\Tools\\openscad.exe');
    expect(win).toContain('C:\\Program Files\\OpenSCAD\\openscad.com');
    expect(win).toContain('C:\\Program Files\\OpenSCAD\\openscad.exe');
    expect(win).toContain('C:\\Users\\me\\AppData\\Local\\Programs\\OpenSCAD\\openscad.exe');
    const linux = openScadCandidates('linux', { PATH: '', HOME: '/home/me' });
    expect(linux).toContain('/usr/bin/openscad');
    expect(linux).toContain('/home/me/.local/bin/openscad');
    expect(new Set(linux).size).toBe(linux.length);
    expect(isScadExt('SCAD')).toBe(true);
    expect(isScadExt('stl')).toBe(false);
  });

  test('the version and failure text are read from the program output', () => {
    expect(parseOpenScadVersion('OpenSCAD version 2021.01')).toBe('2021.01');
    expect(parseOpenScadVersion('OpenSCAD version 2021.01.0 (git abcdef)\nQt version 5.15')).toBe('2021.01.0');
    expect(parseOpenScadVersion('')).toBe('');
    expect(parseOpenScadVersion('something else')).toBe('');
    expect(openScadFailure(1, 'ERROR: syntax error in line 3', 0)).toBe('OpenSCAD failed (exit 1). ERROR: syntax error in line 3');
    expect(openScadFailure(2, '  ', 0)).toBe('OpenSCAD failed (exit 2). No output.');
    expect(openScadFailure(null, '', 180)).toBe('OpenSCAD did not finish in 180 seconds.');
    expect(openScadFailure(null, '', 1)).toBe('OpenSCAD did not finish in 1 second.');
    // Cache statistics are dropped when the real error lines are present.
    const noisy =
      'Geometries in cache: 1\nCGAL cache size in bytes: 9\nERROR: Parser error: syntax error in file a.scad, line 3\nCurrent top level object is not a 3D object.';
    expect(openScadFailure(1, noisy, 0)).toBe(
      'OpenSCAD failed (exit 1). ERROR: Parser error: syntax error in file a.scad, line 3\nCurrent top level object is not a 3D object.',
    );
  });
});

// The stand-in for OpenSCAD is a shell script.
describe.skipIf(process.platform === 'win32')('OpenSCAD program in the main process', () => {
  test('finds OpenSCAD on PATH and reads its version', async () => {
    const dir = tmpDir();
    const exe = fakeOpenScad(dir, { version: '2021.01' });
    const res = await detectOpenScad('', 'linux', { PATH: dir }, openScadCandidates('linux', { PATH: dir }));
    expect(res).toEqual({ found: true, path: exe, version: '2021.01' });
  });

  test('uses the path the user set before other places, and reports when nothing is found', async () => {
    const dir = tmpDir();
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    const exe = path.join(bin, 'openscad');
    fs.writeFileSync(exe, `#!/bin/sh\necho 'OpenSCAD version 2024.02'\n`, { mode: 0o755 });
    const found = await detectOpenScad(exe, 'linux', { PATH: '' }, []);
    expect(found).toEqual({ found: true, path: exe, version: '2024.02' });

    // A program that does not answer like OpenSCAD is not accepted.
    const other = path.join(dir, 'not-openscad');
    fs.writeFileSync(other, '#!/bin/sh\necho hello\n', { mode: 0o755 });
    const missing = await detectOpenScad(other, 'linux', { PATH: '' }, []);
    expect(missing).toEqual({ found: false, path: '', version: '' });

    // A program with another file name is never started, even when it answers like OpenSCAD.
    const custom = path.join(dir, 'my-openscad');
    fs.writeFileSync(custom, `#!/bin/sh\necho 'OpenSCAD version 2024.02'\n`, { mode: 0o755 });
    const skipped = await detectOpenScad(custom, 'linux', { PATH: '' }, []);
    expect(skipped).toEqual({ found: false, path: '', version: '' });
    const rendered = await renderOpenScad({ program: custom, name: 'a.scad', data: new Uint8Array([1]), params: '' });
    expect(rendered.ok).toBe(false);
    expect(rendered.error).toContain('OpenSCAD path must point to the OpenSCAD program');
  });

  test('renders a .scad file with the parameters as -D flags and returns the STL mesh', async () => {
    const dir = tmpDir();
    const stlFile = path.join(dir, 'cube.stl');
    fs.writeFileSync(stlFile, Buffer.from(cubeStl()));
    const logFile = path.join(dir, 'args.txt');
    const sourceCopy = path.join(dir, 'seen.scad');
    const exe = fakeOpenScad(dir, { stlFile, logFile, copySourceTo: sourceCopy });
    const res = await renderOpenScad({
      program: exe,
      name: 'part.scad',
      data: new TextEncoder().encode('cube([10, 10, 10]);\n'),
      params: 'size=30; holes=4',
    });
    expect(res.ok).toBe(true);
    const solid = solidFromTriangles(parseModelFile({ name: 'out.stl', ext: 'stl', data: res.stl! }));
    expect(solid).not.toBeNull();
    expect(solid!.manifold.volume()).toBeCloseTo(1000, 1);
    // The source bytes went into a temporary .scad file, not into the user folder.
    expect(fs.readFileSync(sourceCopy, 'utf8')).toBe('cube([10, 10, 10]);\n');
    const args = fs.readFileSync(logFile, 'utf8').trim().split('\n');
    expect(args[0]).toBe('-o');
    expect(args[1]).toMatch(/out\.stl$/);
    expect(args.slice(2, 6)).toEqual(['-D', 'size=30', '-D', 'holes=4']);
    expect(args[6]).toMatch(/meshslice-scad.*[/\\]part\.scad$/);
  });

  test('a file on disk is rendered in its own folder, so relative includes work', async () => {
    const dir = tmpDir();
    const stlFile = path.join(dir, 'cube.stl');
    fs.writeFileSync(stlFile, Buffer.from(cubeStl()));
    const logFile = path.join(dir, 'args.txt');
    const sourceCopy = path.join(dir, 'seen.scad');
    const exe = fakeOpenScad(dir, { stlFile, logFile, copySourceTo: sourceCopy });
    const scad = path.join(dir, 'box.scad');
    const text = 'include <lib.scad>\ncube([10, 10, 10]);\n';
    fs.writeFileSync(scad, text);
    const res = await renderOpenScad({ program: exe, sourcePath: scad, name: 'box.scad', data: new Uint8Array(0), params: '' });
    expect(res.ok).toBe(true);
    const args = fs.readFileSync(logFile, 'utf8').trim().split('\n');
    expect(args).not.toContain('-D');
    expect(args[args.length - 1]).toBe(scad);
    expect(fs.readFileSync(sourceCopy, 'utf8')).toBe(text);
  });

  test('a failed render shows the OpenSCAD error text', async () => {
    const dir = tmpDir();
    const exe = fakeOpenScad(dir, { exitCode: 1, stderr: 'ERROR: syntax error in line 3' });
    const res = await renderOpenScad({
      program: exe,
      name: 'bad.scad',
      data: new TextEncoder().encode('cube([10, 10, 10])'),
      params: '',
    });
    expect(res).toEqual({ ok: false, error: 'OpenSCAD failed (exit 1). ERROR: syntax error in line 3' });
  });

  test('a render that runs too long is stopped with a clear error', async () => {
    const dir = tmpDir();
    const exe = fakeOpenScad(dir, { sleepSeconds: 5 });
    const res = await renderOpenScad(
      { program: exe, name: 'slow.scad', data: new TextEncoder().encode('cube([10, 10, 10]);'), params: '' },
      1100,
    );
    expect(res.ok).toBe(false);
    expect(res.error).toBe('OpenSCAD did not finish in 1 second.');
  });

  test('a missing program, bad parameters and a render without mesh give clear errors', async () => {
    const missing = await renderOpenScad({ program: '/no/such/openscad', name: 'a.scad', data: new Uint8Array([1]), params: '' });
    expect(missing.ok).toBe(false);
    expect(missing.error).toContain('The OpenSCAD program was not found.');
    expect(missing.error).toContain('openscad.org');

    const dir = tmpDir();
    const logFile = path.join(dir, 'args.txt');
    const exe = fakeOpenScad(dir, { stlFile: path.join(dir, 'x.stl'), logFile });
    const badParams = await renderOpenScad({
      program: exe,
      name: 'a.scad',
      data: new TextEncoder().encode('cube(1);'),
      params: 'size',
    });
    expect(badParams.ok).toBe(false);
    expect(badParams.error).toContain('not in the form name=value');
    expect(fs.existsSync(logFile)).toBe(false);

    // A program that exits 0 but writes no STL makes no mesh.
    const quiet = fakeOpenScad(tmpDir(), {});
    const empty = await renderOpenScad({
      program: quiet,
      name: 'a.scad',
      data: new TextEncoder().encode('cube(1);'),
      params: '',
    });
    expect(empty).toEqual({ ok: false, error: 'OpenSCAD finished but wrote no mesh. Does the file make a solid?' });
  });
});

describe('store OpenSCAD import', () => {
  const installApi = (api: Record<string, unknown>) => {
    Object.defineProperty(globalThis, 'window', { value: { api }, configurable: true, writable: true });
  };
  const resetStore = () => {
    useStore.setState({
      objects: [],
      selectedId: null,
      selectedIds: [],
      mode: 'model',
      settings: { ...DEFAULT_SETTINGS },
      tool: null,
      preview: null,
      gcode: null,
      sliceStats: null,
      sliceSource: null,
      busy: false,
      busyText: '',
      notice: null,
      past: [],
      future: [],
      dirty: false,
      otherPlates: [],
      activePlateId: 'plate_test',
      activePlateName: 'Plate 1',
      openScadPath: '',
      openScadParams: '',
      openScadVersion: '',
      openScadChecked: false,
    });
  };

  beforeEach(() => {
    resetStore();
    installApi({});
  });

  test('renders a .scad file to an object in the middle of the plate, as one undo step', async () => {
    const calls: unknown[] = [];
    const rendered = cubeStl();
    installApi({
      renderScad: async (req: unknown) => {
        calls.push(req);
        return { ok: true, stl: rendered } satisfies OpenScadRenderResult;
      },
    });
    useStore.getState().setOpenScadPath('/apps/openscad');
    useStore.getState().setOpenScadParams('size=30');
    await useStore
      .getState()
      .importFiles([{ name: 'box.scad', ext: 'scad', data: new TextEncoder().encode('cube(10);'), path: '/home/me/cad/box.scad' }]);
    expect(calls.length).toBe(1);
    const req = calls[0] as { program: string; sourcePath: string; params: string; name: string };
    expect(req.program).toBe('/apps/openscad');
    expect(req.sourcePath).toBe('/home/me/cad/box.scad');
    expect(req.params).toBe('size=30');
    expect(req.name).toBe('box.scad');
    const st = useStore.getState();
    expect(st.notice).toBeNull();
    expect(st.objects.length).toBe(1);
    expect(st.objects[0].name).toBe('box');
    expect(st.objects[0].position).toEqual([110, 110, 0]);
    expect(st.past.length).toBe(1);
    const bb = worldManifold(st.objects[0]).boundingBox();
    expect(bb.max[0] - bb.min[0]).toBeCloseTo(10, 2);
    expect(bb.min[2]).toBeCloseTo(0, 4);
    st.undo();
    expect(useStore.getState().objects.length).toBe(0);
  });

  test('an OpenSCAD error shows a notice with the file name and adds nothing', async () => {
    installApi({ renderScad: async () => ({ ok: false, error: 'OpenSCAD failed (exit 1). ERROR: syntax error' }) });
    await useStore.getState().importFiles([{ name: 'bad.scad', ext: 'scad', data: new TextEncoder().encode('cube(') }]);
    const st = useStore.getState();
    expect(st.objects.length).toBe(0);
    expect(st.notice?.kind).toBe('error');
    expect(st.notice?.text).toBe('bad.scad: OpenSCAD failed (exit 1). ERROR: syntax error');
  });

  test('Find OpenSCAD saves the path and version, or says that OpenSCAD was not found', async () => {
    installApi({
      detectOpenScad: async (userPath: string) => ({ found: true, path: userPath || '/opt/openscad', version: '2021.01' }),
    });
    await useStore.getState().findOpenScad();
    let st = useStore.getState();
    expect(st.openScadPath).toBe('/opt/openscad');
    expect(st.openScadVersion).toBe('2021.01');
    expect(st.openScadChecked).toBe(true);
    expect(st.notice?.kind).toBe('info');
    expect(st.notice?.text).toBe('OpenSCAD 2021.01 is ready.');

    installApi({ detectOpenScad: async () => ({ found: false, path: '', version: '' }) });
    useStore.getState().setOpenScadPath('/wrong/path');
    expect(useStore.getState().openScadChecked).toBe(false);
    await useStore.getState().findOpenScad();
    st = useStore.getState();
    expect(st.openScadVersion).toBe('');
    expect(st.openScadChecked).toBe(true);
    expect(st.notice?.kind).toBe('error');
    expect(st.notice?.text).toBe('OpenSCAD was not found. Install it from openscad.org, or type the program path.');
  });
});

describe('OpenSCAD settings are kept between starts', () => {
  const store = new Map<string, string>();
  const hadLocal = 'localStorage' in globalThis;
  const savedLocal = (globalThis as { localStorage?: unknown }).localStorage;

  beforeEach(() => {
    store.clear();
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    if (hadLocal) Object.defineProperty(globalThis, 'localStorage', { value: savedLocal, configurable: true, writable: true });
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  test('the program path and the parameters round-trip, and bad values are dropped', () => {
    saveStoredState({ openScadPath: ' /opt/openscad ', openScadParams: 'size=30; holes=4' } as Parameters<typeof saveStoredState>[0]);
    const loaded = loadStoredState();
    expect(loaded.openScadPath).toBe('/opt/openscad');
    expect(loaded.openScadParams).toBe('size=30; holes=4');
    saveStoredState({ openScadPath: 42, openScadParams: null } as unknown as Parameters<typeof saveStoredState>[0]);
    const bad = loadStoredState();
    expect(bad.openScadPath).toBeUndefined();
    expect(bad.openScadParams).toBeUndefined();
  });
});
