// Cancel while the plate is sliced: the slicer program, the worker and the store.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'manifold-3d';
import { runExternalSlicer } from '../electron/external-slicer';
import { setKernel } from '../src/core/kernel';
import { trianglesOfManifold } from '../src/core/direct';
import { getKernel } from '../src/core/kernel';
import { trianglesToBinarySTL } from '../src/core/stl';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { cancelRecoverySave } from '../src/renderer/recovery';
import { useStore } from '../src/renderer/store';
import { createWorkerRpc, type WorkerReply } from '../src/renderer/worker-rpc';

const st = () => useStore.getState();
const GCODE = 'G28\nG1 X100 Y100 Z0.2 E0 F3000\nG1 X120 Y100 E1\n';
let tmp = '';

beforeAll(async () => {
  const wasm = await Module({ locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm') });
  wasm.setup();
  setKernel(wasm);
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-cancel-'));
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  cancelRecoverySave();
  useStore.setState({
    objects: [],
    otherPlates: [],
    plateSlices: {},
    gcode: null,
    preview: null,
    mode: 'model',
    dirty: false,
    notice: null,
  });
  delete (globalThis as { window?: unknown }).window;
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (done: () => boolean) => {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 25));
  return done();
};

// Windows cannot start a shell script as a program.
test.skipIf(process.platform === 'win32')('cancel ends the slicer program with everything it started, and removes its files', async () => {
  const exe = path.join(tmp, 'orca-slicer');
  const pids = path.join(tmp, 'pids');
  fs.writeFileSync(exe, `#!/bin/sh\nsleep 60 &\necho $$ $! > '${pids}'\nwait\n`, { mode: 0o755 });
  const folders = () => fs.readdirSync(os.tmpdir()).filter((n) => /^meshslice-\w{6}$/.test(n));
  const before = folders();
  const box = trianglesToBinarySTL(trianglesOfManifold(getKernel().Manifold.cube([10, 10, 10])));
  const run = new AbortController();
  const sliced = runExternalSlicer(
    { engine: 'orca', path: exe, objects: [{ name: 'box', stl: box }], blockers: [], settings: { ...DEFAULT_SETTINGS, engine: 'orca' } },
    undefined,
    undefined,
    run.signal,
  );
  expect(await until(() => fs.existsSync(pids) && fs.readFileSync(pids, 'utf8').endsWith('\n'))).toBe(true);
  const started = fs.readFileSync(pids, 'utf8').trim().split(' ').map(Number);
  expect(started.every(alive)).toBe(true);
  run.abort();
  expect(await sliced).toEqual({ ok: false, error: 'Slicing was canceled.' });
  expect(await until(() => !started.some(alive))).toBe(true);
  expect(folders().filter((n) => !before.includes(n))).toEqual([]);
});

test('cancel ends the worker, and the next slice gets a new one', async () => {
  const made: { ended: boolean; onmessage?: (e: { data: WorkerReply }) => void; asked: number[] }[] = [];
  const start = () => {
    const w = {
      ended: false,
      asked: [] as number[],
      postMessage: (m: { id: number }) => w.asked.push(m.id),
      terminate: () => {
        w.ended = true;
      },
    };
    made.push(w);
    return w as unknown as Worker;
  };
  const had = { Worker: globalThis.Worker, document: (globalThis as { document?: unknown }).document };
  Object.assign(globalThis, { Worker: class {}, document: {} });
  try {
    const rpc = createWorkerRpc<string, WorkerReply>(start, () => ({ message: {}, transfer: [] }));
    const run = new AbortController();
    const first = rpc('a', run.signal);
    run.abort(new Error('stop'));
    await expect(first).rejects.toThrow('stop');
    expect(made[0].ended).toBe(true);
    const second = rpc('b');
    expect(made.length).toBe(2);
    made[1].onmessage?.({ data: { id: made[1].asked[0], ok: true } });
    expect((await second)?.ok).toBe(true);
    // Too late: the finished request is not touched.
    run.abort();
    expect(made[1].ended).toBe(false);
  } finally {
    globalThis.Worker = had.Worker;
    if (had.document === undefined) delete (globalThis as { document?: unknown }).document;
    else Object.assign(globalThis, { document: had.document });
  }
});

describe('Cancel in the window', () => {
  let canceled = 0;
  let running = 0;
  let finish: ((r: unknown) => void) | null = null;
  beforeEach(() => {
    canceled = 0;
    running = 0;
    finish = null;
    const api = {
      cancelSlicer: () => canceled++,
      runSlicer: () => {
        running++;
        return new Promise((r) => (finish = r));
      },
    };
    Object.defineProperty(globalThis, 'window', { value: { api }, configurable: true, writable: true });
    useStore.setState({
      objects: [],
      otherPlates: [],
      plateSlices: {},
      busy: false,
      gcode: null,
      preview: null,
      mode: 'model',
      notice: null,
      settings: { ...DEFAULT_SETTINGS, engine: 'orca', externalPath: '/opt/orca' },
    });
    st().addShape('box');
  });

  test('it stops the slicer, says so, and the plate can be sliced again', async () => {
    const first = st().sliceNow();
    await until(() => running === 1);
    expect(st().canCancelSlice).toBe(true);
    st().cancelSlice();
    await first;
    expect(canceled).toBe(1);
    expect(st()).toMatchObject({ busy: false, canCancelSlice: false, gcode: null, mode: 'model' });
    expect(st().notice).toEqual({ kind: 'info', text: 'Slicing was canceled.' });
    // The answer of the ended program comes later and changes nothing.
    finish?.({ ok: true, gcode: GCODE });
    await new Promise((r) => setTimeout(r, 20));
    expect(st().gcode).toBeNull();

    const second = st().sliceNow();
    await until(() => running === 2);
    finish?.({ ok: true, gcode: GCODE });
    await second;
    expect(st().gcode).toContain('G1 X120');
    expect(st().canCancelSlice).toBe(false);
  });

  test('a click before the slicer has started also counts', async () => {
    const slice = st().sliceNow();
    await until(() => st().canCancelSlice);
    st().cancelSlice();
    await slice;
    expect(running).toBe(0);
    expect(st().busy).toBe(false);
  });

  test('with several plates, the finished ones stay and the others are not started', async () => {
    const box = st().objects;
    const plate = (n: number) => ({ id: `extra_${n}`, name: `Plate ${n}`, objects: box, settings: st().settings });
    useStore.setState({ activePlateId: 'plate_1', activePlateName: 'Plate 1', otherPlates: [plate(2), plate(3)] });
    const all = st().sliceAllPlates();
    await until(() => running === 1);
    finish?.({ ok: true, gcode: GCODE });
    await until(() => running === 2);
    st().cancelSlice();
    expect(await all).toBe(false);
    expect(running).toBe(2);
    expect(Object.keys(st().plateSlices)).toEqual(['plate_1']);
    expect(st().notice?.kind).toBe('info');
    expect(st().notice?.text).toStartWith('Slicing was canceled. Sliced 1 of 3 plates');
  });
});
