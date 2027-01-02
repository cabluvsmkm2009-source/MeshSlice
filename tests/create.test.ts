import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { getKernel, setKernel } from '../src/core/kernel';
import { hollowManifold, filletManifold, chamferManifold, thickenManifold } from '../src/core/shapeOps';
import { checkPlate } from '../src/core/plate';
import { textToManifold } from '../src/core/text';
import { buildPart, PART_LIBRARY } from '../src/core/parts';
import { manifoldsToObj, safeExportBaseName } from '../src/core/exporters';
import { serializeProject, deserializeProject } from '../src/core/project';
import { manifoldPositions, manifoldsToBinarySTL } from '../src/core/stl';
import { DEFAULT_SETTINGS, type PrintSettings, type Vec3 } from '../src/core/types';
import { buildPlate3mf, objectOverride } from '../electron/three-mf';
import { useStore, worldManifold, worldSupportPaint, worldPaint, pickExportModels } from '../src/renderer/store';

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
    printerPreset: 'generic-220',
    materialPreset: 'pla',
    userPrinterPresets: [],
    userMaterialPresets: [],
    recentProjects: [],
    otherPlates: [],
    activePlateId: 'plate_test',
    activePlateName: 'Plate 1',
    measurePoints: [],
    sketchPoints: [],
  });
});

const cube = (size = 30) => getKernel().Manifold.cube([size, size, size], true);
const span = (m: { boundingBox: () => { min: number[]; max: number[] } }, axis: number) => {
  const b = m.boundingBox();
  return b.max[axis] - b.min[axis];
};

describe('hollow, round and chamfer', () => {
  test('hollow cube has a cavity with the requested wall', () => {
    const shell = hollowManifold(cube(30), 2);
    expect(shell.volume()).toBeCloseTo(30 ** 3 - 26 ** 3, 1);
    expect(shell.genus()).toBe(-1);
    expect(span(shell, 0)).toBeCloseTo(30, 3);
  });

  test('hollow with drain holes cuts them through the bottom wall', () => {
    const shell = hollowManifold(cube(30), 2);
    const one = hollowManifold(cube(30), 2, { drainDiameter: 4, drainCount: 1 });
    // One 4 mm hole through a 2 mm bottom wall removes about pi * 2^2 * 2 = 25 mm3.
    const removedOne = shell.volume() - one.volume();
    expect(removedOne).toBeGreaterThan(24);
    expect(removedOne).toBeLessThan(25.5);
    // The hole joins the outside and the inside, so the hollow shell is no longer closed off.
    expect(shell.genus()).toBe(-1);
    expect(one.genus()).toBe(0);
    const two = hollowManifold(cube(30), 2, { drainDiameter: 4, drainCount: 2 });
    const removedTwo = shell.volume() - two.volume();
    expect(removedTwo).toBeGreaterThan(48);
    expect(removedTwo).toBeLessThan(51);
    // The outer size does not change.
    expect(span(two, 2)).toBeCloseTo(30, 3);
    // No holes (0 mm) is the same as the plain hollow shell.
    const none = hollowManifold(cube(30), 2, { drainDiameter: 0 });
    expect(none.volume()).toBeCloseTo(shell.volume(), 3);
  });

  test('drain hole sizes and counts outside the allowed range are refused', () => {
    expect(() => hollowManifold(cube(30), 2, { drainDiameter: 0.2 })).toThrow(/too small/);
    expect(() => hollowManifold(cube(30), 2, { drainDiameter: 40 })).toThrow(/too large/);
    expect(() => hollowManifold(cube(30), 2, { drainDiameter: 4, drainCount: 0 })).toThrow(/1 to 6/);
    expect(() => hollowManifold(cube(30), 2, { drainDiameter: 4, drainCount: 9 })).toThrow(/1 to 6/);
  });

  test('hollow rejects a wall that is too thick or not positive', () => {
    expect(() => hollowManifold(cube(30), 20)).toThrow(/too thick/);
    expect(() => hollowManifold(cube(30), 0)).toThrow(/greater than zero/);
    expect(() => hollowManifold(cube(30), -1)).toThrow(/greater than zero/);
  });

  test('round edges keeps the outer size and removes sharp corners', () => {
    const rounded = filletManifold(cube(30), 3);
    expect(rounded.volume()).toBeLessThan(30 ** 3);
    expect(rounded.volume()).toBeGreaterThan(30 ** 3 * 0.9);
    expect(span(rounded, 0)).toBeCloseTo(30, 2);
    expect(span(rounded, 2)).toBeCloseTo(30, 2);
    // A flat face has a smaller flat area after rounding: 0.5 mm below the top the outline is not a 30 x 30 square.
    const section = rounded.slice(14.5);
    expect(section.area()).toBeLessThan(30 * 30);
    expect(section.area()).toBeGreaterThan(24 * 24);
  });

  test('chamfer cuts flat bevels and rejects a size that is too large', () => {
    const beveled = chamferManifold(cube(30), 3);
    expect(beveled.volume()).toBeLessThan(30 ** 3);
    expect(beveled.volume()).toBeGreaterThan(30 ** 3 * 0.9);
    expect(span(beveled, 0)).toBeCloseTo(30, 2);
    // 0.5 mm below the top, the 45 degree bevel gives a 25 x 25 square (the top is 24 x 24).
    const section = beveled.slice(14.5);
    expect(section.area()).toBeGreaterThan(620);
    expect(section.area()).toBeLessThan(630);
    expect(() => chamferManifold(cube(30), 20)).toThrow(/too large/);
  });

  test('round edges rejects a radius that is too large', () => {
    expect(() => filletManifold(cube(30), 20)).toThrow(/too large/);
    expect(() => filletManifold(cube(30), 0)).toThrow(/greater than zero/);
  });

  test('thicken moves every surface out so a thin plate gets thicker', () => {
    const plate = getKernel().Manifold.cube([30, 20, 0.4], true);
    const grown = thickenManifold(plate, 0.225);
    expect(span(grown, 0)).toBeCloseTo(30.45, 1);
    expect(span(grown, 2)).toBeCloseTo(0.85, 2);
    expect(grown.volume()).toBeGreaterThan(plate.volume());
    expect(() => thickenManifold(cube(30), 0)).toThrow(/greater than zero/);
  });
});

describe('text tool', () => {
  test('text becomes one solid with the requested depth and a sensible height', () => {
    const text = textToManifold('HI', { height: 10, depth: 2 });
    expect(text.isEmpty()).toBe(false);
    expect(text.volume()).toBeGreaterThan(0);
    expect(span(text, 2)).toBeCloseTo(2, 2);
    const h = span(text, 1);
    expect(h).toBeGreaterThan(9);
    expect(h).toBeLessThan(13);
    // Centered on X/Y.
    const b = text.boundingBox();
    expect(b.min[0] + b.max[0]).toBeCloseTo(0, 1);
    expect(b.min[1] + b.max[1]).toBeCloseTo(0, 1);
    expect(b.min[2]).toBeCloseTo(0, 3);
  });

  test('lowercase matches uppercase, spaces work and multi-line text gets taller', () => {
    const upper = textToManifold('OK', { height: 8, depth: 1.5 });
    const lower = textToManifold('ok', { height: 8, depth: 1.5 });
    expect(lower.volume()).toBeCloseTo(upper.volume(), 1);
    const spaced = textToManifold('A A', { height: 8, depth: 1.5 });
    expect(span(spaced, 0)).toBeGreaterThan(span(textToManifold('AA', { height: 8, depth: 1.5 }), 0));
    const two = textToManifold('A\nA', { height: 8, depth: 1.5 });
    expect(span(two, 1)).toBeGreaterThan(span(textToManifold('A', { height: 8, depth: 1.5 }), 1) * 1.6);
  });

  test('every supported glyph and punctuation builds a solid', () => {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,-_:;!?><+/\\()="\'*';
    const solid = textToManifold(chars, { height: 6, depth: 1 });
    expect(solid.isEmpty()).toBe(false);
    expect(solid.volume()).toBeGreaterThan(0);
  });

  test('empty text and bad sizes give clear errors', () => {
    expect(() => textToManifold('   ', { height: 10, depth: 2 })).toThrow(/Enter some text/);
    expect(() => textToManifold('HI', { height: 0, depth: 2 })).toThrow(/height/);
    expect(() => textToManifold('HI', { height: 10, depth: 0 })).toThrow(/depth/);
    expect(() => textToManifold('x'.repeat(301), { height: 10, depth: 2 })).toThrow(/too long/);
  });

  test('a character the font does not have gives a clear error', () => {
    expect(() => textToManifold('ABΩ', { height: 10, depth: 2 })).toThrow(/cannot show "Ω"/);
  });
});

describe('part library', () => {
  test('every part is a non-empty solid that sits on the bed', () => {
    expect(PART_LIBRARY.length).toBeGreaterThanOrEqual(5);
    const ids = new Set<string>();
    for (const def of PART_LIBRARY) {
      expect(ids.has(def.id)).toBe(false);
      ids.add(def.id);
      expect(def.label.length).toBeGreaterThan(0);
      const part = buildPart(def.id);
      expect(part.isEmpty()).toBe(false);
      expect(part.volume()).toBeGreaterThan(10);
      const b = part.boundingBox();
      expect(b.min[2]).toBeGreaterThan(-0.01);
      expect(b.min[2]).toBeLessThan(0.01);
      expect(span(part, 0)).toBeLessThan(200);
      expect(span(part, 1)).toBeLessThan(200);
      expect(span(part, 2)).toBeLessThan(200);
    }
  });

  test('every part is one connected solid', () => {
    for (const def of PART_LIBRARY) {
      const part = buildPart(def.id);
      expect(part.decompose().length).toBe(1);
    }
  });

  test('unknown part gives a clear error', () => {
    expect(() => buildPart('no-such-part')).toThrow(/Unknown part/);
  });
});

describe('OBJ export helpers', () => {
  test('cube exports as OBJ text with vertices and faces', () => {
    const obj = manifoldsToObj([{ name: 'my cube', manifold: cube(10) }]);
    expect(obj).toContain('# MeshSlice OBJ export');
    expect(obj).toContain('o my_cube');
    const vLines = obj.split('\n').filter((l) => l.startsWith('v '));
    const fLines = obj.split('\n').filter((l) => l.startsWith('f '));
    expect(vLines.length).toBeGreaterThanOrEqual(8);
    expect(fLines.length).toBe(12);
    for (const line of fLines) {
      const nums = line.slice(2).split(' ').map(Number);
      expect(nums.length).toBe(3);
      for (const n of nums) {
        expect(n).toBeGreaterThanOrEqual(1);
        expect(n).toBeLessThanOrEqual(vLines.length);
      }
    }
  });

  test('two objects use separate vertex offsets', () => {
    const a = cube(10);
    const obj = manifoldsToObj([
      { name: 'a', manifold: a },
      { name: 'b', manifold: a.translate([20, 0, 0]) },
    ]);
    const faces = obj.split('\n').filter((l) => l.startsWith('f '));
    expect(faces.length).toBe(24);
    const vCount = obj.split('\n').filter((l) => l.startsWith('v ')).length;
    const last = faces[faces.length - 1].slice(2).split(' ').map(Number);
    expect(Math.max(...last)).toBe(vCount);
  });

  test('file names drop unsafe characters', () => {
    expect(safeExportBaseName('left bracket / v2: *?.stl')).toBe('left bracket _ v2_ _.stl');
    expect(safeExportBaseName('   ')).toBe('model');
    expect(safeExportBaseName('..hidden')).toBe('hidden');
  });
});

describe('multi-plate project files', () => {
  const S: PrintSettings = { ...DEFAULT_SETTINGS };

  test('other plates keep their objects, names and settings', () => {
    const m = cube(10).translate([0, 0, 5]);
    const text = serializeProject([], S, {
      activePlate: { id: 'pA', name: 'Main' },
      otherPlates: [
        {
          id: 'pB',
          name: 'Spare',
          settings: { ...S, layerHeight: 0.28, perimeters: 4 },
          objects: [
            {
              id: 'obj_2',
              name: 'part',
              color: '#f4a261',
              position: [50, 60, 0],
              rotation: [0, 0, 15],
              scale: [1, 1, 1],
              visible: true,
              manifold: m,
            },
          ],
        },
      ],
    });
    const parsed = JSON.parse(text);
    expect(parsed.version).toBe(2);
    const back = deserializeProject(text);
    expect(back.activePlate).toEqual({ id: 'pA', name: 'Main' });
    expect(back.otherPlates.length).toBe(1);
    const plate = back.otherPlates[0];
    expect(plate.id).toBe('pB');
    expect(plate.name).toBe('Spare');
    expect(plate.settings.layerHeight).toBe(0.28);
    expect(plate.settings.perimeters).toBe(4);
    expect(plate.objects.length).toBe(1);
    expect(plate.objects[0].name).toBe('part');
    expect(plate.objects[0].position).toEqual([50, 60, 0]);
    expect(plate.objects[0].manifold.volume()).toBeCloseTo(1000, 1);
  });

  test('older single-plate files load with one plate and no extra plates', () => {
    const parsed = JSON.parse(serializeProject([], S));
    delete parsed.activePlate;
    delete parsed.plates;
    parsed.version = 1;
    const back = deserializeProject(JSON.stringify(parsed));
    expect(back.otherPlates).toEqual([]);
    expect(back.activePlate).toBeUndefined();
  });

  test('bad plate entries are skipped or cleaned, not trusted', () => {
    const bad = JSON.parse(serializeProject([], S, { activePlate: { id: 'pA', name: 'Main' }, otherPlates: [] }));
    bad.plates = [
      { id: 'pX', name: '  ', settings: { layerHeight: 'thick' }, objects: [] },
      { id: 'pY', name: 'Broken', settings: S, objects: 'nope' },
      null,
    ];
    const back = deserializeProject(JSON.stringify(bad));
    expect(back.otherPlates.length).toBe(1);
    expect(back.otherPlates[0].id).toBe('pX');
    expect(back.otherPlates[0].name).toBe('Plate 2');
    expect(back.otherPlates[0].settings.layerHeight).toBe(DEFAULT_SETTINGS.layerHeight);
  });

  test('damaged mesh data in a project file gives a clear error', () => {
    const parsed = JSON.parse(serializeProject([], S));
    parsed.objects = [{ name: 'x', stl: 'not!base64!!' }];
    expect(() => deserializeProject(JSON.stringify(parsed))).toThrow(/damaged mesh data/);
  });
});

describe('3MF export input', () => {
  test('buildPlate3mf makes a zip for plain models with object settings', () => {
    const stl = manifoldsToBinarySTL([cube(10)]);
    const settings = { ...DEFAULT_SETTINGS, perimeters: 2 };
    const prusa = buildPlate3mf({
      engine: 'prusaslicer',
      objects: [{ name: 'cube & co', stl, settings: { perimeters: 5 } }],
      blockers: [],
      settings,
    });
    expect(prusa.subarray(0, 2).toString()).toBe('PK');
    expect(prusa.length).toBeGreaterThan(200);
    const prusaNames = prusa.toString('latin1');
    expect(prusaNames).toContain('3D/3dmodel.model');
    expect(prusaNames).toContain('Metadata/Slic3r_PE_model.config');
    expect(objectOverride('prusaslicer', { perimeters: 5 }, settings)).toEqual({ perimeters: '5' });

    // OrcaSlicer reads its own config file and its own setting names.
    const orca = buildPlate3mf({
      engine: 'orca',
      objects: [{ name: 'cube & co', stl, settings: { perimeters: 5 } }],
      blockers: [],
      settings,
    });
    expect(orca.subarray(0, 2).toString()).toBe('PK');
    expect(orca.toString('latin1')).toContain('Metadata/model_settings.config');
    expect(objectOverride('orca', { perimeters: 5 }, settings)).toEqual({ wall_loops: '5' });
  });
});

describe('export selection', () => {
  const s = () => useStore.getState();
  const obj = (id: string, visible = true, blocker = false) => ({ id, visible, blocker }) as any;

  test('hidden models and blockers stay out, and a bad selection is an error instead of the whole plate', () => {
    const objects = [obj('a'), obj('b', false), obj('c', true, true)];
    // Nothing selected: every visible model goes in.
    expect(pickExportModels({ objects, selectedIds: [] }, false)).toEqual({ list: [objects[0]], chosen: [] });
    // One selected model: only that model.
    const sel = pickExportModels({ objects, selectedIds: ['a'] }, false);
    expect(sel.list.map((o) => o.id)).toEqual(['a']);
    expect(sel.chosen.map((o) => o.id)).toEqual(['a']);
    // A hidden model selected: error, not the whole plate.
    const hiddenSel = pickExportModels({ objects, selectedIds: ['b'] }, false);
    expect(hiddenSel.error).toMatch(/no visible model/);
    expect(hiddenSel.list).toEqual([]);
    // A support blocker selected: error, not the whole plate.
    const blockerSel = pickExportModels({ objects, selectedIds: ['c'] }, false);
    expect(blockerSel.error).toMatch(/no visible model/);
    // Selected-files needs a selection.
    expect(pickExportModels({ objects, selectedIds: [] }, true).error).toMatch(/Select one or more/);
    // Every model hidden: clear error.
    expect(pickExportModels({ objects: [obj('b', false)], selectedIds: [] }, false).error).toMatch(/hidden/);
    // Empty plate: clear error.
    expect(pickExportModels({ objects: [], selectedIds: [] }, false).error).toMatch(/nothing to export/);
  });

  test('a selection of only hidden models or blockers is reported and nothing is exported', async () => {
    s().addShape('box');
    s().startTool({ kind: 'blocker' });
    s().applyTool();
    s().addShape('box');
    s().addShape('box');
    const blocker = s().objects.find((o) => o.blocker)!;
    s().select(blocker.id);
    await s().exportModelStl();
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toMatch(/no visible model/);
    await s().exportModelObj();
    expect(s().notice?.text).toMatch(/no visible model/);
    await s().exportModel3mf();
    expect(s().notice?.text).toMatch(/no visible model/);
    await s().exportSelectedFiles();
    expect(s().notice?.text).toMatch(/Select one or more visible models/);
  });
});

describe('store: create and edit actions', () => {
  const s = () => useStore.getState();
  const twoBoxes = () => {
    s().addShape('box');
    const a = s().selectedId!;
    s().addShape('box');
    const b = s().selectedId!;
    const pa = s().objects.find((o) => o.id === a)!.position;
    return { a, b, pa };
  };

  test('combine with a second object joins two models and removes the operand', () => {
    const { a, b, pa } = twoBoxes();
    s().updateTransform(b, { position: [...pa] as Vec3 });
    s().select(a);
    s().startTool({ kind: 'boolean', shape: 'box', op: 'add', operandId: b });
    expect(s().tool?.kind).toBe('boolean');
    s().applyTool();
    expect(s().objects.length).toBe(1);
    expect(s().objects[0].id).toBe(a);
    expect(s().tool).toBeNull();
    expect(worldManifold(s().objects[0]).volume()).toBeCloseTo(27000, 0);
    s().undo();
    expect(s().objects.length).toBe(2);
  });

  test('combine with a second object subtracts the overlap and keeps the rest', () => {
    const { a, b, pa } = twoBoxes();
    s().updateTransform(b, { position: [pa[0] + 10, pa[1], pa[2]] as Vec3 });
    s().select(a);
    s().startTool({ kind: 'boolean', shape: 'box', op: 'subtract', operandId: b });
    s().applyTool();
    expect(s().objects.length).toBe(1);
    const vol = worldManifold(s().objects[0]).volume();
    expect(vol).toBeGreaterThan(0);
    expect(vol).toBeLessThan(27000);
  });

  test('combine with a second object intersects two models', () => {
    const { a, b, pa } = twoBoxes();
    s().updateTransform(b, { position: [...pa] as Vec3 });
    s().select(a);
    s().startTool({ kind: 'boolean', shape: 'box', op: 'intersect', operandId: b });
    s().applyTool();
    expect(s().objects.length).toBe(1);
    expect(worldManifold(s().objects[0]).volume()).toBeCloseTo(27000, 0);
  });

  test('combine rejects the selected model itself as the second object', () => {
    const { a } = twoBoxes();
    s().select(a);
    s().startTool({ kind: 'boolean', shape: 'box', op: 'subtract', operandId: a });
    expect(s().tool).toBeNull();
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toMatch(/different model/);
  });

  test('pattern adds a row of copies at the set spacing', () => {
    s().addShape('box');
    const a = s().selectedId!;
    const p0 = [...s().objects[0].position];
    s().pattern({ mode: 'linear', count: 3, dx: 40, dy: 0, dz: 0, angle: 360 });
    expect(s().objects.length).toBe(3);
    expect(s().objects[1].position[0]).toBeCloseTo(p0[0] + 40, 5);
    expect(s().objects[2].position[0]).toBeCloseTo(p0[0] + 80, 5);
    expect(s().objects[2].name).toBe('Box 3');
    s().undo();
    expect(s().objects.length).toBe(1);
    expect(s().selectedId).toBe(a);
  });

  test('circular pattern turns copies around the plate middle with the set spacing', () => {
    s().addShape('box');
    const src = s().objects[0];
    const cx = s().settings.bedX / 2;
    const cy = s().settings.bedY / 2;
    // 4 items, 90 degrees apart: an even full circle around the plate middle.
    s().pattern({ mode: 'circular', count: 4, dx: 0, dy: 0, dz: 0, angle: 90 });
    expect(s().objects.length).toBe(4);
    const pts = s().objects.map((o) => [o.position[0], o.position[1]]);
    const r0 = Math.hypot(src.position[0] - cx, src.position[1] - cy);
    for (const [x, y] of pts) expect(Math.hypot(x - cx, y - cy)).toBeCloseTo(r0, 4);
    expect(new Set(pts.map((p) => p.map((v) => v.toFixed(2)).join(','))).size).toBe(4);
    // Each copy is turned 90 degrees more than the one before.
    expect(s().objects[1].rotation[2]).toBeCloseTo(90, 3);
    expect(s().objects[2].rotation[2]).toBeCloseTo(180, 3);
    // A turn of 270 degrees is the same as -90 degrees.
    expect(((s().objects[3].rotation[2] % 360) + 360) % 360).toBeCloseTo(270, 3);
    // The original stays selected in place; the 3 copies are selected, and one Undo removes them all.
    expect(s().notice?.text).toBe('Added 3 copies.');
    expect(s().selectedIds.length).toBe(3);
    expect(s().objects[0].position).toEqual(src.position);
    s().undo();
    expect(s().objects.length).toBe(1);
    expect(s().selectedId).toBe(src.id);
  });

  test('circular pattern uses the given center point', () => {
    s().addShape('box');
    const src = s().objects[0];
    s().updateTransform(src.id, { position: [150, 70, 0] as Vec3 });
    const start = s().objects[0];
    // Turn 180 degrees around (100, 50): (150, 70) goes to (50, 30), and the next copy comes back to the start.
    s().pattern({ mode: 'circular', count: 3, dx: 0, dy: 0, dz: 0, angle: 180, cx: 100, cy: 50 });
    expect(s().objects.length).toBe(3);
    expect(s().objects[1].position[0]).toBeCloseTo(50, 4);
    expect(s().objects[1].position[1]).toBeCloseTo(30, 4);
    expect(s().objects[1].rotation[2]).toBeCloseTo(180, 2);
    expect(s().objects[2].position[0]).toBeCloseTo(150, 4);
    expect(s().objects[2].position[1]).toBeCloseTo(70, 4);
    expect(Math.abs(s().objects[2].rotation[2]) % 360).toBeCloseTo(0, 2);
    expect(start.position[0]).toBe(150);
    s().undo();
    expect(s().objects.length).toBe(1);
    // A negative spacing turns the other way.
    s().pattern({ mode: 'circular', count: 2, dx: 0, dy: 0, dz: 0, angle: -90, cx: 150, cy: 70 });
    expect(s().objects[1].rotation[2]).toBeCloseTo(-90, 2);
    expect(s().objects[1].position[0]).toBeCloseTo(150, 4);
    expect(s().objects[1].position[1]).toBeCloseTo(70, 4);
  });

  test('pattern refuses a bad count, zero spacing or zero angle', () => {
    s().addShape('box');
    s().pattern({ mode: 'linear', count: 1, dx: 40, dy: 0, dz: 0, angle: 360 });
    expect(s().notice?.text).toMatch(/2 to 50/);
    s().pattern({ mode: 'linear', count: 3, dx: 0, dy: 0, dz: 0, angle: 360 });
    expect(s().notice?.text).toMatch(/spacing/);
    s().pattern({ mode: 'circular', count: 3, dx: 0, dy: 0, dz: 0, angle: 0 });
    expect(s().notice?.text).toMatch(/angle/);
    s().pattern({ mode: 'circular', count: 3, dx: 0, dy: 0, dz: 0, angle: 400 });
    expect(s().notice?.text).toMatch(/angle/);
    expect(s().objects.length).toBe(1);
  });

  test('split parts makes one object for each separate piece', () => {
    s().addShape('box');
    const a = s().selectedId!;
    s().addShape('box');
    const b = s().selectedId!;
    const pa = s().objects.find((o) => o.id === a)!.position;
    s().updateTransform(b, { position: [pa[0] + 60, pa[1], pa[2]] as Vec3 });
    s().select(a);
    s().startTool({ kind: 'boolean', shape: 'box', op: 'add', operandId: b });
    s().applyTool();
    expect(s().objects.length).toBe(1);
    s().splitParts(a);
    expect(s().objects.length).toBe(2);
    expect(s().notice?.text).toBe('Split into 2 parts.');
    expect(s().selectedIds.length).toBe(2);
    s().undo();
    expect(s().objects.length).toBe(1);
    // A single box is one piece: nothing changes.
    s().addShape('box');
    const c = s().selectedId!;
    s().splitParts(c);
    expect(s().objects.length).toBe(2);
    expect(s().notice?.text).toMatch(/one piece/);
  });

  test('split parts keeps settings, visibility and paint on the matching piece', () => {
    s().addShape('box');
    const a = s().selectedId!;
    s().addShape('box');
    const b = s().selectedId!;
    const pa = s().objects.find((o) => o.id === a)!.position;
    s().updateTransform(b, { position: [pa[0] + 60, pa[1], pa[2]] as Vec3 });
    s().select(a);
    s().startTool({ kind: 'boolean', shape: 'box', op: 'add', operandId: b });
    s().applyTool();
    const id = a;
    s().patchObjectSettings(id, { perimeters: 3 });
    const obj = s().objects.find((o) => o.id === id)!;
    // Paint groups use local triangles. Paint one triangle on the right-hand box.
    const local = manifoldPositions(obj.manifold).positions;
    let start = -1;
    for (let t = 0; t < local.length / 9 && start < 0; t++) {
      const o = t * 9;
      const minX = Math.min(local[o], local[o + 3], local[o + 6]);
      const next = (t + 1) * 9;
      const minX2 = Math.min(local[next], local[next + 3], local[next + 6]);
      if (minX > 0 && minX2 > 0) start = t;
    }
    expect(start).toBeGreaterThanOrEqual(0);
    s().paintSupportTriangles(id, local.slice(start * 9, start * 9 + 9), 'enforce', false);
    const painted = worldSupportPaint(s().objects.find((o) => o.id === id)!)[0].positions.slice();
    expect(worldPaint(s().objects.find((o) => o.id === id)!).length).toBe(0);
    s().toggleVisible(id);
    s().splitParts(id);
    const pieces = s().objects;
    expect(pieces.length).toBe(2);
    // Both pieces keep the object settings and the hidden state.
    for (const piece of pieces) {
      expect(piece.visible).toBe(false);
      expect(piece.settings?.perimeters).toBe(3);
    }
    // Support paint stays on the piece that owns those triangles, in plate space.
    const worldSupport = pieces.flatMap((p) => worldSupportPaint(p));
    expect(worldSupport.length).toBe(1);
    expect(worldSupport[0].mode).toBe('enforce');
    expect(worldSupport[0].positions.length).toBe(9);
    for (let i = 0; i < 9; i++) expect(worldSupport[0].positions[i]).toBeCloseTo(painted[i], 2);
  });

  test('lay flat turns the clicked face down and sets the model on the bed', () => {
    s().addShape('box');
    const id = s().objects[0].id;
    s().updateTransform(id, { rotation: [90, 0, 0] });
    const before = worldManifold(s().objects[0]).boundingBox();
    const cx = (before.min[0] + before.max[0]) / 2;
    const cy = (before.min[1] + before.max[1]) / 2;
    // After a 90 degree turn around X, the local +Z face points to world -Y.
    s().layFlat(id, [0, -1, 0]);
    const obj = s().objects[0];
    const bb = worldManifold(obj).boundingBox();
    expect(bb.min[2]).toBeCloseTo(0, 3);
    expect(bb.max[2] - bb.min[2]).toBeCloseTo(30, 2);
    expect((bb.min[0] + bb.max[0]) / 2).toBeCloseTo(cx, 2);
    expect((bb.min[1] + bb.max[1]) / 2).toBeCloseTo(cy, 2);
    expect(s().tool).toBeNull();
    expect(s().notice?.kind).toBe('info');
  });

  test('lay flat refuses a bad normal and keeps a valid lay flat on the bed', () => {
    s().addShape('box');
    const id = s().objects[0].id;
    s().layFlat(id, [0, 0, 0]);
    expect(s().notice?.kind).toBe('error');
    s().layFlat(id, [0, 0, 1]);
    expect(s().notice?.kind).toBe('info');
    const bb = worldManifold(s().objects[0]).boundingBox();
    expect(bb.min[2]).toBeCloseTo(0, 3);
    expect(bb.max[2] - bb.min[2]).toBeCloseTo(30, 2);
  });

  test('hollow, round and chamfer change the selected solid', async () => {
    s().addShape('box');
    const a = s().objects[0].id;
    await s().hollow(a, 2);
    expect(
      s()
        .objects.find((o) => o.id === a)!
        .manifold.volume(),
    ).toBeCloseTo(30 ** 3 - 26 ** 3, 0);
    expect(s().busy).toBe(false);
    expect(s().busyText).toBe('');

    s().addShape('box');
    const b = s().objects[1].id;
    await s().fillet(b, 3);
    const rounded = s().objects.find((o) => o.id === b)!.manifold;
    expect(rounded.volume()).toBeLessThan(30 ** 3);
    expect(rounded.volume()).toBeGreaterThan(30 ** 3 * 0.9);

    s().addShape('box');
    const c = s().objects[2].id;
    await s().chamfer(c, 3);
    const beveled = s().objects.find((o) => o.id === c)!.manifold;
    expect(beveled.volume()).toBeLessThan(rounded.volume());
    expect(beveled.volume()).toBeLessThan(30 ** 3);

    // Too thick gives a clear error and keeps the solid.
    s().addShape('box');
    const d = s().objects[3].id;
    const before = s().objects[3].manifold.volume();
    await s().hollow(d, 20);
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toMatch(/too thick/);
    expect(
      s()
        .objects.find((o) => o.id === d)!
        .manifold.volume(),
    ).toBe(before);
    expect(s().busy).toBe(false);
  });

  test('thicken moves every surface out, keeps the model on the bed and reports the change', async () => {
    s().addShape('box');
    const id = s().selectedId!;
    s().updateTransform(id, { scale: [1, 1, 0.02] });
    const beforeZ = worldManifold(s().objects.find((o) => o.id === id)!).boundingBox().min[2];
    expect(beforeZ).toBeCloseTo(0, 3);
    await s().thicken(id, 0.2);
    const obj = s().objects.find((o) => o.id === id)!;
    const bb = worldManifold(obj).boundingBox();
    expect(bb.min[2]).toBeCloseTo(beforeZ, 5);
    expect(obj.position[2]).toBeCloseTo(beforeZ, 3);
    expect(bb.max[2] - bb.min[2]).toBeCloseTo(1.0, 1);
    expect(checkPlate([{ name: obj.name, manifold: worldManifold(obj) }], s().settings.bedX, s().settings.bedY, s().settings.bedZ)).toEqual(
      [],
    );
    expect(s().notice?.kind).toBe('info');
    expect(s().notice?.text).toMatch(/0\.4 mm thicker/);
    expect(s().busy).toBe(false);
    expect(s().busyText).toBe('');
    // A second thicken keeps the model on the bed as well.
    await s().thicken(id, 0.2);
    const again = worldManifold(s().objects.find((o) => o.id === id)!).boundingBox();
    expect(again.min[2]).toBeCloseTo(beforeZ, 5);
    expect(again.max[2] - again.min[2]).toBeCloseTo(1.4, 1);
  });

  test('hollow with drain holes runs in the worker and reports the holes', async () => {
    s().addShape('box');
    const id = s().selectedId!;
    await s().hollow(id, 2, { diameter: 4, count: 2 });
    const vol = s()
      .objects.find((o) => o.id === id)!
      .manifold.volume();
    // Plain hollow of a 30 mm box leaves 30^3 - 26^3 = 9424 mm3. Two 4 mm holes in a 2 mm floor remove about 50 mm3.
    expect(vol).toBeLessThan(9424 - 45);
    expect(vol).toBeGreaterThan(9424 - 55);
    expect(s().notice?.kind).toBe('info');
    expect(s().notice?.text).toMatch(/2 drain holes of 4 mm/);
    expect(s().busy).toBe(false);
    expect(s().busyText).toBe('');
    // Too large a hole is refused and keeps the solid.
    s().addShape('box');
    const other = s().selectedId!;
    const prev = s()
      .objects.find((o) => o.id === other)!
      .manifold.volume();
    await s().hollow(other, 2, { diameter: 40, count: 1 });
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toMatch(/too large/);
    expect(
      s()
        .objects.find((o) => o.id === other)!
        .manifold.volume(),
    ).toBe(prev);
    expect(s().busy).toBe(false);
  });

  test('part library adds one solid on the plate', () => {
    s().addPart('open-box');
    expect(s().objects.length).toBe(1);
    const obj = s().objects[0];
    expect(obj.name).toBe('Open box');
    const bb = worldManifold(obj).boundingBox();
    expect(bb.min[2]).toBeCloseTo(0, 2);
    expect(bb.max[0] - bb.min[0]).toBeCloseTo(90, 1);
    // The first object gets the same -40 mm shift on X and Y as Add shape.
    expect(obj.position[0]).toBeCloseTo(70, 1);
    expect(obj.position[1]).toBeCloseTo(70, 1);
    expect(s().notice).toBeNull();
  });

  test('text can be added as a new object or embossed on a model top', async () => {
    await s().addTextObject('HI', 10, 2);
    expect(s().objects.length).toBe(1);
    expect(s().objects[0].name).toBe('HI');
    expect(worldManifold(s().objects[0]).boundingBox().max[2]).toBeCloseTo(2, 2);

    s().addShape('box');
    const id = s().objects[1].id;
    const before = s().objects[1].manifold.volume();
    await s().embossText(id, 'HI', 8, 2);
    const obj = s().objects.find((o) => o.id === id)!;
    expect(obj.manifold.volume()).toBeGreaterThan(before + 20);
    const bb = obj.manifold.boundingBox();
    expect(bb.max[2]).toBeGreaterThan(31.3);
    expect(bb.max[2]).toBeLessThan(32.01);
    expect(s().notice?.kind).toBe('info');
  });

  test('empty text gives an error and does not change the plate', async () => {
    await s().addTextObject('   ', 10, 2);
    expect(s().objects.length).toBe(0);
    expect(s().notice?.kind).toBe('error');
  });

  test('unsupported text characters give an error and add nothing', async () => {
    await s().addTextObject('AΩ', 10, 2);
    expect(s().objects.length).toBe(0);
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toMatch(/cannot show/);
  });

  test('a sketch polygon extrudes into a solid at the clicked place', () => {
    s().startTool({ kind: 'sketch' });
    expect(s().tool?.kind).toBe('sketch');
    s().addSketchPoint([100, 100]);
    s().addSketchPoint([140, 100]);
    s().addSketchPoint([140, 120]);
    s().undoSketchPoint();
    expect(s().sketchPoints.length).toBe(2);
    s().addSketchPoint([140, 120]);
    s().addSketchPoint([100, 120]);
    s().extrudeSketch(10);
    expect(s().tool).toBeNull();
    expect(s().sketchPoints).toEqual([]);
    expect(s().objects.length).toBe(1);
    const obj = s().objects[0];
    expect(obj.name).toBe('Sketch');
    expect(obj.manifold.volume()).toBeCloseTo(40 * 20 * 10, 0);
    const bb = worldManifold(obj).boundingBox();
    expect(bb.min[0]).toBeCloseTo(100, 2);
    expect(bb.min[1]).toBeCloseTo(100, 2);
    expect(bb.max[0]).toBeCloseTo(140, 2);
    expect(bb.max[1]).toBeCloseTo(120, 2);
    expect(bb.max[2]).toBeCloseTo(10, 2);
  });

  test('a clockwise sketch extrudes the same solid', () => {
    s().startTool({ kind: 'sketch' });
    s().addSketchPoint([100, 100]);
    s().addSketchPoint([100, 120]);
    s().addSketchPoint([140, 120]);
    s().addSketchPoint([140, 100]);
    s().extrudeSketch(10);
    expect(s().objects.length).toBe(1);
    expect(s().objects[0].name).toBe('Sketch');
    expect(s().objects[0].manifold.volume()).toBeCloseTo(40 * 20 * 10, 0);
    expect(s().tool).toBeNull();
  });

  test('a sketch with corners in one line keeps the tool open and shows an error', () => {
    s().startTool({ kind: 'sketch' });
    s().addSketchPoint([10, 10]);
    s().addSketchPoint([50, 10]);
    s().addSketchPoint([90, 10]);
    s().extrudeSketch(5);
    expect(s().objects.length).toBe(0);
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toMatch(/no area/);
    expect(s().tool?.kind).toBe('sketch');
  });

  test('undo during a sketch clears the corners and closes the tool', () => {
    s().addShape('box');
    s().startTool({ kind: 'sketch' });
    s().addSketchPoint([10, 10]);
    s().addSketchPoint([50, 10]);
    s().addSketchPoint([50, 40]);
    s().undo();
    expect(s().tool).toBeNull();
    expect(s().sketchPoints).toEqual([]);
    expect(s().measurePoints).toEqual([]);
  });

  test('a sketch with fewer than 3 corners is refused', () => {
    s().startTool({ kind: 'sketch' });
    s().addSketchPoint([10, 10]);
    s().addSketchPoint([50, 10]);
    s().extrudeSketch(5);
    expect(s().objects.length).toBe(0);
    expect(s().notice?.kind).toBe('error');
    expect(s().tool?.kind).toBe('sketch');
  });

  test('measure tool takes two points, then starts over', () => {
    s().startTool({ kind: 'measure' });
    expect(s().measurePoints).toEqual([]);
    s().addMeasurePoint([0, 0, 0]);
    s().addMeasurePoint([3, 4, 0]);
    expect(s().measurePoints).toEqual([
      [0, 0, 0],
      [3, 4, 0],
    ]);
    s().addMeasurePoint([1, 1, 1]);
    expect(s().measurePoints).toEqual([[1, 1, 1]]);
    s().clearMeasure();
    expect(s().measurePoints).toEqual([]);
    // Closing the tool clears the line and the points.
    s().addMeasurePoint([2, 2, 2]);
    s().addMeasurePoint([5, 6, 2]);
    s().cancelTool();
    expect(s().tool).toBeNull();
    expect(s().measurePoints).toEqual([]);
  });

  test('tool settings are kept in the store and clamp to valid values', () => {
    s().setSketchHeight(25);
    expect(s().sketchHeight).toBe(25);
    s().setSketchHeight(5000);
    expect(s().sketchHeight).toBe(1000);
    s().setSketchHeight(0);
    expect(s().sketchHeight).toBe(0.2);
    s().setSketchHeight(Number.NaN);
    expect(s().sketchHeight).toBe(0.2);
    s().setDirectDist(-4);
    expect(s().directDist).toBe(-4);
    s().setDirectDist(Number.NaN);
    expect(s().directDist).toBe(-4);
    s().setDirectSize(3.5);
    expect(s().directSize).toBe(3.5);
    s().setDirectSize(0);
    expect(s().directSize).toBe(0.2);
    s().setDirectSize(Number.NaN);
    expect(s().directSize).toBe(0.2);
  });
});

describe('store: align, space and plates', () => {
  const s = () => useStore.getState();

  function threeBoxes(): string[] {
    s().addShape('box');
    s().addShape('box');
    s().addShape('box');
    const ids = s().objects.map((o) => o.id);
    s().updateTransform(ids[0], { position: [30, 30, 0] });
    s().updateTransform(ids[1], { position: [60, 60, 0] });
    s().updateTransform(ids[2], { position: [170, 170, 0] });
    s().select(ids[0]);
    s().select(ids[1], true);
    s().select(ids[2], true);
    return ids;
  }

  const centerX = (id: string) => {
    const bb = worldManifold(s().objects.find((o) => o.id === id)!).boundingBox();
    return (bb.min[0] + bb.max[0]) / 2;
  };
  const centerY = (id: string) => {
    const bb = worldManifold(s().objects.find((o) => o.id === id)!).boundingBox();
    return (bb.min[1] + bb.max[1]) / 2;
  };

  test('align centers lines the other models up with the first selected, and undo works', () => {
    const ids = threeBoxes();
    s().alignSelection(0);
    for (const id of ids) expect(centerX(id)).toBeCloseTo(30, 2);
    expect(centerY(ids[1])).toBeCloseTo(60, 2);
    s().undo();
    expect(centerX(ids[1])).toBeCloseTo(60, 2);
    expect(centerX(ids[2])).toBeCloseTo(170, 2);
    s().alignSelection(1);
    for (const id of ids) expect(centerY(id)).toBeCloseTo(30, 2);
  });

  test('space evenly keeps the ends and puts the middle at the centre', () => {
    const ids = threeBoxes();
    s().distributeSelection(0);
    expect(centerX(ids[0])).toBeCloseTo(30, 2);
    expect(centerX(ids[1])).toBeCloseTo(100, 2);
    expect(centerX(ids[2])).toBeCloseTo(170, 2);
    expect(centerY(ids[1])).toBeCloseTo(60, 2);

    s().updateTransform(ids[2], { position: [170, 200, 0] as Vec3 });
    s().distributeSelection(1);
    expect(centerY(ids[0])).toBeCloseTo(30, 2);
    expect(centerY(ids[1])).toBeCloseTo(115, 2);
    expect(centerY(ids[2])).toBeCloseTo(200, 2);
  });

  test('switching plates keeps the project clean, adds no undo step and keeps plate order', () => {
    s().addShape('box');
    const first = s().activePlateId;
    s().addPlate();
    const second = s().activePlateId;
    s().addPlate();
    const third = s().activePlateId;
    s().renamePlate('Third');
    // Simulate a saved project: clean, with no history.
    useStore.setState({ dirty: false, past: [] });
    s().switchPlate(first);
    expect(s().dirty).toBe(false);
    expect(s().past.length).toBe(0);
    expect(s().activePlateName).toBe('Plate 1');
    expect(s().otherPlates.map((p) => p.id)).toEqual([third, second]);
    expect(s().otherPlates[0].name).toBe('Third');
  });

  test('plates keep separate objects and settings, switch, rename, delete and undo', () => {
    s().addShape('box');
    const boxPlate = s().activePlateId;
    s().addPlate();
    expect(s().objects.length).toBe(0);
    expect(s().otherPlates.length).toBe(1);
    expect(s().otherPlates[0].id).toBe(boxPlate);
    expect(s().activePlateName).toBe('Plate 2');

    s().addShape('cylinder');
    const cylPlate = s().activePlateId;
    s().renamePlate('Parts');
    expect(s().activePlateName).toBe('Parts');

    s().switchPlate(boxPlate);
    expect(s().activePlateId).toBe(boxPlate);
    expect(s().activePlateName).toBe('Plate 1');
    expect(s().objects.length).toBe(1);
    expect(s().objects[0].name).toBe('Box');
    expect(s().otherPlates.length).toBe(1);
    expect(s().otherPlates[0].id).toBe(cylPlate);
    expect(s().otherPlates[0].name).toBe('Parts');
    expect(s().otherPlates[0].objects[0].name).toBe('Cylinder');
    expect(s().selectedIds).toEqual([]);

    // Settings are per plate.
    s().setSettings({ layerHeight: 0.3 });
    s().switchPlate(cylPlate);
    expect(s().settings.layerHeight).toBe(DEFAULT_SETTINGS.layerHeight);
    s().switchPlate(boxPlate);
    expect(s().settings.layerHeight).toBe(0.3);

    // Delete the active plate: the other plate takes over. Undo brings it back.
    s().deletePlate(boxPlate);
    expect(s().activePlateId).toBe(cylPlate);
    expect(s().objects[0].name).toBe('Cylinder');
    expect(s().otherPlates.length).toBe(0);
    s().undo();
    expect(s().activePlateId).toBe(boxPlate);
    expect(s().objects[0].name).toBe('Box');
    expect(s().otherPlates.length).toBe(1);

    // The last remaining plate cannot be deleted.
    s().deletePlate(boxPlate);
    s().deletePlate(cylPlate);
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toMatch(/only plate/);
    expect(s().objects.length).toBe(1);
  });
});
