import { afterAll, beforeAll, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CadEngine } from '../electron/cad-host';
import { defaultCadOperation } from '../src/core/cad';
import type { CadFeature } from '../src/core/cadPart';
import { emptySketch, rectangleSketch } from '../src/core/sketch';
import { buildCadWorker } from '../scripts/cad-worker';

let dir = '';
let engine: CadEngine;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-cad-'));
  const worker = path.join(dir, 'cad-worker.cjs');
  await buildCadWorker(path.resolve('.'), worker);
  engine = new CadEngine({ worker, wasm: path.resolve('node_modules/replicad-opencascadejs/dist/replicad_single.wasm') });
}, 60_000);

afterAll(async () => {
  engine.stop();
  await fs.rm(dir, { recursive: true, force: true });
});

const box = (sketch = rectangleSketch(40, 30)): CadFeature[] => [
  { id: 'f1', kind: 'solid', sketch, op: defaultCadOperation('extrude'), plane: { base: 'XY', offset: 0 }, mode: 'add' },
];

test('the worker builds, reports the failing step, exports and imports', async () => {
  const good = await engine.build(box());
  expect(good.ok ? good.mesh.volume : 0).toBeCloseTo(24000, 3);
  const bad = await engine.build(box(emptySketch()));
  expect(bad).toMatchObject({ ok: false, featureId: 'f1' });
  const step = await engine.export([{ name: 'Box', color: '#ff0000', features: box() }]);
  expect(step.text).toStartWith('ISO-10303-21;');
  const back = await engine.import(new TextEncoder().encode(step.text));
  expect(back.parts).toHaveLength(1);
  expect(back.parts![0].mesh.volume).toBeCloseTo(24000, 3);
  const broken = await engine.import(new TextEncoder().encode('not a step file'));
  expect(broken.ok).toBe(false);
}, 60_000);

test('a stopped worker answers waiting jobs and starts again', async () => {
  const waiting = engine.build(box());
  engine.stop();
  expect(await waiting).toMatchObject({ ok: false, error: 'The CAD engine stopped. Try again.' });
  expect((await engine.build(box())).ok).toBe(true);
}, 60_000);
