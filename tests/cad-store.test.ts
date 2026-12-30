import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import Module from 'manifold-3d';
import initOpenCascade from 'replicad-opencascadejs';
import { buildPart, FeatureError, meshPart, readStep, startKernel, writeStep } from '../electron/cad-kernel';
import { parseStepInMain, setStepWasmPath } from '../electron/step';
import type { FeatureOf } from '../src/core/cadPart';
import { setKernel } from '../src/core/kernel';
import { deserializeProject } from '../src/core/project';
import { addSketchConstraint, emptySketch, rectangleSketch, type Pt2, type Sketch } from '../src/core/sketch';
import { drawCircle, drawLine, setDimension, type Spot } from '../src/core/sketchEdit';
import { DEFAULT_SETTINGS, type Vec3 } from '../src/core/types';
import type { CadExportItem } from '../src/shared/api';
import { cadIsCurrent } from '../src/renderer/cad-objects';
import { currentProjectBytes } from '../src/renderer/recovery';
import { useStore, worldManifold, worldTrianglePositions } from '../src/renderer/store';

let saved = '';

beforeAll(async () => {
  const wasm = await Module({ locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm') });
  wasm.setup();
  setKernel(wasm);
  setStepWasmPath(path.join(process.cwd(), 'node_modules/occt-import-js/dist/occt-import-js.wasm'));
  startKernel(await (initOpenCascade as unknown as (o: object) => Promise<Parameters<typeof startKernel>[0]>)({ print: () => undefined }));
}, 60_000);

// Test files can share one store, so leave an empty plate behind.
afterAll(() => {
  delete (globalThis as { window?: unknown }).window;
  useStore.setState({
    objects: [],
    selectedId: null,
    selectedIds: [],
    tool: null,
    directSelection: null,
    past: [],
    future: [],
    notice: null,
    cadDraft: null,
    cadError: null,
    settings: { ...DEFAULT_SETTINGS },
    sketch: rectangleSketch(),
    dirty: false,
  });
});

const s = () => useStore.getState();
const part = () => s().objects.find((o) => o.id === s().selectedId)!;
const world = () => worldManifold(part()).boundingBox();

beforeEach(() => {
  (globalThis as any).window = {
    api: {
      parseStep: parseStepInMain,
      buildCad: async (features: never[]) => {
        try {
          return { ok: true, mesh: meshPart(buildPart(features)) };
        } catch (e) {
          return { ok: false, error: (e as Error).message, ...(e instanceof FeatureError ? { featureId: e.featureId } : {}) };
        }
      },
      importCad: async (data: Uint8Array) => ({
        ok: true,
        parts: (await readStep(data)).map((brep) => ({
          brep,
          mesh: meshPart(buildPart([{ id: 'f1', kind: 'import', brep, source: '' }])),
        })),
      }),
      exportCad: async (items: CadExportItem[]) => ({ ok: true, text: await writeStep(items) }),
      saveBinary: async (_n: string, text: string) => ((saved = text), 'part.step'),
    },
  };
  useStore.setState({
    objects: [],
    selectedId: null,
    selectedIds: [],
    tool: null,
    directSelection: null,
    past: [],
    future: [],
    notice: null,
    cadDraft: null,
    cadError: null,
    settings: { ...DEFAULT_SETTINGS },
    sketch: rectangleSketch(),
  });
});

/** Pick the model's surface at a place on the plate, as a click does. */
function click(at: Vec3, edge: boolean, more = false): void {
  if (s().tool?.kind !== 'direct') s().startTool({ kind: 'direct' });
  const t = worldTrianglePositions(part());
  let best = { d: Infinity, face: 0 };
  for (let i = 0; i < t.length; i += 9) {
    const [a, b, c] = [0, 3, 6].map((k) => [t[i + k], t[i + k + 1], t[i + k + 2]]);
    // Dense samples are good enough to find the triangle under a point.
    for (let u = 0; u <= 1; u += 0.05)
      for (let v = 0; u + v <= 1.001; v += 0.05) {
        const d = Math.hypot(...[0, 1, 2].map((k) => a[k] + (b[k] - a[k]) * u + (c[k] - a[k]) * v - at[k]));
        if (d < best.d) best = { d, face: i / 9 };
      }
  }
  s().pickDirect(part().id, best.face, at, edge, more);
}

/** Closed outline with a size on each listed side. */
function outline(corners: Pt2[], sizes: Record<number, number>): Sketch {
  let sk = emptySketch();
  const ids: string[] = [];
  corners.forEach((at, i) => {
    const from: Spot = { at, id: ids[i] };
    const to: Spot = { at: corners[(i + 1) % corners.length], id: i === corners.length - 1 ? ids[0] : undefined };
    sk = drawLine(sk, from, to);
    const e = sk.entities[sk.entities.length - 1] as { a: string; b: string };
    ids[i] = e.a;
    if (i + 1 < corners.length) ids[i + 1] = e.b;
  });
  for (const [i, value] of Object.entries(sizes)) {
    const e = sk.entities[Number(i)] as { a: string; b: string };
    sk = addSketchConstraint(sk, 'distance', { a: e.a, b: e.b, value }).sketch;
  }
  return sk;
}

async function makeBracket(): Promise<void> {
  await s().openSketch('new');
  const sketch = outline(
    [
      [0, 0],
      [50, 0],
      [50, 6],
      [6, 6],
      [6, 40],
      [0, 40],
    ],
    { 0: 50, 1: 6, 4: 6, 5: 40 },
  );
  s().setDraft({ sketch, plane: { base: 'XZ', offset: 0 }, op: { kind: 'extrude', height: 30, twistDegrees: 0, draftAngle: 0 } });
  await s().finishSketch();
  expect(s().notice?.kind).toBe('info');
}

describe('CAD parts on the plate', () => {
  test('bracket: draw, drill, round, change the first sketch, export clean STEP', async () => {
    await makeBracket();
    const b = world();
    const at = (x: number, y: number, z: number): Vec3 => [b.min[0] + x, b.min[1] + y, b.min[2] + z];
    expect(b.min[2]).toBeCloseTo(0, 4);

    click(at(30, 8, 6), false);
    await s().addCadStep({ kind: 'hole', diameter: 5, depth: 5, through: true, head: 'counterbore', headDiameter: 9, headDepth: 2 });
    click(at(30, 22, 6), false);
    await s().addCadStep({ kind: 'hole', diameter: 5, depth: 5, through: true, head: 'plain', headDiameter: 9, headDepth: 2 });
    click(at(6, 15, 6), true);
    await s().addCadStep({ kind: 'round', size: 4 });
    click(at(50, 0, 3), true);
    click(at(50, 30, 3), true, true);
    await s().addCadStep({ kind: 'round', size: 5 });
    expect(s().cadError).toBeNull();
    expect(part().cad!.features.map((f) => f.kind)).toEqual(['solid', 'hole', 'hole', 'round', 'round']);
    expect((part().cad!.features[4] as FeatureOf<'round'>).edges).toHaveLength(2);
    const before = part().manifold.volume();
    const genus = part().manifold.genus();
    expect(genus).toBe(2);

    const step = part().cad!.features[0];
    await s().openSketch({ featureId: step.id });
    const draft = s().cadDraft!.step.sketch;
    const long = draft.constraints.find((c) => 'value' in c && c.value === 50)!;
    s().setDraft({ sketch: setDimension(draft, long.id, 70).sketch });
    await s().finishSketch();
    expect(s().cadDraft).toBeNull();
    expect(s().cadError).toBeNull();
    expect(world().max[0] - world().min[0]).toBeCloseTo(70, 3);
    expect(part().manifold.genus()).toBe(genus);
    expect(part().manifold.volume() - before).toBeCloseTo(20 * 6 * 30, 1);
    // The corner of the part stays where it was on the plate.
    expect(world().min[0]).toBeCloseTo(b.min[0], 3);

    await s().exportModelStep();
    expect(saved.match(/MANIFOLD_SOLID_BREP\(/g)).toHaveLength(1);
    expect(saved).toContain('CYLINDRICAL_SURFACE');
    // An independent reader finds one closed solid at the same place.
    const read = await parseStepInMain('b.step', new TextEncoder().encode(saved));
    expect(read.parts).toHaveLength(1);
    const xs = Array.from(read.parts![0].positions).filter((_, i) => i % 3 === 0);
    expect(Math.min(...xs)).toBeCloseTo(world().min[0], 2);
    expect(Math.max(...xs)).toBeCloseTo(world().max[0], 2);

    s().undo();
    expect(world().max[0] - world().min[0]).toBeCloseTo(50, 3);
    expect(cadIsCurrent(part())).toBe(true);
  }, 30_000);

  test('steps can be changed, turned off and deleted, and a change that fails keeps the model', async () => {
    await makeBracket();
    const id = part().cad!.features[0].id;
    const b = world();
    click([b.min[0] + 50, b.min[1], 3], true);
    await s().addCadStep({ kind: 'round', size: 5 });
    const round = part().cad!.features[1].id;
    const rounded = part().manifold;
    await s().changeCadStep(round, { size: 500 });
    expect(part().manifold).toBe(rounded);
    expect(s().cadError).toMatchObject({ featureId: round, objectId: part().id });
    await s().changeCadStep(round, { off: true });
    expect(part().manifold.volume()).toBeGreaterThan(rounded.volume());
    await s().removeCadStep(round);
    expect(part().cad!.features).toHaveLength(1);
    await s().removeCadStep(id);
    expect(part().cad!.features).toHaveLength(1);
    expect(s().notice?.kind).toBe('error');
  });

  test('two quick changes both count', async () => {
    await makeBracket();
    const step = part().cad!.features[0] as FeatureOf<'solid'>;
    const first = s().changeCadStep(step.id, { op: { ...step.op, height: 20 } });
    const second = s().changeCadStep(step.id, { flip: true });
    await Promise.all([first, second]);
    expect(part().cad!.features[0]).toMatchObject({ flip: true, op: { height: 20 } });
    expect(s().cadBusy).toBe(false);
  });

  test('picking works on a part that was turned, moved and resized', async () => {
    await makeBracket();
    s().updateTransform(part().id, { rotation: [0, 0, 90], scale: [2, 2, 2] });
    const b = world();
    // The flat leg points along +Y now.
    click([(b.min[0] + b.max[0]) / 2, b.min[1] + 60, 12], false);
    await s().addCadStep({ kind: 'hole', diameter: 5, depth: 5, through: true, head: 'plain', headDiameter: 9, headDepth: 2 });
    expect(s().cadError).toBeNull();
    const p = (part().cad!.features[1] as FeatureOf<'hole'>).points[0];
    expect(p[0]).toBeCloseTo(30, 0);
    expect(part().scale).toEqual([2, 2, 2]);
    expect(world().min[2]).toBeCloseTo(0, 3);
  });

  test('a sketch on a face cuts a pocket', async () => {
    await makeBracket();
    const b = world();
    click([b.min[0] + 30, b.min[1] + 15, 6], false);
    await s().openSketch('face');
    const draft = s().cadDraft!;
    expect(draft.backdrop.length).toBe(4);
    // Sketch zero is the part zero, so the leg spans x 6 to 50 and y -30 to 0.
    s().setDraft({
      sketch: drawCircle(draft.step.sketch, { at: [30, -15] }, [35, -15]),
      op: { kind: 'extrude', height: 2, twistDegrees: 0, draftAngle: 0 },
    });
    const before = part().manifold.volume();
    await s().finishSketch();
    expect(before - part().manifold.volume()).toBeCloseTo(Math.PI * 25 * 2, 0);
  });

  test('projects keep the history, and mesh edits mark it until it is restored', async () => {
    await makeBracket();
    const text = (await currentProjectBytes(s())) as string;
    const [loaded] = deserializeProject(text).objects;
    expect(cadIsCurrent(loaded as never)).toBe(true);
    useStore.setState({ objects: [loaded as never], selectedId: loaded.id, selectedIds: [loaded.id] });
    // Picking needs faces and edges, which are built again after loading.
    const b = world();
    click([b.min[0] + 50, b.min[1], 3], true);
    await s().addCadStep({ kind: 'bevel', size: 2 });
    expect(part().cad!.features).toHaveLength(2);

    const good = part().manifold.volume();
    click([b.min[0] + 30, b.min[1] + 15, 6], false);
    s().applyDirectEdit('extrude', 3);
    expect(cadIsCurrent(part())).toBe(false);
    await s().changeCadStep(part().cad!.features[1].id, { size: 1 });
    expect(s().notice?.text).toContain('Restore');
    await s().restoreCad();
    expect(cadIsCurrent(part())).toBe(true);
    expect(part().manifold.volume()).toBeCloseTo(good, 3);
  });

  test('STEP parts come in as CAD parts, keep names and take new steps', async () => {
    const data = new Uint8Array(fs.readFileSync('tests/fixtures/step-assembly.stp'));
    const names = (await parseStepInMain('a.stp', data)).parts!.map((p) => p.name);
    s().setSettings({ bedX: 6000, bedY: 6000, bedZ: 6000 });
    await s().importFiles([{ name: 'a.stp', ext: 'stp', data }]);
    expect(s().objects.map((o) => o.name)).toEqual(names);
    expect(s().objects.every(cadIsCurrent)).toBe(true);
    await s().importFiles([{ name: 'cube.step', ext: 'step', data: new Uint8Array(fs.readFileSync('tests/fixtures/step-cube.step')) }]);
    const b = world();
    click([(b.min[0] + b.max[0]) / 2, b.min[1], b.max[2]], true);
    s().applyDirectEdit('round', 2);
    await new Promise((r) => setTimeout(r, 200));
    expect(part().cad!.features.map((f) => f.kind)).toEqual(['import', 'round']);
    expect(part().manifold.volume()).toBeCloseTo(1000 - (4 - Math.PI) * 10, 0);
  }, 30_000);

  test('a mixed export keeps curves for CAD parts and says which models are flat', async () => {
    await makeBracket();
    s().addShape('box');
    s().selectMany(s().objects.map((o) => o.id));
    await s().exportModelStep();
    expect(saved.match(/MANIFOLD_SOLID_BREP\(/g)).toHaveLength(2);
    expect(s().notice?.text).toContain('1 of 2 models have flat faces');
  });
});
