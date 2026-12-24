import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { unzipSync } from 'fflate';
import { getKernel, setKernel } from '../src/core/kernel';
import { slice, type SliceObject } from '../src/core/slicer';
import { parseGcode } from '../src/core/parseGcode';
import { triangleKey } from '../src/core/paint';
import { manifoldsToBinarySTL } from '../src/core/stl';
import { parse3mf } from '../src/core/threemf';
import { DEFAULT_SETTINGS, FEATURE_COLORS, type PrintSettings } from '../src/core/types';
import { buildPlate3mf } from '../electron/three-mf';
import { useStore } from '../src/renderer/store';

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
    selectedIds: [] as string[],
    mode: 'model',
    settings: { ...DEFAULT_SETTINGS },
    tool: null,
    pending: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    gizmoMode: 'translate',
    preview: null,
    previewLayer: 0,
    gcode: null,
    sliceStats: null,
    sliceSource: null,
    busy: false,
    busyText: '',
    notice: null,
    past: [],
    future: [],
    dirty: false,
    recovery: null,
    recentProjects: [],
    otherPlates: [],
    activePlateId: 'plate_test',
    activePlateName: 'Plate 1',
    projectName: 'project',
    measurePoints: [],
    sketchPoints: [],
    paintColor: '#e5484d',
  });
});

const BASE = '#6ea8fe';
const GREEN = '#22c55e';
const RED = '#e5484d';

/** 20 x 20 x 10 mm box on the plate: x and y 100..120, z 0..10. */
function box() {
  return getKernel().Manifold.cube([20, 20, 10], true).translate([110, 110, 5]);
}

/** Fast settings for color checks: 0.5 mm layers, one wall, no support, no adhesion. */
const S: PrintSettings = {
  ...DEFAULT_SETTINGS,
  layerHeight: 0.5,
  firstLayerHeight: 0.5,
  perimeters: 1,
  topLayers: 1,
  bottomLayers: 1,
  infillDensity: 0,
  gapFill: false,
  adhesion: 'none',
  support: false,
  retract: false,
  fanPercent: 0,
  seamPosition: 'nearest',
};

// The +X face of the box (x = 120) as two world-space triangles.
const X_FACE = new Float32Array([
  120, 100, 0, 120, 120, 0, 120, 120, 10,
  120, 100, 0, 120, 120, 10, 120, 100, 10,
]);
// The top face (z = 10) and the bottom face (z = 0), as two triangles each.
const TOP_FACE = new Float32Array([
  100, 100, 10, 120, 100, 10, 120, 120, 10,
  100, 100, 10, 120, 120, 10, 100, 120, 10,
]);
const BOTTOM_FACE = new Float32Array([
  100, 100, 0, 120, 120, 0, 120, 100, 0,
  100, 100, 0, 100, 120, 0, 120, 120, 0,
]);

interface Move {
  x: number;
  y: number;
  z: number;
  tool: number;
  paint: string | null;
  feature: string;
  layer: number;
}

/** Extrusion moves of the built-in writer with their active tool, paint color, feature and layer. */
function extrusionMoves(gcode: string): Move[] {
  const out: Move[] = [];
  let x = 0;
  let y = 0;
  let z = 0;
  let tool = 0;
  let paint: string | null = null;
  let feature = '';
  let layer = -1;
  for (const line of gcode.split('\n')) {
    const t = line.trim();
    if (t.startsWith(';TYPE:')) {
      feature = t.slice(6).trim();
      continue;
    }
    if (t.startsWith(';COLOR:')) {
      const c = t.slice(7).trim();
      paint = c === 'none' ? null : c;
      continue;
    }
    if (t.startsWith(';LAYER:')) {
      layer = Number(t.slice(7));
      continue;
    }
    if (!t || t.startsWith(';')) continue;
    const tm = /^T(\d+)\b/.exec(t);
    if (tm) {
      tool = Number(tm[1]);
      continue;
    }
    const parts = t.split(' ');
    if (parts[0] !== 'G0' && parts[0] !== 'G1') continue;
    let nx = x;
    let ny = y;
    let nz = z;
    let e = 0;
    for (const p of parts.slice(1)) {
      const v = parseFloat(p.slice(1));
      if (Number.isNaN(v)) continue;
      if (p[0] === 'X') nx = v;
      else if (p[0] === 'Y') ny = v;
      else if (p[0] === 'Z') nz = v;
      else if (p[0] === 'E') e = v;
    }
    if (parts[0] === 'G1' && e > 0) out.push({ x: nx, y: ny, z: nz, tool, paint, feature, layer });
    x = nx;
    y = ny;
    z = nz;
  }
  return out;
}

describe('built-in slicer paint colors', () => {
  test('a painted side face prints its outer wall with the paint tool; other walls stay on tool 0', () => {
    const obj: SliceObject = {
      id: 'a',
      name: 'box',
      manifold: box(),
      color: BASE,
      paint: [{ color: GREEN, positions: X_FACE }],
    };
    const { gcode } = slice([obj], S);
    const moves = extrusionMoves(gcode);
    expect(gcode).toContain(';tools=2 (one per color)');
    expect(gcode).toContain(';tool T0 color=#6ea8fe');
    expect(gcode).toContain(';tool T1 color=#22c55e');
    expect(gcode).toContain('T1 ; tool change');

    const wall = moves.filter((m) => m.feature === 'Wall-Outer');
    const farSide = wall.filter((m) => m.x < 101.5);
    expect(farSide.length).toBeGreaterThanOrEqual(20);
    expect(farSide.every((m) => m.tool === 0 && m.paint === null)).toBe(true);
    // Every tool-1 move is on the painted +X outer wall (line center x = 120 - 0.5 * lineWidth),
    // and every layer has at least one. Adjacent base walls share the corner points, so they
    // also have x = 119.775: check the tool and color of each move, not just its position.
    const tool1 = moves.filter((m) => m.tool === 1);
    const wallX = 120 - 0.5 * S.lineWidth;
    expect(tool1.length).toBeGreaterThanOrEqual(20);
    expect(tool1.every((m) => m.feature === 'Wall-Outer' && Math.abs(m.x - wallX) < 0.01 && m.paint === GREEN)).toBe(true);
    expect(new Set(tool1.map((m) => m.layer))).toEqual(new Set(wall.map((m) => m.layer)));
  });

  test('a painted top face prints the top solid layers in the paint color; the bottom stays on tool 0', () => {
    const obj: SliceObject = {
      id: 'a',
      name: 'box',
      manifold: box(),
      color: BASE,
      paint: [{ color: RED, positions: TOP_FACE }],
    };
    const res = slice([obj], { ...S, topLayers: 2 });
    const moves = extrusionMoves(res.gcode);
    const solid = moves.filter((m) => m.feature === 'Solid');
    expect(solid.length).toBeGreaterThan(0);
    const topLayers = new Set(solid.map((m) => m.layer));
    expect(topLayers.size).toBe(3); // bottom layer plus the two top layers
    // Layers 18 and 19 are the top two layers (20 layers of 0.5 mm).
    const topSolid = solid.filter((m) => m.layer >= 18);
    const bottomSolid = solid.filter((m) => m.layer === 0);
    expect(topSolid.length).toBeGreaterThan(10);
    expect(topSolid.every((m) => m.tool === 1 && m.paint === RED)).toBe(true);
    expect(bottomSolid.length).toBeGreaterThan(10);
    expect(bottomSolid.every((m) => m.tool === 0 && m.paint === null)).toBe(true);
    // The side walls are not painted.
    expect(moves.filter((m) => m.feature === 'Wall-Outer').every((m) => m.tool === 0 && m.paint === null)).toBe(true);
  });

  test('a painted bottom face prints the bottom solid layers in the paint color', () => {
    const obj: SliceObject = {
      id: 'a',
      name: 'box',
      manifold: box(),
      color: BASE,
      paint: [{ color: RED, positions: BOTTOM_FACE }],
    };
    const { gcode } = slice([obj], S);
    const solid = extrusionMoves(gcode).filter((m) => m.feature === 'Solid');
    const bottom = solid.filter((m) => m.layer === 0);
    const top = solid.filter((m) => m.layer === 19);
    expect(bottom.length).toBeGreaterThan(10);
    expect(bottom.every((m) => m.tool === 1 && m.paint === RED)).toBe(true);
    expect(top.length).toBeGreaterThan(10);
    expect(top.every((m) => m.tool === 0 && m.paint === null)).toBe(true);
  });

  test('a single-layer part with a painted bottom face still prints in the paint color', () => {
    // A 0.5 mm plate with 0.5 mm layers has one layer only (both top and bottom band).
    const m = getKernel().Manifold.cube([20, 20, 0.5], true).translate([110, 110, 0.25]);
    const bottom = new Float32Array([
      100, 100, 0, 120, 120, 0, 120, 100, 0,
      100, 100, 0, 100, 120, 0, 120, 120, 0,
    ]);
    const obj: SliceObject = { id: 'a', name: 'plate', manifold: m, color: BASE, paint: [{ color: RED, positions: bottom }] };
    const { gcode } = slice([obj], S);
    const solid = extrusionMoves(gcode).filter((mv) => mv.feature === 'Solid');
    expect(solid.length).toBeGreaterThan(10);
    expect(solid.every((mv) => mv.layer === 0 && mv.tool === 1 && mv.paint === RED)).toBe(true);
  });

  test('no colors and no paint gives the same single-tool G-code as before', () => {
    const { gcode } = slice([{ id: 'a', name: 'box', manifold: box() }], S);
    expect(gcode).not.toMatch(/^T\d+/m);
    expect(gcode).not.toContain(';COLOR:');
    expect(gcode).not.toContain(';tools=');
  });

  test('two objects with different colors print with separate tools', () => {
    const a: SliceObject = {
      id: 'a',
      name: 'left',
      manifold: getKernel().Manifold.cube([20, 20, 10], true).translate([50, 110, 5]),
      color: BASE,
    };
    const b: SliceObject = {
      id: 'b',
      name: 'right',
      manifold: getKernel().Manifold.cube([20, 20, 10], true).translate([150, 110, 5]),
      color: '#f4a261',
    };
    const { gcode } = slice([a, b], S);
    expect(gcode).toContain(';tool T0 color=#6ea8fe');
    expect(gcode).toContain(';tool T1 color=#f4a261');
    const moves = extrusionMoves(gcode);
    const left = moves.filter((m) => m.x < 70);
    const right = moves.filter((m) => m.x > 130);
    expect(left.length).toBeGreaterThan(0);
    expect(right.length).toBeGreaterThan(0);
    expect(left.every((m) => m.tool === 0)).toBe(true);
    expect(right.every((m) => m.tool === 1)).toBe(true);
  });

  test('the preview colors painted moves with the paint color and keeps feature colors elsewhere', () => {
    const obj: SliceObject = {
      id: 'a',
      name: 'box',
      manifold: box(),
      color: BASE,
      paint: [{ color: GREEN, positions: X_FACE }],
    };
    const { gcode } = slice([obj], S);
    const parsed = parseGcode(gcode);
    const paintRgb = [parseInt('22', 16) / 255, parseInt('c5', 16) / 255, parseInt('5e', 16) / 255];
    const wallRgb = [
      parseInt(FEATURE_COLORS['Wall-Outer'].slice(1, 3), 16) / 255,
      parseInt(FEATURE_COLORS['Wall-Outer'].slice(3, 5), 16) / 255,
      parseInt(FEATURE_COLORS['Wall-Outer'].slice(5, 7), 16) / 255,
    ];
    const has = (rgb: number[]) => {
      for (let i = 0; i < parsed.colors.length; i += 3) {
        if (
          Math.abs(parsed.colors[i] - rgb[0]) < 1e-4 &&
          Math.abs(parsed.colors[i + 1] - rgb[1]) < 1e-4 &&
          Math.abs(parsed.colors[i + 2] - rgb[2]) < 1e-4
        ) {
          return true;
        }
      }
      return false;
    };
    expect(has(paintRgb)).toBe(true);
    expect(has(wallRgb)).toBe(true);
    // Painting one side does not color every wall segment.
    let paintVerts = 0;
    for (let i = 0; i < parsed.colors.length; i += 3) {
      if (Math.abs(parsed.colors[i] - paintRgb[0]) < 1e-4 && Math.abs(parsed.colors[i + 1] - paintRgb[1]) < 1e-4) paintVerts++;
    }
    expect(paintVerts).toBeLessThan(parsed.segCount);
  });
});

// ---------------------------------------------------------------------------
// 3MF export with colors
// ---------------------------------------------------------------------------

/** Triangle soup of a manifold (9 numbers per triangle). */
function worldTriangles(m: ReturnType<typeof box>): number[][] {
  const mesh = m.getMesh();
  const np = mesh.numProp;
  const vp = mesh.vertProperties;
  const tv = mesh.triVerts;
  const out: number[][] = [];
  for (let t = 0; t < tv.length; t += 3) {
    const tri: number[] = [];
    for (let k = 0; k < 3; k++) {
      const v = tv[t + k] * np;
      tri.push(vp[v], vp[v + 1], vp[v + 2]);
    }
    out.push(tri);
  }
  return out;
}

function modelFromZip(zip: Buffer): string {
  const files = unzipSync(new Uint8Array(zip));
  return new TextDecoder().decode(files['3D/3dmodel.model']);
}

/** Export scene: the 20 x 20 x 10 box, STL bytes and its painted +X face. */
function exportScene() {
  const m = getKernel().Manifold.cube([20, 20, 10], true).translate([110, 110, 5]);
  const stl = manifoldsToBinarySTL([m]);
  const xTris = worldTriangles(m).filter(
    (tri) => Math.abs(tri[0] - 120) < 1e-3 && Math.abs(tri[3] - 120) < 1e-3 && Math.abs(tri[6] - 120) < 1e-3,
  );
  return { stl, painted: Float32Array.from(xTris.flat()), paintedKeys: xTris.map((tri) => triangleKey(tri)).sort() };
}

describe('3MF export with paint colors', () => {
  test('both flavors write base materials and per-triangle colors', () => {
    const { stl, painted } = exportScene();
    for (const engine of ['orca', 'prusaslicer'] as const) {
      const zip = buildPlate3mf({
        engine,
        objects: [{ name: 'Painted', stl, color: BASE, paint: [{ color: GREEN, positions: painted }] }],
        blockers: [],
        settings: S,
      });
      const model = modelFromZip(zip);
      expect(model).toContain('<basematerials id="');
      expect(model).toContain('displaycolor="#6EA8FE"');
      expect(model).toContain('displaycolor="#22C55E"');
      // Exactly the two +X triangles carry the paint material (index 1) and extruder 2 (paint code 8).
      expect(model.match(/pindex="1"/g)?.length).toBe(2);
      expect(model.match(/paint_color="8"/g)?.length).toBe(2);
      // Files without colors keep the plain output.
      const plain = modelFromZip(buildPlate3mf({ engine, objects: [{ name: 'Plain', stl }], blockers: [], settings: S }));
      expect(plain).not.toContain('basematerials');
      expect(plain).not.toContain('pindex=');
    }
  });

  test('an exported 3MF reads back with the object color and the paint triangles', () => {
    const { stl, painted, paintedKeys } = exportScene();
    for (const engine of ['orca', 'prusaslicer'] as const) {
      const zip = buildPlate3mf({
        engine,
        objects: [{ name: 'Painted', stl, color: BASE, paint: [{ color: GREEN, positions: painted }] }],
        blockers: [],
        settings: S,
      });
      const res = parse3mf(new Uint8Array(zip), 'export.3mf');
      expect(res.objects.length).toBe(1);
      const obj = res.objects[0];
      expect(obj.name).toBe('Painted');
      expect(obj.color).toBe(BASE);
      expect(obj.paint.length).toBe(1);
      expect(obj.paint[0].color).toBe(GREEN);
      expect(obj.paint[0].positions.length).toBe(18);
      const keys: string[] = [];
      for (let i = 0; i < obj.paint[0].positions.length; i += 9) keys.push(triangleKey(obj.paint[0].positions, i));
      expect(keys.sort()).toEqual(paintedKeys);
    }
  });
});

// ---------------------------------------------------------------------------
// Store: paint reaches the slicer and the 3MF export in plate coordinates
// ---------------------------------------------------------------------------

describe('store paint colors in slicing and 3MF export', () => {
  const s = () => useStore.getState();

  /** Local +X face triangles (x = 15) of the 30 mm box, 9 numbers per triangle. */
  const localXFace = (o: { manifold: ReturnType<typeof box> }): number[] => {
    const mesh = o.manifold.getMesh();
    const np = mesh.numProp;
    const vp = mesh.vertProperties;
    const tv = mesh.triVerts;
    const face: number[] = [];
    for (let t = 0; t < tv.length; t += 3) {
      const xs = [0, 1, 2].map((k) => vp[tv[t + k] * np]);
      if (xs.every((x) => Math.abs(x - 15) < 1e-3)) {
        for (let k = 0; k < 3; k++) {
          const v = tv[t + k] * np;
          face.push(vp[v], vp[v + 1], vp[v + 2]);
        }
      }
    }
    return face;
  };

  test('sliceNow uses the painted face color and the preview shows it', async () => {
    s().addShape('box');
    const id = s().objects[0].id;
    s().updateTransform(id, { position: [110, 110, 0] });
    const face = localXFace(s().objects[0]);
    expect(face.length).toBe(18);
    s().paintTriangles(id, face, GREEN, false);
    s().setSettings({
      layerHeight: 3,
      firstLayerHeight: 3,
      perimeters: 1,
      topLayers: 1,
      bottomLayers: 1,
      infillDensity: 0,
      gapFill: false,
      adhesion: 'none',
      support: false,
      retract: false,
      fanPercent: 0,
      seamPosition: 'nearest',
    });
    await s().sliceNow();
    const st = s();
    expect(st.notice).toBeNull();
    expect(st.gcode).not.toBeNull();
    const gcode = st.gcode!;
    const base = s().objects[0].color.toLowerCase();
    expect(gcode).toContain(`;tool T0 color=${base}`);
    expect(gcode).toContain(`;tool T1 color=${GREEN}`);
    expect(gcode).toContain('T1 ; tool change');
    expect(gcode).toContain(`;COLOR:${GREEN}`);
    // Preview segments include the paint color (world x near 125).
    const parsed = st.preview!;
    const paintRgb = [0x22 / 255, 0xc5 / 255, 0x5e / 255];
    let found = false;
    for (let i = 0; i < parsed.colors.length; i += 3) {
      if (Math.abs(parsed.colors[i] - paintRgb[0]) < 1e-4 && Math.abs(parsed.colors[i + 1] - paintRgb[1]) < 1e-4) {
        found = true;
        break;
      }
    }
    expect(found).toBe(true);
  });

  test('exportModel3mf sends the object color and plate-space paint triangles', async () => {
    s().addShape('box');
    const id = s().objects[0].id;
    s().updateTransform(id, { position: [110, 110, 0] });
    const o = s().objects[0];
    s().paintTriangles(id, localXFace(o), GREEN, false);

    const calls: { objects: { name: string; stl: Uint8Array; color?: string; paint?: { color: string; positions: Float32Array }[] }[]; settings: PrintSettings }[] = [];
    Object.defineProperty(globalThis, 'window', {
      value: {
        api: {
          save3mf: async (_name: string, req: (typeof calls)[number]) => {
            calls.push(req);
            return '/tmp/export.3mf';
          },
        },
      },
      configurable: true,
      writable: true,
    });
    try {
      await s().exportModel3mf();
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
    expect(s().notice).toEqual({ kind: 'info', text: 'Saved /tmp/export.3mf' });
    expect(calls.length).toBe(1);
    const sent = calls[0].objects[0];
    expect(sent.color).toBe(o.color);
    expect(sent.paint?.length).toBe(1);
    expect(sent.paint![0].color).toBe(GREEN);
    // The painted face is on world x = 125 (110 + 15).
    for (let i = 0; i < 18; i += 3) expect(sent.paint![0].positions[i]).toBeCloseTo(125, 3);

    // The same request makes a 3MF that reads back with the paint in plate coordinates.
    const zip = buildPlate3mf({ engine: 'prusaslicer', objects: calls[0].objects, blockers: [], settings: calls[0].settings });
    const res = parse3mf(new Uint8Array(zip), 'export.3mf');
    expect(res.objects[0].color).toBe(o.color.toLowerCase());
    expect(res.objects[0].paint.length).toBe(1);
    expect(res.objects[0].paint[0].color).toBe(GREEN);
    expect(res.objects[0].paint[0].positions.length).toBe(18);
    expect(Math.round(res.objects[0].paint[0].positions[0])).toBe(125);
  });
});
