import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import * as THREE from 'three';
import Module from 'manifold-3d';
import { getKernel, setKernel } from '../src/core/kernel';
import { trianglesOfManifold } from '../src/core/direct';
import { chooseOrientation, preflightMesh, type PreflightSettings } from '../src/core/preflight';
import { thickenAmount, thickenManifold } from '../src/core/shapeOps';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { useStore, worldManifold } from '../src/renderer/store';
import { layerViewCut, worldTop } from '../src/renderer/scene';
import { capGeometry, LayerCaps } from '../src/renderer/viewport/layerCaps';
import { syncOverlays } from '../src/renderer/viewport/overlays';
import type { ViewportState } from '../src/renderer/viewport/types';

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

beforeEach(() => {
  useStore.setState({
    objects: [],
    selectedId: null,
    selectedIds: [],
    tool: null,
    past: [],
    future: [],
    dirty: false,
    settings: { ...DEFAULT_SETTINGS },
    preflight: null,
    preflightMarkers: [],
  });
});

const K = () => getKernel().Manifold;
const settings = (over: Partial<PreflightSettings> = {}): PreflightSettings => ({
  lineWidth: DEFAULT_SETTINGS.lineWidth,
  layerHeight: DEFAULT_SETTINGS.layerHeight,
  supportOverhangAngle: DEFAULT_SETTINGS.supportOverhangAngle,
  support: false,
  gapFill: false,
  adhesion: 'skirt',
  brimWidth: DEFAULT_SETTINGS.brimWidth,
  ...over,
});
const cubeAt = (w: number, d: number, h: number, x = 0, y = 0, z0 = 0) =>
  K()
    .cube([w, d, h], true)
    .translate([x, y, z0 + h / 2]);

/** Area of a triangulated geometry, indexed or not. */
function geometryArea(geometry: THREE.BufferGeometry): number {
  const pos = geometry.getAttribute('position');
  const index = geometry.getIndex();
  const count = index ? index.count : pos.count;
  let area = 0;
  for (let i = 0; i < count; i += 3) {
    const ia = index ? index.getX(i) : i;
    const ib = index ? index.getX(i + 1) : i + 1;
    const ic = index ? index.getX(i + 2) : i + 2;
    const ax = pos.getX(ia);
    const ay = pos.getY(ia);
    const bx = pos.getX(ib);
    const by = pos.getY(ib);
    const cx = pos.getX(ic);
    const cy = pos.getY(ic);
    area += Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) / 2;
  }
  return area;
}

describe('pre-slice checks', () => {
  test('a box on the bed passes all checks', () => {
    const pos = trianglesOfManifold(cubeAt(30, 30, 30));
    const report = preflightMesh(pos, settings());
    expect(report.ok).toBe(true);
    expect(report.issues).toEqual([]);
    expect(report.triangles).toBe(12);
  });

  test('a thin plate is flagged as a thin wall, and gap fill, brim then thick walls are offered', () => {
    const pos = trianglesOfManifold(cubeAt(30, 30, 0.4));
    const report = preflightMesh(pos, settings());
    const thin = report.issues.find((i) => i.kind === 'thin-wall');
    expect(thin).toBeDefined();
    expect(thin!.points.length).toBeGreaterThan(0);
    expect(thin!.fix).toBe('gap-fill');
    expect(report.ok).toBe(false);

    const filled = preflightMesh(pos, settings({ gapFill: true }));
    expect(filled.issues.find((i) => i.kind === 'thin-wall')!.fix).toBe('brim');

    const brimmed = preflightMesh(pos, settings({ gapFill: true, adhesion: 'brim', brimWidth: 5 }));
    const thick = brimmed.issues.find((i) => i.kind === 'thin-wall')!;
    expect(thick.fix).toBe('thicken');
    expect(thick.fixLabel).toBe('Thicken walls');

    // With gap fill and a brim on, growing the walls by one line width makes even the 0.4 mm plate thick enough.
    expect(thickenAmount(DEFAULT_SETTINGS.lineWidth)).toBeCloseTo(DEFAULT_SETTINGS.lineWidth, 5);
    expect(thickenAmount(0)).toBe(0.05);
    expect(thickenAmount(Number.NaN)).toBe(0.45);
    const grown = thickenManifold(cubeAt(30, 30, 0.4), thickenAmount(DEFAULT_SETTINGS.lineWidth));
    const after = preflightMesh(trianglesOfManifold(grown), settings({ gapFill: true, adhesion: 'brim', brimWidth: 5 }));
    expect(after.issues.some((i) => i.kind === 'thin-wall')).toBe(false);
  });

  test('an overhang above the bed is flagged, with supports or auto-orient as the fix', () => {
    // A T shape: a wide slab on a narrow stem. The slab underside hangs in the air.
    const shape = K().union(cubeAt(10, 10, 10), cubeAt(30, 30, 5, 0, 0, 10));
    const pos = trianglesOfManifold(shape);
    const off = preflightMesh(pos, settings());
    const over = off.issues.find((i) => i.kind === 'overhang');
    expect(over).toBeDefined();
    expect(over!.count).toBeGreaterThan(0);
    expect(over!.points.every((p) => p[2] > 5)).toBe(true);
    expect(over!.fix).toBe('supports');

    const on = preflightMesh(pos, settings({ support: true }));
    const overOn = on.issues.find((i) => i.kind === 'overhang');
    expect(overOn!.fix).toBe('orient');
    expect(overOn!.fixLabel).toBe('Auto-orient');
  });

  test('a downward face on the bed is not an overhang', () => {
    const pos = trianglesOfManifold(cubeAt(30, 30, 30));
    expect(preflightMesh(pos, settings({ supportOverhangAngle: 10 })).issues.some((i) => i.kind === 'overhang')).toBe(false);
  });

  test('a blade-like wedge is flagged as a sharp edge', () => {
    // A triangular prism with a 5.7 degree corner along the edge C-F.
    const A = [0, 0, 0],
      B = [10, 0, 0],
      C = [0, 1, 0];
    const D = [0, 0, 10],
      E = [10, 0, 10],
      F = [0, 1, 10];
    const tris = [
      [A, C, B],
      [D, E, F],
      [A, B, E],
      [A, E, D],
      [B, C, F],
      [B, F, E],
      [C, A, D],
      [C, D, F],
    ];
    const pos = new Float32Array(tris.flat(2));
    const report = preflightMesh(pos, settings());
    const sharp = report.issues.find((i) => i.kind === 'sharp-edge');
    expect(sharp).toBeDefined();
    expect(sharp!.count).toBeGreaterThanOrEqual(1);
    expect(sharp!.fix).toBe('repair');
    expect(sharp!.points.length).toBeGreaterThan(0);
  });

  test('a box does not have sharp knife edges', () => {
    const pos = trianglesOfManifold(cubeAt(30, 30, 30));
    expect(preflightMesh(pos, settings()).issues.some((i) => i.kind === 'sharp-edge')).toBe(false);
  });

  test('self-intersections and open holes are flagged for repair', () => {
    const box = trianglesOfManifold(cubeAt(20, 20, 20));
    // Open mesh: drop two triangles. It also has open edges (a hole).
    const open = box.slice(0, box.length - 18);
    const report = preflightMesh(open, settings());
    const mesh = report.issues.find((i) => i.kind === 'mesh');
    expect(mesh).toBeDefined();
    expect(mesh!.fix).toBe('repair');
    expect(mesh!.fixLabel).toBe('Repair mesh');
    expect(mesh!.message).toContain('Run Repair mesh to fix it.');
  });

  test('orientation choice rests a plate with a post on its flat base', () => {
    const plate = cubeAt(30, 30, 5);
    const post = cubeAt(8, 8, 20, 0, 0, 5);
    const pos = trianglesOfManifold(K().union(plate, post));
    const choice = chooseOrientation(pos, 50);
    expect(choice).not.toBeNull();
    expect(choice!.normal[2]).toBeLessThan(-0.99);
    expect(choice!.overhangArea).toBeLessThan(1);
    expect(choice!.height).toBeCloseTo(25, 5);
  });
});

describe('store pre-slice checks and auto-orient', () => {
  test('runPreflight fills the report and markers for the selected plate', async () => {
    useStore.getState().addShape('box');
    await useStore.getState().runPreflight();
    const st = useStore.getState();
    expect(st.preflight).not.toBeNull();
    expect(st.preflight!.issues).toEqual([]);
    expect(st.preflightMarkers).toEqual([]);
    expect(st.preflight!.triangles).toBeGreaterThan(0);
  });

  test('a thin scaled box shows warning markers, and edit clears the stale report', async () => {
    useStore.getState().addShape('box');
    const id = useStore.getState().objects[0].id;
    useStore.getState().updateTransform(id, { scale: [1, 1, 0.01] });
    await useStore.getState().runPreflight();
    const st = useStore.getState();
    expect(st.preflight!.issues.some((i) => i.kind === 'thin-wall')).toBe(true);
    expect(st.preflightMarkers.length).toBeGreaterThan(0);
    expect(st.preflightMarkers.every((m) => m.kind === 'thin-wall')).toBe(true);
    expect(st.preflightMarkers.every((m) => m.point.every(Number.isFinite))).toBe(true);

    useStore.getState().updateTransform(id, { scale: [1, 1, 1] });
    expect(useStore.getState().preflight).toBeNull();
    expect(useStore.getState().preflightMarkers).toEqual([]);
  });

  test('autoOrient turns a model so its best face rests on the bed and keeps it on the bed', () => {
    useStore.getState().addShape('box');
    const id = useStore.getState().objects[0].id;
    // Stand the box up on a thin edge and tilt it.
    useStore.getState().updateTransform(id, { rotation: [35, 0, 0] });
    useStore.getState().autoOrient(id);
    const obj = useStore.getState().objects[0];
    expect(obj.rotation.every(Number.isFinite)).toBe(true);
    const bb = worldManifold(obj).boundingBox();
    expect(bb.min[2]).toBeCloseTo(0, 3);
    // The box now rests flat on a square face.
    expect(bb.max[2] - bb.min[2]).toBeCloseTo(30, 1);
  });
});

describe('layer view', () => {
  test('setCheckLayer stores the layer and worldTop matches the world box top', () => {
    useStore.getState().setCheckLayer(12);
    expect(useStore.getState().checkLayer).toBe(12);
    useStore.getState().addShape('box');
    const id = useStore.getState().objects[0].id;
    useStore.getState().updateTransform(id, { rotation: [45, 0, 0], position: [110, 110, 10] });
    const obj = useStore.getState().objects[0];
    expect(worldTop(obj)).toBeCloseTo(worldManifold(obj).boundingBox().max[2], 5);
    expect(worldTop(obj)).toBeGreaterThan(10);
    useStore.getState().setCheckLayer(null);
    expect(useStore.getState().checkLayer).toBeNull();
  });

  test('the layer cut clamps to the model height after the model gets shorter', () => {
    useStore.getState().addShape('box');
    const obj = useStore.getState().objects[0];
    const top = worldTop(obj);
    const cut = layerViewCut([obj], 0.2, 1000);
    expect(cut.layer).toBe(cut.layerCount);
    expect(cut.layer).toBe(Math.ceil((top - 1e-6) / 0.2));
    expect(cut.layerZ).toBeCloseTo(cut.layerCount * 0.2, 5);
    const shrunken = { ...obj, scale: [1, 1, 0.2] as [number, number, number] };
    const shorter = layerViewCut([shrunken], 0.2, 1000);
    expect(shorter.layerCount).toBeLessThan(cut.layerCount);
    expect(shorter.layerZ).toBeCloseTo(shorter.layerCount * 0.2, 5);
  });

  test('a solid box cut in layer view gets a filled cross-section cap in world coordinates', () => {
    useStore.getState().addShape('box');
    const obj = useStore.getState().objects[0];
    const geometry = capGeometry(obj, 15);
    expect(geometry).not.toBeNull();
    const pos = geometry!.getAttribute('position');
    expect(pos.count).toBeGreaterThan(0);
    let minX = Infinity;
    for (let i = 0; i < pos.count; i++) {
      expect(pos.getZ(i)).toBeLessThan(15);
      expect(pos.getZ(i)).toBeGreaterThan(14.9);
      minX = Math.min(minX, pos.getX(i));
    }
    expect(geometryArea(geometry!)).toBeCloseTo(900, 0);
    // The cap is in world coordinates: the 30 mm wide box sits at the object's plate position.
    expect(minX).toBeCloseTo(obj.position[0] - 15, 1);
    expect(capGeometry(obj, 0)).toBeNull();
    expect(capGeometry(obj, 30)).toBeNull();
    expect(capGeometry(obj, 45)).toBeNull();
    geometry!.dispose();
  });

  test('an open box cut in layer view gets a ring cap with a hole, and caps clear when the view closes', () => {
    useStore.getState().addPart('open-box');
    const obj = useStore.getState().objects[0];
    const geometry = capGeometry(obj, 20);
    expect(geometry).not.toBeNull();
    // 90 × 60 mm outer wall minus the 85.2 × 55.2 mm inner opening.
    expect(geometryArea(geometry!)).toBeCloseTo(90 * 60 - 85.2 * 55.2, 0);
    geometry!.dispose();

    const caps = new LayerCaps();
    caps.sync([obj], 20, []);
    expect(caps.group.visible).toBe(true);
    expect(caps.group.children.length).toBe(1);
    caps.sync([obj], null, []);
    expect(caps.group.visible).toBe(false);
    expect(caps.group.children.length).toBe(0);
    caps.dispose();
  });

  test('caps follow rotation, mirror and scale, and drop hidden or removed objects', () => {
    useStore.getState().addShape('box');
    const id = useStore.getState().objects[0].id;
    useStore.getState().updateTransform(id, { rotation: [25, 10, 35], scale: [-1, 2, 1] });
    const obj = useStore.getState().objects[0];
    const bb = worldManifold(obj).boundingBox();
    const cut = (bb.min[2] + bb.max[2]) / 2;
    const geometry = capGeometry(obj, cut);
    expect(geometry).not.toBeNull();
    const pos = geometry!.getAttribute('position');
    for (let i = 0; i < pos.count; i++) expect(pos.getZ(i)).toBeGreaterThan(cut - 0.01);
    expect(geometryArea(geometry!)).toBeGreaterThan(0);
    geometry!.dispose();

    const caps = new LayerCaps();
    caps.sync([obj], cut, []);
    expect(caps.group.children.length).toBe(1);
    caps.sync([{ ...obj, visible: false }], cut, []);
    expect(caps.group.children.length).toBe(0);
    caps.sync([obj], cut, []);
    expect(caps.group.children.length).toBe(1);
    caps.sync([], cut, []);
    expect(caps.group.children.length).toBe(0);
    caps.dispose();
  });

  test('warning dots above the layer cut height are hidden, dots below stay', () => {
    const markers = [
      { kind: 'overhang' as const, point: [0, 0, 0.5] as [number, number, number] },
      { kind: 'thin-wall' as const, point: [0, 0, 2] as [number, number, number] },
    ];
    const stateFor = (checkLayerZ: number | null) =>
      ({
        tool: null,
        measurePoints: [],
        sketchPoints: [],
        directSelection: null,
        preflightMarkers: markers,
        preflightMap: null,
        checkLayerZ,
      }) as unknown as ViewportState;
    const group = new THREE.Group();
    syncOverlays(group, stateFor(1));
    expect(group.children.length).toBe(1);
    syncOverlays(group, stateFor(null));
    expect(group.children.length).toBe(2);
    syncOverlays(group, stateFor(2));
    expect(group.children.length).toBe(2);
    syncOverlays(group, stateFor(0.4));
    expect(group.children.length).toBe(0);
  });
});
