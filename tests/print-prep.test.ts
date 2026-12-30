import { beforeAll, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { getKernel, setKernel } from '../src/core/kernel';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { trianglesOfManifold } from '../src/core/direct';
import { analysisMap, preflightMesh, type PreflightSettings } from '../src/core/preflight';
import { splitPlaneWithJoints, type JointStyle } from '../src/core/split';
import { fuzzyRing } from '../src/core/toolpaths';
import { changeMaskPaint, brushTriangles, triangleKey } from '../src/core/paint';
import { slice, type SliceObject } from '../src/core/slicer';
import { serializeProject, deserializeProject } from '../src/core/project';
import { useStore } from '../src/renderer/store';

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

const K = () => getKernel().Manifold;
const S = (over: Partial<typeof DEFAULT_SETTINGS> = {}) => ({ ...DEFAULT_SETTINGS, ...over });
const cube = (size: [number, number, number], at: [number, number, number] = [0, 0, 0]) => K().cube(size, true).translate(at);
const pfSettings = (over: Partial<PreflightSettings> = {}): PreflightSettings => ({
  lineWidth: DEFAULT_SETTINGS.lineWidth,
  layerHeight: DEFAULT_SETTINGS.layerHeight,
  supportOverhangAngle: DEFAULT_SETTINGS.supportOverhangAngle,
  support: false,
  gapFill: false,
  adhesion: 'skirt',
  brimWidth: DEFAULT_SETTINGS.brimWidth,
  ...over,
});

/** Extrusion moves of the built-in writer (x, y, layer and feature). */
function moves(gcode: string): { x0: number; y0: number; x: number; y: number; z: number; layer: number; feature: string }[] {
  const out: { x0: number; y0: number; x: number; y: number; z: number; layer: number; feature: string }[] = [];
  let x = 0,
    y = 0,
    z = 0,
    layer = -1,
    feature = '';
  for (const line of gcode.split('\n')) {
    const t = line.trim();
    if (t.startsWith(';TYPE:')) {
      feature = t.slice(6).trim();
      continue;
    }
    if (t.startsWith(';LAYER:')) {
      layer = Number(t.slice(7));
      continue;
    }
    if (!t || t.startsWith(';')) continue;
    const parts = t.split(' ');
    if (parts[0] !== 'G0' && parts[0] !== 'G1') continue;
    let nx = x,
      ny = y,
      nz = z,
      e = 0;
    for (const p of parts.slice(1)) {
      const v = parseFloat(p.slice(1));
      if (Number.isNaN(v)) continue;
      if (p[0] === 'X') nx = v;
      else if (p[0] === 'Y') ny = v;
      else if (p[0] === 'Z') nz = v;
      else if (p[0] === 'E') e = v;
    }
    if (parts[0] === 'G1' && e > 0) out.push({ x0: x, y0: y, x: nx, y: ny, z: nz, layer, feature });
    x = nx;
    y = ny;
    z = nz;
  }
  return out;
}

/** World triangles of one side face of a cube given by its centre and size. */
function sideFace(center: [number, number, number], size: number, side: 'left' | 'right'): Float32Array {
  const [cx, cy, cz] = center;
  const h = size / 2;
  const x = side === 'left' ? cx - h : cx + h;
  return new Float32Array([
    x,
    cy - h,
    cz - h,
    x,
    cy + h,
    cz - h,
    x,
    cy + h,
    cz + h,
    x,
    cy - h,
    cz - h,
    x,
    cy + h,
    cz + h,
    x,
    cy - h,
    cz + h,
  ]);
}

describe('paint brush and masks', () => {
  test('brushTriangles picks only triangles near the hit point', () => {
    const pos = new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0, 18, 0, 0, 20, 0, 0, 18, 2, 0]);
    expect(brushTriangles(pos, [0.5, 0.5, 0], 1)).toHaveLength(1);
    expect(brushTriangles(pos, [19, 0.5, 0], 1)).toHaveLength(1);
    expect(brushTriangles(pos, [10, 10, 0], 3)).toHaveLength(0);
    expect(brushTriangles(pos, [10, 0.5, 0], 30)).toHaveLength(2);
  });

  test('changeMaskPaint adds and removes triangle masks without duplicates', () => {
    const tri = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const one = changeMaskPaint(undefined, tri, true);
    expect(one?.length).toBe(9);
    expect(changeMaskPaint(one, tri, true)).toBeNull();
    expect(changeMaskPaint(one, tri, false)).toBeUndefined();
    expect(changeMaskPaint(undefined, tri, false)).toBeNull();
    const other = new Float32Array([5, 5, 5, 6, 5, 5, 5, 6, 5]);
    expect(changeMaskPaint(one, other, true)?.length).toBe(18);
    expect(triangleKey(other)).not.toBe(triangleKey(tri));
  });
});

describe('pre-slice analysis maps and shells', () => {
  test('overhang map covers every triangle and marks a downward overhang face', () => {
    const pos = trianglesOfManifold(cube([30, 30, 10], [0, 0, 20]));
    const map = analysisMap(pos, 'overhang', { lineWidth: 0.45, supportOverhangAngle: 50 });
    expect(map).not.toBeNull();
    expect(map!.positions.length).toBe(pos.length);
    expect(map!.colors.length).toBe(pos.length);
    const colorSet = new Set<string>();
    for (let i = 0; i < map!.colors.length; i += 9)
      colorSet.add(`${map!.colors[i].toFixed(2)},${map!.colors[i + 1].toFixed(2)},${map!.colors[i + 2].toFixed(2)}`);
    expect(colorSet.size).toBeGreaterThan(1);
    expect(map!.legend.length).toBeGreaterThan(0);
  });

  test('thickness map marks a thin plate red and a thick block green', () => {
    const thin = analysisMap(trianglesOfManifold(cube([30, 30, 0.4])), 'thickness', { lineWidth: 0.45, supportOverhangAngle: 50 });
    const thick = analysisMap(trianglesOfManifold(cube([30, 30, 10])), 'thickness', { lineWidth: 0.45, supportOverhangAngle: 50 });
    expect(thin).not.toBeNull();
    expect(thick).not.toBeNull();
    let thinRed = 0;
    for (let i = 0; i < thin!.colors.length; i += 3) if (thin!.colors[i] > thin!.colors[i + 1]) thinRed++;
    let thickGreen = 0;
    for (let i = 0; i < thick!.colors.length; i += 3) if (thick!.colors[i + 1] > thick!.colors[i]) thickGreen++;
    expect(thinRed).toBeGreaterThan(0);
    expect(thickGreen).toBeGreaterThan(0);
  });

  test('two separate shells are reported by the mesh check', () => {
    const a = trianglesOfManifold(cube([10, 10, 10], [0, 0, 0]));
    const b = trianglesOfManifold(cube([10, 10, 10], [30, 0, 0]));
    const both = new Float32Array(a.length + b.length);
    both.set(a, 0);
    both.set(b, a.length);
    const report = preflightMesh(both, pfSettings());
    const shells = report.issues.find((i) => i.kind === 'shells');
    expect(shells).toBeDefined();
    expect(shells!.count).toBe(1);
  });
});

describe('plane cut with connectors and paint keep', () => {
  test('pins on a plane cut add a pin to one half and a matching hole to the other', () => {
    const solid = cube([20, 20, 20]);
    const res = splitPlaneWithJoints(solid, [0, 0, 1], 0, { joint: 'pins', gap: 0.25, jointSize: 6 });
    expect(res.joints).toBeGreaterThan(0);
    expect(res.dowels.length).toBe(0);
    const probe = cube([1.2, 1.2, 1.2], [0, 0, 2]);
    const hitPos = res.pos.intersect(probe);
    expect(hitPos.isEmpty()).toBe(true);
    hitPos.delete();
    const hitNeg = res.neg.intersect(probe);
    expect(hitNeg.isEmpty()).toBe(false);
    hitNeg.delete();
    probe.delete();
  });

  test('tabs, plug, dowel, snap and dovetail all fit a flat cut', () => {
    for (const joint of ['tabs', 'plug', 'dowel', 'snap', 'dovetail'] as JointStyle[]) {
      const res = splitPlaneWithJoints(cube([24, 24, 20]), [0, 0, 1], 0, { joint, gap: 0.25, jointSize: 6 });
      expect(res.joints).toBeGreaterThan(0);
      expect(res.pos.isEmpty()).toBe(false);
      expect(res.neg.isEmpty()).toBe(false);
      if (joint === 'dowel') expect(res.dowels.length).toBe(res.joints);
    }
  });

  test('an angled plane cut gets connectors too', () => {
    const n: [number, number, number] = [1, 1, 0.4];
    const len = Math.hypot(...n);
    const res = splitPlaneWithJoints(cube([30, 30, 30]), [n[0] / len, n[1] / len, n[2] / len], 0, {
      joint: 'snap',
      gap: 0.25,
      jointSize: 6,
    });
    expect(res.joints).toBeGreaterThan(0);
    expect(res.pos.volume()).toBeGreaterThan(0);
    expect(res.neg.volume()).toBeGreaterThan(0);
  });

  test('store plane cut keeps paint and adds cut connectors', () => {
    useStore.setState({
      objects: [],
      selectedId: null,
      selectedIds: [],
      mode: 'model',
      settings: S({ support: false }),
      tool: null,
      pending: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      past: [],
      future: [],
      dirty: false,
      notice: null,
      cutJoint: 'pins',
      cutGap: 0.25,
      cutJointSize: 6,
    });
    const s = () => useStore.getState();
    s().addShape('box');
    const id = s().objects[0].id;
    s().updateTransform(id, { position: [60, 60, 0] });
    const mesh = s().objects[0].manifold.getMesh();
    const tri = [0, 1, 2].flatMap((i) => {
      const v = mesh.triVerts[i];
      return [mesh.vertProperties[v * 3], mesh.vertProperties[v * 3 + 1], mesh.vertProperties[v * 3 + 2]];
    });
    s().paintTriangles(id, tri, '#ff0000');
    s().paintFeatureTriangles(id, new Float32Array(tri), 'seam');
    s().paintFeatureTriangles(id, new Float32Array(tri), 'fuzzy');
    s().startTool({ kind: 'cut' });
    s().applyTool();
    expect(s().objects.length).toBe(2);
    expect(s().notice?.text).toContain('connector');
    expect(s().objects.some((o) => (o.paint?.length ?? 0) > 0)).toBe(true);
    expect(s().objects.some((o) => (o.seamPaint?.length ?? 0) > 0)).toBe(true);
    expect(s().objects.some((o) => (o.fuzzyPaint?.length ?? 0) > 0)).toBe(true);
    // Leave the shared store clean for other test files.
    s().setCutJoint('none');
    useStore.setState({ objects: [], selectedId: null, selectedIds: [], tool: null });
  });
});

describe('negative volumes and modifier parts', () => {
  const baseObj = (extra: Partial<SliceObject> = {}): SliceObject => ({
    id: 'base',
    name: 'base',
    manifold: cube([20, 20, 10], [30, 30, 5]),
    color: '#6ea8fe',
    settings: { perimeters: 1, topLayers: 1, bottomLayers: 1, infillDensity: 0, infillPattern: 'grid' },
    ...extra,
  });

  test('a negative volume cuts material away from the model', () => {
    const settings = S({ layerHeight: 0.4, firstLayerHeight: 0.4, support: false, adhesion: 'none' });
    const solid = baseObj({ settings: { perimeters: 1, topLayers: 1, bottomLayers: 1, infillDensity: 100, infillPattern: 'grid' } });
    const plain = moves(slice([solid], settings).gcode).filter((m) => m.layer === 2 && m.feature === 'Infill');
    const negative: SliceObject = {
      id: 'neg',
      name: 'negative',
      manifold: cube([8, 30, 30], [30, 30, 5]),
      negative: true,
    };
    const cut = moves(slice([solid, negative], settings).gcode).filter((m) => m.layer === 2 && m.feature === 'Infill');
    const distToCenter = (m: { x0: number; y0: number; x: number; y: number }) => {
      const dx = m.x - m.x0;
      const dy = m.y - m.y0;
      const t = Math.max(0, Math.min(1, ((30 - m.x0) * dx + (30 - m.y0) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(m.x0 + dx * t - 30, m.y0 + dy * t - 30);
    };
    expect(plain.some((m) => distToCenter(m) < 0.5)).toBe(true);
    expect(cut.some((m) => distToCenter(m) < 2)).toBe(false);
  });

  test('a negative part with a hostId cuts only its host, not another model', () => {
    const settings = S({ layerHeight: 0.4, firstLayerHeight: 0.4, support: false, adhesion: 'none' });
    const other: SliceObject = { ...baseObj(), id: 'second', name: 'second', manifold: cube([20, 20, 10], [70, 30, 5]) };
    const plain = slice([baseObj(), other], settings);
    const negative: SliceObject = {
      id: 'neg',
      name: 'negative',
      manifold: cube([8, 30, 30], [30, 30, 5]),
      negative: true,
      hostId: 'missing',
    };
    const noCut = slice([baseObj(), other, negative], settings);
    expect(noCut.stats.filamentMm).toBeCloseTo(plain.stats.filamentMm, 5);
    negative.hostId = 'base';
    const cut = slice([baseObj(), other, negative], settings);
    expect(cut.stats.filamentMm).not.toBeCloseTo(plain.stats.filamentMm, 2);
  });

  test('a modifier part gives its region its own infill settings', () => {
    const settings = S({ layerHeight: 0.4, firstLayerHeight: 0.4, support: false, adhesion: 'none' });
    const plain = slice([baseObj()], settings);
    const modifier: SliceObject = {
      id: 'mod',
      name: 'modifier',
      manifold: cube([10, 10, 10], [27.5, 30, 5]),
      modifier: true,
      settings: { perimeters: 1, topLayers: 1, bottomLayers: 1, infillDensity: 100, infillPattern: 'grid' },
    };
    const mixed = slice([baseObj(), modifier], settings);
    expect(mixed.stats.filamentMm).toBeGreaterThan(plain.stats.filamentMm * 1.15);
  });
});

describe('seam and fuzzy skin paint in the slicer', () => {
  const obj = (extra: Partial<SliceObject> = {}): SliceObject => ({
    id: 'a',
    name: 'box',
    manifold: cube([20, 20, 10], [30, 30, 5]),
    color: '#6ea8fe',
    ...extra,
  });
  const settings = S({
    layerHeight: 0.4,
    firstLayerHeight: 0.4,
    perimeters: 1,
    topLayers: 1,
    bottomLayers: 1,
    infillDensity: 0,
    support: false,
    adhesion: 'none',
  });

  test('seam paint moves the outer wall start toward the painted side in every seam mode', () => {
    const plain = moves(slice([obj()], settings).gcode).filter((m) => m.feature === 'Wall-Outer' && m.layer === 0);
    expect(plain.length).toBeGreaterThan(0);
    expect(plain[0].x).toBeGreaterThan(35);
    const leftPaint = sideFace([30, 30, 5], 20, 'left');
    for (const seamPosition of ['aligned', 'nearest', 'random'] as const) {
      const painted = moves(slice([obj({ seamPaint: leftPaint })], S({ ...settings, seamPosition })).gcode).filter(
        (m) => m.feature === 'Wall-Outer' && m.layer === 0,
      );
      expect(painted.length).toBeGreaterThan(0);
      expect(painted[0].x).toBeLessThan(25);
    }
  });

  test('fuzzy skin pushes hole walls into the hole, away from material', () => {
    // Square frame: material between the outer 20 mm square and the 8 mm square hole (6..14).
    const hole: [number, number][] = [
      [6, 6],
      [14, 6],
      [14, 14],
      [6, 14],
    ];
    const inMaterial = (x: number, y: number) => x > 0 && x < 20 && y > 0 && y < 20 && !(x > 6 && x < 14 && y > 6 && y < 14);
    const res = fuzzyRing(hole, { thickness: 0.5, pointDist: 2, seed: 1, material: inMaterial, probe: 0.5 });
    // Bumps on the hole wall must stay inside the hole opening, not swell into the frame.
    expect(res.every(([x, y]) => x >= 6 - 1e-6 && x <= 14 + 1e-6 && y >= 6 - 1e-6 && y <= 14 + 1e-6)).toBe(true);
    expect(res.some(([x, y]) => x > 6.05 || y > 6.05)).toBe(true);
  });

  test('fuzzy skin adds bumps to outer walls, and painted fuzzy skin does it only on that side', () => {
    const baseMoves = moves(slice([obj()], settings).gcode).filter((m) => m.feature === 'Wall-Outer' && m.layer === 1);
    const baseMax = Math.max(...baseMoves.map((m) => m.x));
    const baseMin = Math.min(...baseMoves.map((m) => m.x));

    const fuzzy = moves(slice([obj()], S({ ...settings, fuzzySkin: true, fuzzySkinThickness: 0.5, fuzzySkinPointDist: 0.5 })).gcode).filter(
      (m) => m.feature === 'Wall-Outer' && m.layer === 1,
    );
    expect(Math.max(...fuzzy.map((m) => m.x))).toBeGreaterThan(baseMax + 0.1);

    const rightPaint = sideFace([30, 30, 5], 20, 'right');
    const painted = moves(slice([obj({ fuzzyPaint: rightPaint })], S({ ...settings, fuzzySkinPointDist: 0.5 })).gcode).filter(
      (m) => m.feature === 'Wall-Outer' && m.layer === 1,
    );
    expect(Math.max(...painted.map((m) => m.x))).toBeGreaterThan(baseMax + 0.05);
    expect(Math.min(...painted.map((m) => m.x))).toBeGreaterThan(baseMin - 0.05);
  });
});

describe('new fields survive project save and load', () => {
  test('project keeps fuzzy settings, seam/fuzzy paint and negative and modifier roles', () => {
    const solid = cube([10, 10, 10], [0, 0, 5]);
    const tri = trianglesOfManifold(solid).subarray(0, 9);
    const text = serializeProject(
      [
        {
          id: 'a',
          name: 'model',
          color: '#6ea8fe',
          position: [0, 0, 0],
          rotation: [0, 0, 0],
          scale: [1, 1, 1],
          visible: true,
          manifold: solid,
          seamPaint: new Float32Array(tri),
          fuzzyPaint: new Float32Array(tri),
          negative: true,
          modifier: true,
          hostId: 'host-1',
        },
      ],
      S({ fuzzySkin: true, fuzzySkinThickness: 0.4, fuzzySkinPointDist: 0.6 }),
    );
    const loaded = deserializeProject(text);
    expect(loaded.settings.fuzzySkin).toBe(true);
    expect(loaded.settings.fuzzySkinThickness).toBeCloseTo(0.4, 3);
    expect(loaded.settings.fuzzySkinPointDist).toBeCloseTo(0.6, 3);
    expect(loaded.objects[0].seamPaint?.length).toBe(9);
    expect(loaded.objects[0].fuzzyPaint?.length).toBe(9);
    expect(loaded.objects[0].negative).toBe(true);
    expect(loaded.objects[0].modifier).toBe(true);
    expect(loaded.objects[0].hostId).toBe('host-1');
  });
});
