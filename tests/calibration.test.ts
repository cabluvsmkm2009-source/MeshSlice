import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { getKernel, setKernel } from '../src/core/kernel';
import { CALIBRATION_TOOLS, buildCalibration, findCalibration } from '../src/core/calibration';
import { DEFAULT_SETTINGS, type PrintSettings } from '../src/core/types';
import { slice } from '../src/core/slicer';
import { useStore, worldManifold } from '../src/renderer/store';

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
  });
});

const dims = (m: ReturnType<typeof buildCalibration>) => {
  const bb = m.boundingBox();
  return [bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]];
};

const contourBoxes = (m: ReturnType<typeof buildCalibration>, z: number) =>
  m
    .slice(z)
    .toPolygons()
    .map((poly) => {
      const xs = poly.map((p) => p[0]);
      const ys = poly.map((p) => p[1]);
      return {
        x0: Math.min(...xs),
        x1: Math.max(...xs),
        y0: Math.min(...ys),
        y1: Math.max(...ys),
        cx: xs.reduce((a, b) => a + b, 0) / xs.length,
        cy: ys.reduce((a, b) => a + b, 0) / ys.length,
      };
    });

describe('calibration test list', () => {
  test('every test builds one solid that sits on Z = 0 and fits a 120 mm bed', () => {
    expect(CALIBRATION_TOOLS.length).toBe(11);
    const ids = new Set<string>();
    for (const def of CALIBRATION_TOOLS) {
      expect(def.id).not.toBe('');
      expect(ids.has(def.id)).toBe(false);
      ids.add(def.id);
      expect(def.label.length).toBeGreaterThan(2);
      expect(def.description.length).toBeGreaterThan(30);
      expect(findCalibration(def.id)).toBe(def);
      const solid = buildCalibration(def.id);
      expect(solid.isEmpty()).toBe(false);
      expect(solid.volume()).toBeGreaterThan(0);
      expect(solid.numTri()).toBeGreaterThan(0);
      const bb = solid.boundingBox();
      expect(bb.min[2]).toBeCloseTo(0, 4);
      const [w, d] = dims(solid);
      expect(w).toBeGreaterThan(10);
      expect(d).toBeGreaterThan(10);
      // Centered on X/Y, so placing it at the plate center keeps it on the bed.
      expect((bb.min[0] + bb.max[0]) / 2).toBeCloseTo(0, 3);
      expect((bb.min[1] + bb.max[1]) / 2).toBeCloseTo(0, 3);
      expect(w).toBeLessThanOrEqual(120);
      expect(d).toBeLessThanOrEqual(120);
    }
  });

  test('an unknown test id gives a clear error', () => {
    expect(findCalibration('nope')).toBeUndefined();
    expect(() => buildCalibration('nope')).toThrow('Unknown calibration test "nope".');
  });
});

describe('flow test block', () => {
  test('is a 30 x 30 x 10 mm solid block (9 cm3)', () => {
    const solid = buildCalibration('flow-block');
    const [w, d, h] = dims(solid);
    expect(w).toBeCloseTo(30, 4);
    expect(d).toBeCloseTo(30, 4);
    expect(h).toBeCloseTo(10, 4);
    expect(solid.volume()).toBeCloseTo(9000, 2);
  });
});

describe('retraction test', () => {
  test('four posts sit on one base with 8, 16 and 28 mm gaps', () => {
    const solid = buildCalibration('retraction-test');
    const [w, d, h] = dims(solid);
    expect(w).toBeCloseTo(88, 3);
    expect(d).toBeCloseTo(18, 3);
    expect(h).toBeCloseTo(23, 3);
    // 32-sided posts: each has the area of a 32-gon, a little less than a true circle.
    const postArea = 16 * 4 * 4 * Math.sin((2 * Math.PI) / 32);
    expect(solid.volume()).toBeCloseTo(88 * 18 + 4 * postArea * 22, 1);

    // At z = 0.5 only the base is cut; at z = 6 the four round posts show.
    expect(contourBoxes(solid, 0.5).length).toBe(1);
    const posts = contourBoxes(solid, 6).sort((a, b) => a.cx - b.cx);
    expect(posts.length).toBe(4);
    expect(posts.map((p) => Math.round(p.cx))).toEqual([-38, -22, 2, 38]);
    for (const p of posts) expect(p.x1 - p.x0).toBeCloseTo(8, 1);
    const gaps = [posts[1].x0 - posts[0].x1, posts[2].x0 - posts[1].x1, posts[3].x0 - posts[2].x1];
    expect(gaps[0]).toBeCloseTo(8, 1);
    expect(gaps[1]).toBeCloseTo(16, 1);
    expect(gaps[2]).toBeCloseTo(28, 1);
  });
});

describe('overhang test', () => {
  test('six separate prongs rise from the post and reach farther as they get flatter', () => {
    const solid = buildCalibration('overhang-test');
    const [w, d, h] = dims(solid);
    expect(w).toBeCloseTo(36, 3);
    expect(d).toBeCloseTo(42, 3);
    expect(h).toBeGreaterThan(32);
    expect(h).toBeLessThan(35);

    const { Manifold } = getKernel();
    const reaches: number[] = [];
    const volumes: number[] = [];
    for (let i = 0; i < 6; i++) {
      const y = -15 + i * 6;
      // A thin slice around one prong, beyond the post (x > 0) and above the base.
      const probe = Manifold.cube([22, 1, 36], true).translate([11, y, 22]);
      const inter = solid.intersect(probe);
      const bb = inter.boundingBox();
      reaches.push(bb.max[0]);
      volumes.push(inter.volume());
    }
    // Prong 0 is 20 degrees from vertical (steep, short reach); prong 5 is 70 degrees (almost flat, far reach).
    expect(reaches[0]).toBeCloseTo(-5 + 22 * Math.sin((20 * Math.PI) / 180) + 2, 0);
    expect(reaches[5]).toBeGreaterThan(15);
    for (let i = 1; i < 6; i++) {
      expect(reaches[i]).toBeGreaterThan(reaches[i - 1]);
      expect(volumes[i]).toBeGreaterThan(volumes[i - 1]);
    }
  });
});

describe('bridge test', () => {
  test('three pairs of towers have 10, 20 and 30 mm gaps and one beam each', () => {
    const solid = buildCalibration('bridge-test');
    const [w, d, h] = dims(solid);
    expect(w).toBeCloseTo(46, 3);
    expect(d).toBeCloseTo(52, 3);
    expect(h).toBeCloseTo(15, 3);
    // Three pairs of towers (8 x 8 x 12) plus beams of 26, 36 and 46 mm (8 wide, 3 thick).
    expect(solid.volume()).toBeCloseTo(3 * 2 * 8 * 8 * 12 + (26 + 36 + 46) * 8 * 3, 1);

    // Below the beams (z = 6): six towers in three rows.
    const towers = contourBoxes(solid, 6);
    expect(towers.length).toBe(6);
    const rows = new Map<number, typeof towers>();
    for (const t of towers) {
      const key = Math.round(t.cy);
      rows.set(key, [...(rows.get(key) ?? []), t]);
    }
    expect([...rows.keys()].sort((a, b) => a - b)).toEqual([-22, 0, 22]);
    const gapByRow: number[] = [];
    for (const key of [-22, 0, 22]) {
      const pair = rows.get(key)!.sort((a, b) => a.x0 - b.x0);
      expect(pair.length).toBe(2);
      expect(pair[0].x1 - pair[0].x0).toBeCloseTo(8, 3);
      gapByRow.push(pair[1].x0 - pair[0].x1);
    }
    expect(gapByRow[0]).toBeCloseTo(10, 3);
    expect(gapByRow[1]).toBeCloseTo(20, 3);
    expect(gapByRow[2]).toBeCloseTo(30, 3);

    // Above the tower tops (z = 13.5): the three beams only.
    const beams = contourBoxes(solid, 13.5);
    expect(beams.length).toBe(3);
    expect(beams.map((b) => b.x1 - b.x0).sort((a, b) => a - b)).toEqual([26, 36, 46]);
  });
});

describe('first-layer pads', () => {
  test('five thin pads at the corners and the center of a 90 mm square', () => {
    const solid = buildCalibration('first-layer-pads');
    const [w, d, h] = dims(solid);
    expect(w).toBeCloseTo(90, 3);
    expect(d).toBeCloseTo(90, 3);
    expect(h).toBeCloseTo(0.2, 4);
    expect(solid.volume()).toBeCloseTo(5 * 20 * 20 * 0.2, 2);

    // One cut through the pads; nothing above them.
    const pads = contourBoxes(solid, 0.1);
    expect(pads.length).toBe(5);
    const centers = pads.map((p) => `${Math.round(p.cx)},${Math.round(p.cy)}`).sort();
    expect(centers).toEqual(['-35,-35', '-35,35', '0,0', '35,-35', '35,35']);
    for (const p of pads) {
      expect(p.x1 - p.x0).toBeCloseTo(20, 3);
      expect(p.y1 - p.y0).toBeCloseTo(20, 3);
    }
    expect(contourBoxes(solid, 0.25).length).toBe(0);
  });
});

describe('calibration tests slice cleanly', () => {
  const only = (id: string, patch: Partial<PrintSettings> = {}) =>
    slice([{ id: 't', name: 't', manifold: buildCalibration(id).translate([110, 110, 0]) }], {
      ...DEFAULT_SETTINGS,
      adhesion: 'none',
      skirtLoops: 0,
      ...patch,
    });

  test('the flow block prints its 9 cm3 with 100% infill in Grid and in Lines', () => {
    const grid = only('flow-block', { infillDensity: 100, infillPattern: 'grid' });
    const lines = only('flow-block', { infillDensity: 100, infillPattern: 'lines' });
    for (const res of [grid, lines]) {
      expect(res.stats.filamentCm3).toBeGreaterThan(8.7);
      expect(res.stats.filamentCm3).toBeLessThan(9.3);
    }
    expect(Math.abs(grid.stats.filamentCm3 - lines.stats.filamentCm3)).toBeLessThan(0.1);
  });

  test('the first-layer pads print as one 0.2 mm layer with the default 0.3 mm first layer height', () => {
    for (const adaptiveLayers of [false, true]) {
      const res = only('first-layer-pads', { firstLayerHeight: 0.3, layerHeight: 0.2, adaptiveLayers });
      expect(res.stats.layers).toBe(1);
      expect(res.gcode).toContain(';Z:0.2');
      expect(res.gcode).not.toContain(';Z:0.3');
      expect(res.stats.filamentCm3).toBeGreaterThan(0.36);
      expect(res.stats.filamentCm3).toBeLessThan(0.44);
    }
  });
});

describe('store addCalibration', () => {
  test('adds the test centered on the plate as one undo step', () => {
    useStore.getState().addCalibration('flow-block');
    const st = useStore.getState();
    expect(st.notice).toBeNull();
    expect(st.objects.length).toBe(1);
    expect(st.objects[0].name).toBe('Flow test block');
    expect(st.objects[0].position).toEqual([110, 110, 0]);
    expect(st.dirty).toBe(true);
    expect(st.past.length).toBe(1);
    const world = worldManifold(st.objects[0]);
    const bb = world.boundingBox();
    expect(bb.min[0]).toBeCloseTo(95, 3);
    expect(bb.max[0]).toBeCloseTo(125, 3);
    expect(bb.min[1]).toBeCloseTo(95, 3);
    expect(bb.min[2]).toBeCloseTo(0, 3);
    expect(bb.max[2]).toBeCloseTo(10, 3);
    expect(world.volume()).toBeCloseTo(9000, 2);

    useStore.getState().undo();
    expect(useStore.getState().objects.length).toBe(0);
  });

  test('a bad test id shows an error and adds nothing', () => {
    useStore.getState().addCalibration('nope');
    const st = useStore.getState();
    expect(st.objects.length).toBe(0);
    expect(st.notice?.kind).toBe('error');
    expect(st.notice?.text).toBe('Unknown calibration test "nope".');
  });
});
