import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { getKernel, setKernel } from '../src/core/kernel';
import {
  addSketchArc,
  addSketchConstraint,
  addSketchLine,
  addSketchSpline,
  circleSketch,
  rectangleSketch,
  sketchContours,
  sketchIsSolved,
  sketchLoops,
  updateSketchPoint,
} from '../src/core/sketch';
import { buildFromSketch, defaultCadOperation, shellManifold, threadedPart } from '../src/core/cad';
import { findSharpEdges, trianglesOfManifold } from '../src/core/direct';
import {
  applyBrushDab,
  clearSculptMask,
  invertSculptMask,
  SCULPT_BRUSHES,
  sculptGridFromManifold,
  sculptMaskedCount,
} from '../src/core/sculpt';
import { manifoldsToStep } from '../src/core/step-export';
import {
  applyConfiguration,
  beamAnalysis,
  camGcode,
  captureConfiguration,
  drawingSvg,
  generativeLighten,
  sliceContoursAtZ,
  solveAssemblyJoints,
} from '../src/core/engineering';
import { manifoldsToObj } from '../src/core/exporters';
import { deserializeProject, serializeProject } from '../src/core/project';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { useStore, worldManifold, worldTrianglePositions } from '../src/renderer/store';

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

beforeEach(() => {
  useStore.getState().cancelTool();
  useStore.setState({
    objects: [],
    selectedId: null,
    selectedIds: [],
    tool: null,
    directSelection: null,
    past: [],
    future: [],
    dirty: false,
    settings: { ...DEFAULT_SETTINGS },
    sketch: rectangleSketch(),
    cadOp: defaultCadOperation('extrude'),
    joints: [],
    configurations: [],
  });
});

const cube = (size = 30) => getKernel().Manifold.cube([size, size, size], true);
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

/** Find the triangle whose normal points most upward and return its index and centroid. */
function topTriangle(solid: import('manifold-3d').Manifold): { idx: number; point: [number, number, number] } {
  const tris = trianglesOfManifold(solid);
  let best = { idx: -1, nz: -Infinity, point: [0, 0, 0] as [number, number, number] };
  for (let t = 0; t * 9 + 8 < tris.length; t++) {
    const o = t * 9;
    const ux = tris[o + 3] - tris[o], uy = tris[o + 4] - tris[o + 1], uz = tris[o + 5] - tris[o + 2];
    const vx = tris[o + 6] - tris[o], vy = tris[o + 7] - tris[o + 1], vz = tris[o + 8] - tris[o + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    if (nz / len > best.nz) {
      best = {
        idx: t,
        nz: nz / len,
        point: [(tris[o] + tris[o + 3] + tris[o + 6]) / 3, (tris[o + 1] + tris[o + 4] + tris[o + 7]) / 3, (tris[o + 2] + tris[o + 5] + tris[o + 8]) / 3],
      };
    }
  }
  return best;
}

describe('constrained 2D sketches', () => {
  test('rectangle and circle sketches are solved, closed and usable as profiles', () => {
    const rect = rectangleSketch(40, 30);
    expect(sketchIsSolved(rect)).toBe(true);
    expect(sketchLoops(rect).length).toBe(1);
    expect(sketchContours(rect).length).toBe(1);
    const circle = circleSketch(12, 'splines');
    expect(sketchIsSolved(circle)).toBe(true);
    expect(sketchContours(circle).length).toBe(1);
  });

  test('lines, arcs and splines add from the open chain and constraints drive points', () => {
    let s = rectangleSketch(20, 20);
    s = addSketchLine(s, 15);
    s = addSketchArc(s, 8);
    s = addSketchSpline(s, 18);
    expect(s.entities.some((e) => e.kind === 'line')).toBe(true);
    expect(s.entities.some((e) => e.kind === 'arc')).toBe(true);
    expect(s.entities.some((e) => e.kind === 'spline')).toBe(true);

    const p0 = s.points[0];
    const p1 = s.points[1];
    const res = addSketchConstraint(s, 'distance', { a: p0.id, b: p1.id, value: 33 });
    expect(res.error).toBeUndefined();
    const moved = updateSketchPoint(res.sketch, p0.id, { fixed: false, x: p0.x + 5 });
    expect(moved.points.length).toBe(res.sketch.points.length);
  });
});

describe('CAD operations', () => {
  test('extrude with draft and twist builds different solids', () => {
    const sketch = rectangleSketch(40, 30);
    const plain = buildFromSketch(sketch, { kind: 'extrude', height: 10, twistDegrees: 0, draftAngle: 0 });
    expect(near(plain.volume(), 40 * 30 * 10, 0.5)).toBe(true);
    const draft = buildFromSketch(sketch, { kind: 'extrude', height: 10, twistDegrees: 0, draftAngle: 10 });
    expect(draft.volume()).toBeLessThan(plain.volume());
    expect(draft.volume()).toBeGreaterThan(0);
    const twist = buildFromSketch(sketch, { kind: 'extrude', height: 10, twistDegrees: 45, draftAngle: 0 });
    expect(twist.volume()).toBeGreaterThan(0);
  });

  test('revolve, sweep and loft build closed solids from the same profile', () => {
    const offset = {
      points: [
        { id: 'a', x: 20, y: 0, fixed: true },
        { id: 'b', x: 30, y: 0, fixed: true },
        { id: 'c', x: 30, y: 10, fixed: true },
        { id: 'd', x: 20, y: 10, fixed: true },
      ],
      entities: [
        { id: 'e1', kind: 'line' as const, a: 'a', b: 'b' },
        { id: 'e2', kind: 'line' as const, a: 'b', b: 'c' },
        { id: 'e3', kind: 'line' as const, a: 'c', b: 'd' },
        { id: 'e4', kind: 'line' as const, a: 'd', b: 'a' },
      ],
      constraints: [],
    };
    const rev = buildFromSketch(offset, { kind: 'revolve', angle: 270, segments: 32 });
    expect(rev.volume()).toBeGreaterThan(1000);
    expect(rev.volume()).toBeLessThan(Math.PI * 30 * 30 * 10);
    const rect = rectangleSketch(10, 8);
    const sweepLine = buildFromSketch(rect, { kind: 'sweep', path: 'line', length: 20, radius: 5, turns: 2, angle: 180 });
    expect(sweepLine.volume()).toBeGreaterThan(0);
    const sweepCircle = buildFromSketch(rectangleSketch(4, 4), { kind: 'sweep', path: 'circle', length: 20, radius: 12, turns: 1, angle: 180 });
    expect(sweepCircle.volume()).toBeGreaterThan(0);
    const loft = buildFromSketch(rect, { kind: 'loft', height: 20, midScale: 0.8, topScale: 0.5, twistDegrees: 0, sections: 3 });
    expect(loft.volume()).toBeGreaterThan(0);
  });

  test('shell and threads change the solid as expected', () => {
    const c = cube(30);
    const open = shellManifold(c, 2, true);
    const closed = shellManifold(c, 2, false);
    expect(open.volume()).toBeLessThan(c.volume());
    expect(open.volume()).toBeGreaterThan(0);
    expect(closed.volume()).toBeGreaterThan(open.volume());
    const rod = threadedPart({ diameter: 16, pitch: 2, length: 20, depth: 1.2, internal: false });
    expect(rod.volume()).toBeGreaterThan(0);
    const nut = threadedPart({ diameter: 16, pitch: 2, length: 8, depth: 1.2, internal: true, wall: 10 });
    expect(nut.volume()).toBeGreaterThan(0);
  });

  test('store CAD build makes a CAD model and rebuilds it from the sketch', () => {
    const s = () => useStore.getState();
    s().setSketch(rectangleSketch(40, 20));
    s().setCadKind('extrude');
    s().setCadOp({ kind: 'extrude', height: 10, twistDegrees: 0, draftAngle: 0 });
    s().buildCad(false);
    expect(s().objects.length).toBe(1);
    expect(s().objects[0].cad?.op.kind).toBe('extrude');
    expect(near(worldManifold(s().objects[0]).volume(), 8000, 1)).toBe(true);
    s().setSketch(rectangleSketch(20, 20));
    s().updateTransform(s().selectedId!, { position: [120, 100, 0], rotation: [0, 0, 30], scale: [2, 1, 1] });
    s().buildCad(true);
    expect(s().objects.length).toBe(1);
    expect(near(worldManifold(s().objects[0]).volume(), 4000 * 2, 2)).toBe(true);
    expect(s().objects[0].position).toEqual([120, 100, 0]);
    expect(s().objects[0].rotation).toEqual([0, 0, 30]);
    expect(s().objects[0].scale).toEqual([2, 1, 1]);
  });
});

describe('direct feature additions', () => {
  test('replace face, hole and variable fillet keep an editable local feature list', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().selectedId!;
    s().startTool({ kind: 'direct' });
    const obj = () => s().objects.find((o) => o.id === id)!;

    const top1 = topTriangle(obj().manifold);
    s().pickDirect(id, top1.idx, [top1.point[0] + obj().position[0], top1.point[1] + obj().position[1], top1.point[2] + obj().position[2]], false);
    s().setFaceTiltX(10);
    s().applyDirectEdit('replaceFace', 5);
    expect(s().objects[0].features?.[0].kind).toBe('replaceFace');
    const replacedVol = worldManifold(obj()).volume();
    expect(replacedVol).not.toBeCloseTo(27000, 0);

    const top2 = topTriangle(obj().manifold);
    s().pickDirect(id, top2.idx, [top2.point[0] + obj().position[0], top2.point[1] + obj().position[1], top2.point[2] + obj().position[2]], false);
    s().setHoleThrough(true);
    s().applyDirectEdit('hole', 6);
    expect(s().objects[0].features?.[1].kind).toBe('hole');
    const holeVol = worldManifold(obj()).volume();
    expect(holeVol).toBeLessThan(replacedVol - 50);
    const holeFeature = s().objects[0].features![1];
    s().patchDirectFeature(id, holeFeature.id, { through: false, depth: 4 });
    const blindVol = worldManifold(obj()).volume();
    expect(blindVol).toBeGreaterThan(holeVol);

    // Rotation keeps the feature list because the picks are local.
    s().updateTransform(id, { rotation: [0, 0, 30], scale: [1.2, 1, 1] });
    expect(s().objects[0].features?.length).toBe(2);
    expect(s().objects[0].base).toBeDefined();
    s().updateTransform(id, { rotation: [0, 0, 0], scale: [1, 1, 1] });

    // Variable fillet on a box edge.
    const world = obj();
    const edges = findSharpEdges(worldTrianglePositions(world)).filter((e) => e.convex);
    const e = edges[0];
    const mid: [number, number, number] = [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, (e.a[2] + e.b[2]) / 2];
    s().pickDirect(id, 0, mid, true);
    expect(s().directSelection?.kind).toBe('edge');
    s().setVarRadiusStart(1);
    const before = worldManifold(obj()).volume();
    s().applyDirectEdit('vround', 3);
    expect(s().objects[0].features?.some((f) => f.kind === 'vround')).toBe(true);
    expect(worldManifold(obj()).volume()).toBeLessThan(before);
  });

  test('mirror and circular pattern keep the feature list', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().selectedId!;
    s().startTool({ kind: 'direct' });
    const obj = () => s().objects.find((o) => o.id === id)!;
    const top = topTriangle(obj().manifold);
    s().pickDirect(id, top.idx, top.point, false);
    s().applyDirectEdit('extrude', 5);
    expect(s().objects[0].features?.length).toBe(1);
    const beforeMirror = worldManifold(obj()).volume();
    s().mirror(id, 0);
    expect(s().objects[0].features?.length).toBe(1);
    expect(near(worldManifold(s().objects[0]).volume(), beforeMirror, 1)).toBe(true);
    expect(beforeMirror).toBeGreaterThan(27000);
    s().pattern({ mode: 'circular', count: 3, dx: 0, dy: 0, dz: 0, angle: 120 });
    expect(s().objects.length).toBe(3);
    expect(s().objects.every((o) => o.features?.length === 1)).toBe(true);

    // A turned model also keeps the list when mirrored, and its volume stays the same.
    s().updateTransform(id, { rotation: [0, 0, 25] });
    const beforeTurnMirror = worldManifold(s().objects[0]).volume();
    s().mirror(id, 1);
    const turned = s().objects.find((o) => o.id === id)!;
    expect(turned.features?.length).toBe(1);
    expect(turned.rotation).toEqual([0, 0, 25]);
    expect(near(worldManifold(turned).volume(), beforeTurnMirror, 1)).toBe(true);
  });
});

describe('store shell, thread and undo fixes', () => {
  test('shellSelected hollows the selected model and keeps its transform; addThread adds rod and nut', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().selectedId!;
    s().updateTransform(id, { position: [100, 90, 0], rotation: [0, 0, 15], scale: [1.5, 1, 1] });
    const before = worldManifold(s().objects[0]).volume();
    s().shellSelected(2, true);
    const shelled = s().objects.find((o) => o.id === id)!;
    expect(shelled.manifold.volume()).toBeLessThan(before);
    expect(shelled.manifold.volume()).toBeGreaterThan(0);
    expect(shelled.position).toEqual([100, 90, 0]);
    expect(shelled.rotation).toEqual([0, 0, 15]);
    expect(shelled.scale).toEqual([1.5, 1, 1]);
    s().addThread({ diameter: 12, pitch: 2, length: 20, depth: 1.2, internal: false });
    expect(s().objects.length).toBe(2);
    expect(s().objects[1].name).toBe('Threaded rod');
    s().addThread({ diameter: 12, pitch: 2, length: 8, depth: 1.2, internal: true, wall: 4 });
    expect(s().objects.length).toBe(3);
    expect(s().objects[2].name).toBe('Threaded nut');
  });

  test('undo restores joints and configurations, and a sculpt undo drops layer state', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    s().addShape('cylinder');
    const [a, b] = s().objects;
    const before = [...b.position];
    s().addJoint('distance', a.id, b.id, 45);
    expect(s().joints.length).toBe(1);
    expect(s().objects[1].position).not.toEqual(before);
    s().undo();
    expect(s().joints.length).toBe(0);
    expect(s().objects[1].position).toEqual(before);
    s().captureConfig('One');
    expect(s().configurations.length).toBe(1);
    s().undo();
    expect(s().configurations.length).toBe(0);

    // Sculpt layers are dropped when Undo steps back to an earlier stroke.
    s().addShape('box');
    const id = s().selectedId!;
    s().setSculptVoxel(4);
    s().startTool({ kind: 'sculpt' });
    s().setSculptBrush('inflate');
    s().setSculptRadius(8);
    const bb = worldManifold(s().objects.find((o) => o.id === id)!).boundingBox();
    const p: [number, number, number] = [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, bb.max[2]];
    s().sculptPointer({ phase: 'start', point: p, normal: [0, 0, 1], delta: null });
    s().captureSculptLayer();
    expect(s().sculptLayers.length).toBe(1);
    s().undo();
    expect(s().tool?.kind).toBe('sculpt');
    expect(s().sculptLayers.length).toBe(0);
  });
});

describe('sculpt additions', () => {
  test('twelve brushes exist and the mask blocks brush changes', () => {
    expect(SCULPT_BRUSHES.length).toBe(12);
    const ids = SCULPT_BRUSHES.map((b) => b.id);
    for (const id of ['draw', 'clay', 'crease', 'scrape', 'twist', 'texture', 'mask']) {
      expect(ids).toContain(id as never);
    }
    const grid = sculptGridFromManifold(cube(30), 3);
    const top = { center: [0, 0, 15] as [number, number, number], normal: [0, 0, 1] as [number, number, number] };
    expect(applyBrushDab(grid, { brush: 'mask', ...top, radius: 8, strength: 1 })).toBe(true);
    const masked = sculptMaskedCount(grid);
    expect(masked).toBeGreaterThan(0);
    invertSculptMask(grid);
    expect(sculptMaskedCount(grid)).toBeGreaterThan(0);
    expect(sculptMaskedCount(grid)).not.toBe(masked);
    clearSculptMask(grid);
    expect(sculptMaskedCount(grid)).toBe(0);
  });

  test('store saves detail layers, hides them and sets symmetry', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().selectedId!;
    s().setSculptVoxel(4);
    s().startTool({ kind: 'sculpt' });
    expect(s().tool?.kind).toBe('sculpt');
    s().setSculptSymmetry('x');
    expect(s().sculptSymmetry).toBe('x');
    s().setSculptBrush('inflate');
    s().setSculptRadius(8);
    const obj = s().objects.find((o) => o.id === id)!;
    const bb = worldManifold(obj).boundingBox();
    const p: [number, number, number] = [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, bb.max[2]];
    const baseVol = worldManifold(s().objects.find((o) => o.id === id)!).volume();
    s().sculptPointer({ phase: 'start', point: p, normal: [0, 0, 1], delta: null });
    const sculptedVol = worldManifold(s().objects.find((o) => o.id === id)!).volume();
    expect(sculptedVol).not.toBeCloseTo(baseVol, 0);
    s().captureSculptLayer();
    expect(s().sculptLayers.length).toBe(1);
    const layer = s().sculptLayers[0];
    s().setSculptLayerVisible(layer.id, false);
    const hiddenVol = worldManifold(s().objects.find((o) => o.id === id)!).volume();
    expect(hiddenVol).toBeLessThan(sculptedVol);
    s().setSculptLayerVisible(layer.id, true);
    s().setSculptLayerOpacity(layer.id, 0.5);
    const halfVol = worldManifold(s().objects.find((o) => o.id === id)!).volume();
    expect(halfVol).toBeGreaterThan(hiddenVol);
    expect(halfVol).toBeLessThan(sculptedVol);
    s().setBoxUv(true);
    expect(s().objects.find((o) => o.id === id)?.uv).toBe('box');
  });
});

describe('STEP, drawing, CAM, joints, configurations, simulation and generative', () => {
  test('STEP export is a valid AP214 faceted B-rep solid', () => {
    const c = cube(20);
    const text = manifoldsToStep([{ name: 'Box', manifold: c }]);
    expect(text.startsWith('ISO-10303-21;')).toBe(true);
    expect(text).toContain('MANIFOLD_SOLID_BREP');
    expect(text).toContain('CLOSED_SHELL');
    expect(text).toContain('ADVANCED_FACE');
    expect(text.trimEnd().endsWith('END-ISO-10303-21;')).toBe(true);
    const faces = text.match(/ADVANCED_FACE/g)?.length ?? 0;
    expect(faces).toBe(c.numTri());
    const edges = text.match(/EDGE_CURVE/g)?.length ?? 0;
    expect(edges).toBeGreaterThan(0);
  });

  test('OBJ export writes box UV coordinates and face texture indices', () => {
    const text = manifoldsToObj([{ name: 'Box', manifold: cube(10), uv: 'box' }]);
    expect(text).toContain('\nvt ');
    expect(text).toMatch(/f \d+\/\d+ \d+\/\d+ \d+\/\d+/);
    expect(text).toContain('\nv ');
  });

  test('assembly joints solve fixed, distance and angle links', () => {
    const objects = [
      { id: 'a', position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 10] as [number, number, number] },
      { id: 'b', position: [10, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number] },
      { id: 'c', position: [0, 10, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number] },
    ];
    const solved = solveAssemblyJoints(objects, [
      { id: 'j1', kind: 'distance', a: 'a', b: 'b', value: 25 },
      { id: 'j2', kind: 'angle', a: 'a', b: 'c', value: 45 },
      { id: 'j3', kind: 'fixed', a: 'a', b: 'c', value: 0, offset: [0, 30, 0] },
    ]);
    const b = solved.find((o) => o.id === 'b')!;
    expect(near(Math.hypot(b.position[0], b.position[1], b.position[2]), 25, 1e-6)).toBe(true);
    const c = solved.find((o) => o.id === 'c')!;
    expect(c.position).toEqual([0, 30, 0]);
    expect(c.rotation).toEqual([0, 0, 10]);
    const onlyAngle = solveAssemblyJoints(objects, [{ id: 'j', kind: 'angle', a: 'a', b: 'c', value: 45 }]);
    expect(onlyAngle.find((o) => o.id === 'c')!.rotation[2]).toBe(55);
  });

  test('configurations capture and apply transforms', () => {
    const objects = [
      { id: 'a', position: [1, 2, 3] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number], visible: true, color: '#fff' },
      { id: 'b', position: [5, 5, 0] as [number, number, number], rotation: [0, 0, 20] as [number, number, number], scale: [2, 1, 1] as [number, number, number], visible: true, color: '#000' },
    ];
    const cfg = captureConfiguration('c1', 'Open', objects);
    const changed = objects.map((o) => ({ ...o, position: [99, 99, 0] as [number, number, number], visible: false }));
    const back = applyConfiguration(changed, cfg);
    expect(back[1].position).toEqual([5, 5, 0]);
    expect(back[1].visible).toBe(true);
    expect(back[1].scale).toEqual([2, 1, 1]);
  });

  test('drawing SVG has three views and dimensions', () => {
    const tris = trianglesOfManifold(cube(20));
    const svg = drawingSvg([{ name: 'Box', triangles: tris }], 'Test');
    expect(svg).toContain('<svg');
    expect(svg).toContain('Top');
    expect(svg).toContain('Front');
    expect(svg).toContain('Right');
    expect(svg).toContain('20.0 mm');
  });

  test('beam analysis gives stress, sag, safety factor and a pass/fail result', () => {
    const good = beamAnalysis({ lengthMm: 100, widthMm: 20, heightMm: 10, loadN: 10, material: 'pla' });
    expect(good.stressMpa).toBeCloseTo(3, 2);
    expect(good.safetyFactor).toBeGreaterThan(1.5);
    expect(good.ok).toBe(true);
    const weak = beamAnalysis({ lengthMm: 100, widthMm: 10, heightMm: 5, loadN: 100, material: 'pla' });
    expect(weak.safetyFactor).toBeLessThan(1.5);
    expect(weak.ok).toBe(false);
  });

  test('generative design makes a lighter shelled concept', () => {
    const c = cube(30);
    const shellOnly = shellManifold(c, 2, false);
    const light = generativeLighten(c, { wall: 2, spacing: 12, holeDiameter: 6 });
    expect(light.isEmpty()).toBe(false);
    expect(light.volume()).toBeGreaterThan(0);
    expect(light.volume()).toBeLessThan(shellOnly.volume());
  });

  test('CAM slices contours and writes 2.5D G-code', () => {
    const tris = trianglesOfManifold(cube(30).translate([0, 0, 15]));
    const loops = sliceContoursAtZ(tris, 15);
    expect(loops.length).toBe(1);
    expect(loops[0].length).toBeGreaterThan(3);
    const g = camGcode(tris, { toolDiameter: 3, stepdown: 2, feed: 600, plunge: 180, safeZ: 10 });
    expect(g).toContain('G21');
    expect(g).toContain('G90');
    expect(g).toContain('G1 X');
    expect(g).toContain('(pass 1');
    expect(g).toContain('M2');
  });

  test('project save keeps feature history, CAD data, UV, joints and configurations', () => {
    const c = cube(30);
    const top = trianglesOfManifold(c).slice(0, 9);
    const base = cube(30);
    const obj = {
      id: 'o1',
      name: 'Box',
      color: '#6ea8fe',
      position: [0, 0, 15] as [number, number, number],
      rotation: [0, 0, 0] as [number, number, number],
      scale: [1, 1, 1] as [number, number, number],
      visible: true,
      manifold: c,
      uv: 'box',
      base,
      features: [{ id: 'f1', kind: 'extrude', amount: 5, faceTriangles: top, normal: [0, 0, 1] as [number, number, number] }],
      featureOrigin: [0, 0, 15] as [number, number, number],
      cad: { sketch: rectangleSketch(20, 10), op: { kind: 'extrude', height: 10, twistDegrees: 0, draftAngle: 0 } },
    };
    const text = serializeProject([obj], { ...DEFAULT_SETTINGS }, {
      sketch: rectangleSketch(30, 30),
      cadOp: { kind: 'revolve', angle: 180, segments: 32 },
      joints: [{ id: 'j1', kind: 'distance', a: 'o1', b: 'o1', value: 5 }],
      configurations: [{ id: 'c1', name: 'One', objects: [{ id: 'o1', position: [0, 0, 15], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true, color: '#6ea8fe' }] }],
    });
    const loaded = deserializeProject(text);
    const o = loaded.objects[0];
    expect(o.uv).toBe('box');
    expect(o.base).toBeDefined();
    expect(o.features?.length).toBe(1);
    expect((o.features![0] as { faceTriangles: unknown }).faceTriangles).toBeInstanceOf(Float32Array);
    expect(o.cad).toBeDefined();
    expect(loaded.sketch).toBeDefined();
    expect((loaded.cadOp as { kind: string }).kind).toBe('revolve');
    expect(loaded.joints?.length).toBe(1);
    expect(loaded.configurations?.length).toBe(1);
  });

  test('store generative design adds a lightened model', () => {
    const s = () => useStore.getState();
    s().addShape('box');
    s().generativeDesign({ wall: 2, spacing: 12, holeDiameter: 6 });
    expect(s().objects.length).toBe(2);
    expect(s().objects[1].name).toContain('light');
    expect(s().objects[1].manifold.volume()).toBeLessThan(s().objects[0].manifold.volume());
  });
});
