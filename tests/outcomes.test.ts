import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deleteOutcome, listOutcomes, saveOutcome } from '../electron/outcomes';
import { PictureReader } from '../electron/picture-reader';
import { PICTURE_WEIGHTS } from '../src/core/pictureModel';
import { judgePicture } from '../src/core/pictureProblem';
import { suggestPrintFixes } from '../src/core/printOutcome';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { useStore } from '../src/renderer/store';
import type { PrintOutcome, PrintOutcomeInput } from '../src/shared/api';

const dirs: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-outcomes-test-'));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

function outcome(over: Partial<PrintOutcome> = {}): PrintOutcome {
  return {
    id: 'out_1',
    printerName: 'Shop',
    fileName: 'part.gcode',
    savedAt: 1000,
    state: 'failed',
    failureHeight: 12,
    failureLayer: 60,
    totalLayers: 150,
    gcodeSize: 50,
    settings: { ...DEFAULT_SETTINGS },
    spoolId: '3',
    webcamFrame: null,
    obicoAlert: false,
    notes: '',
    ...over,
  };
}

describe('the problem in the camera picture', () => {
  test('loose filament asks for a brim first, too little filament for heat and flow', () => {
    const o = outcome({ settings: { ...DEFAULT_SETTINGS, nozzleTemp: 235, flow: 100, wallSpeed: 60 } });
    expect(suggestPrintFixes(o, 'spaghetti')[0].id).toBe('first-layer');
    const thin = suggestPrintFixes(o, 'thin');
    expect(thin.map((f) => f.id)).toEqual(['more-filament', 'flow']);
    expect(thin[0].patch).toMatchObject({ nozzleTemp: 240, wallSpeed: 45 });
    expect(thin[1].patch).toEqual({ flow: 105 });
  });

  test('a nozzle that is already hot is never set cooler or hotter by the fix', () => {
    const o = outcome({ settings: { ...DEFAULT_SETTINGS, nozzleTemp: 260 } });
    expect(suggestPrintFixes(o, 'thin')[0].patch.nozzleTemp).toBe(260);
  });

  test('the answer follows the strongest piece and does not depend on its length', () => {
    const toward = PICTURE_WEIGHTS.map((w) => w);
    const away = PICTURE_WEIGHTS.map((w) => -w);
    expect(judgePicture([toward, toward])).toEqual({ problem: 'spaghetti', sure: true });
    expect(judgePicture([away])).toEqual({ problem: 'thin', sure: true });
    expect(judgePicture([toward.map((v) => v * 9)])).toEqual(judgePicture([toward]));
    expect(judgePicture([])).toBeNull();
    expect(judgePicture([[1, 2, 3]])).toBeNull();
    expect(judgePicture([PICTURE_WEIGHTS.map(() => 0)])).toBeNull();
  });

  test('reading needs the model and a picture, and a wrong download is thrown away', async () => {
    const dir = await tempDir();
    const reader = new PictureReader(
      { folder: dir, worker: '', wasmDir: '', pieces: () => null },
      { url: 'https://example.com/m', file: 'm.onnx', size: 3, sha256: '00' },
      (async () => new Response('abc')) as unknown as typeof fetch,
    );
    expect(await reader.read(null)).toEqual({ ok: false, error: 'There is no picture to read.' });
    expect((await reader.read('data:image/png;base64,AAAA')).error).toBe('Download the image model first.');
    const res = await reader.download(() => undefined);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('The image model was not installed.');
    expect(await fs.readdir(dir)).toEqual([]);
  });
});

describe('saved print outcomes', () => {
  test('an outcome keeps exact G-code, settings, layer, spool, frame and notes', async () => {
    const dir = await tempDir();
    const frame = 'data:image/jpeg;base64,AAAA';
    const res = await saveOutcome(dir, {
      printerName: 'Shop',
      fileName: 'desk-Plate 1.gcode',
      state: 'failed',
      failureHeight: 12,
      failureLayer: 60,
      totalLayers: 150,
      gcode: 'G28\nG1 X10 Y10\n',
      settings: { ...DEFAULT_SETTINGS, layerHeight: 0.28 },
      spoolId: '3',
      webcamFrame: frame,
      obicoAlert: true,
      notes: 'knocked loose',
    } as PrintOutcomeInput);
    expect(res.ok).toBe(true);
    const id = res.outcome!.id;
    expect(id).toMatch(/^out_/);
    const list = await listOutcomes(dir);
    expect(list.outcomes.length).toBe(1);
    const o = list.outcomes[0];
    expect(await fs.readFile(path.join(dir, `${id}.gcode`), 'utf8')).toBe('G28\nG1 X10 Y10\n');
    // The list says how much there is, and does not carry it.
    expect(o.gcodeSize).toBe(15);
    for (const got of [res.outcome, o]) expect(got).not.toHaveProperty('gcode');
    expect(o.settings!.layerHeight).toBe(0.28);
    expect(o.failureHeight).toBe(12);
    expect(o.failureLayer).toBe(60);
    expect(o.totalLayers).toBe(150);
    expect(o.spoolId).toBe('3');
    expect(o.webcamFrame).toBe(frame);
    expect(o.obicoAlert).toBe(true);
    expect(o.notes).toBe('knocked loose');
  });

  test('outcomes list newest first, replace by id and delete', async () => {
    const dir = await tempDir();
    await saveOutcome(dir, { id: 'old', state: 'failed', savedAt: 100, gcode: 'old' });
    await saveOutcome(dir, { id: 'new', state: 'cancelled', savedAt: 200, gcode: 'new' });
    expect((await listOutcomes(dir)).outcomes.map((o) => o.id)).toEqual(['new', 'old']);
    await saveOutcome(dir, { id: 'old', state: 'failed', savedAt: 300, gcode: 'old2' });
    const list = await listOutcomes(dir);
    expect(list.outcomes.map((o) => o.id)).toEqual(['old', 'new']);
    expect(list.outcomes[0].gcodeSize).toBe(4);
    expect(await fs.readFile(path.join(dir, 'old.gcode'), 'utf8')).toBe('old2');
    await deleteOutcome(dir, 'old');
    expect((await listOutcomes(dir)).outcomes.map((o) => o.id)).toEqual(['new']);
    expect((await fs.readdir(dir)).sort()).toEqual(['new.gcode', 'new.json']);
  });

  test('an outcome of an older version gives its G-code a file of its own', async () => {
    const dir = await tempDir();
    const { gcodeSize: _, ...old } = outcome();
    await fs.writeFile(path.join(dir, 'out_1.json'), JSON.stringify({ ...old, gcode: 'G28\nM84\n' }));
    for (let i = 0; i < 2; i++) {
      const [o] = (await listOutcomes(dir)).outcomes;
      expect(o).toEqual(outcome({ gcodeSize: 8 }));
      expect(JSON.parse(await fs.readFile(path.join(dir, 'out_1.json'), 'utf8'))).toEqual(o);
      expect(await fs.readFile(path.join(dir, 'out_1.gcode'), 'utf8')).toBe('G28\nM84\n');
    }
  });

  test('saving more than 40 outcomes removes the oldest files from the folder', async () => {
    const dir = await tempDir();
    for (let i = 0; i < 42; i++) {
      const res = await saveOutcome(dir, { id: `out${i}`, state: 'failed', savedAt: 1000 + i, gcode: `G${i}` });
      expect(res.ok).toBe(true);
    }
    const files = (await fs.readdir(dir)).filter((n) => n.endsWith('.json'));
    expect(files.length).toBe(40);
    expect(files).not.toContain('out0.json');
    expect(files).not.toContain('out1.json');
    expect((await fs.readdir(dir)).filter((n) => n.endsWith('.gcode')).length).toBe(40);
    const list = await listOutcomes(dir);
    expect(list.outcomes.length).toBe(40);
    expect(list.outcomes[0].id).toBe('out41');
    expect(list.outcomes[39].id).toBe('out2');
  });

  test('bad input and damaged files do not crash', async () => {
    const dir = await tempDir();
    expect((await saveOutcome(dir, null as unknown as PrintOutcomeInput)).ok).toBe(false);
    expect((await saveOutcome(dir, { state: 'weird' } as unknown as PrintOutcomeInput)).ok).toBe(false);
    await fs.writeFile(path.join(dir, 'broken.json'), 'not json');
    await fs.writeFile(path.join(dir, 'bad.json'), JSON.stringify({ id: '', state: 'failed' }));
    expect(await listOutcomes(dir)).toEqual({ outcomes: [] });
  });
});

describe('Fix this print suggestions', () => {
  test('a failure near the bed suggests a brim and a slower first layer', () => {
    const fixes = suggestPrintFixes(outcome({ failureHeight: 0.2 }));
    expect(fixes.length).toBeGreaterThanOrEqual(1);
    expect(fixes.length).toBeLessThanOrEqual(2);
    expect(fixes[0].id).toBe('first-layer');
    expect(fixes[0].patch.adhesion).toBe('brim');
    expect(fixes[0].patch.firstLayerSpeed).toBeLessThanOrEqual(15);
  });

  test('a failure above the bed with supports off suggests supports', () => {
    const fixes = suggestPrintFixes(outcome({ failureHeight: 12, settings: { ...DEFAULT_SETTINGS, support: false } }));
    expect(fixes.some((f) => f.id === 'supports')).toBe(true);
    const fix = fixes.find((f) => f.id === 'supports')!;
    expect(fix.patch.support).toBe(true);
    expect(fix.detail).toContain('12.0 mm');
  });

  test('an Obico alert adds a slower-wall and cooler-nozzle fix, and at most two fixes return', () => {
    const s = { ...DEFAULT_SETTINGS, support: true, infillDensity: 10, wallSpeed: 60, nozzleTemp: 215 };
    const fixes = suggestPrintFixes(outcome({ failureHeight: 12, obicoAlert: true, settings: s }));
    expect(fixes.length).toBeLessThanOrEqual(2);
    const obico = fixes.find((f) => f.id === 'obico');
    expect(obico).toBeDefined();
    expect(obico!.patch.wallSpeed).toBe(45);
    expect(obico!.patch.nozzleTemp).toBe(210);
  });

  test('low infill suggests an extra wall, and a missing settings record gives a safe fallback', () => {
    const fixes = suggestPrintFixes(outcome({ failureHeight: 15, settings: { ...DEFAULT_SETTINGS, support: true, infillDensity: 10 } }));
    expect(fixes.some((f) => f.id === 'walls')).toBe(true);
    const fallback = suggestPrintFixes(outcome({ settings: null }));
    expect(fallback.length).toBe(1);
    expect(fallback[0].id).toBe('generic');
    expect(fallback[0].patch).toEqual({});
  });
});

describe('store outcome actions', () => {
  const saved: PrintOutcome[] = [];
  const mockApi = {
    outcomesList: async () => ({ outcomes: saved.map((o) => ({ ...o })) }),
    outcomesSave: async (input: PrintOutcomeInput) => {
      const o = { ...outcome(), ...input, id: input.id ?? 'out_store', savedAt: Date.now() } as PrintOutcome;
      const at = saved.findIndex((x) => x.id === o.id);
      if (at >= 0) saved.splice(at, 1);
      saved.unshift(o);
      return { ok: true, outcome: o };
    },
    outcomesDelete: async (id: string) => {
      const at = saved.findIndex((x) => x.id === id);
      if (at >= 0) saved.splice(at, 1);
    },
  };

  afterAll(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  test('save, load and delete update the store list', async () => {
    saved.length = 0;
    Object.defineProperty(globalThis, 'window', { value: { api: mockApi }, configurable: true, writable: true });
    useStore.setState({ printOutcomes: [], notice: null });
    const out = await useStore.getState().savePrintOutcome({
      state: 'failed',
      fileName: 'part.gcode',
      failureHeight: 8,
      gcode: 'G28',
      settings: { ...DEFAULT_SETTINGS },
    });
    expect(out).not.toBeNull();
    expect(useStore.getState().printOutcomes.length).toBe(1);
    await useStore.getState().loadPrintOutcomes();
    expect(useStore.getState().printOutcomes[0].id).toBe(out!.id);
    await useStore.getState().deletePrintOutcome(out!.id);
    expect(useStore.getState().printOutcomes).toEqual([]);
    expect(saved).toEqual([]);
  });
});
