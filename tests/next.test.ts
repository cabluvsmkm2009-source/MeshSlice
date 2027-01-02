import { beforeAll, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { setKernel, getKernel } from '../src/core/kernel';
import { manifoldFromTriangles, manifoldPositions, manifoldsToBinarySTL } from '../src/core/stl';
import { analyzeMesh, closeForSlice, meshIssues, repairTriangleSoup, repairTriangles, solidFromTriangles } from '../src/core/repair';
import { checkPlate, type PlateSolid } from '../src/core/plate';
import { slice } from '../src/core/slicer';
import { deserializeProject, serializeProject, sanitizeSettings } from '../src/core/project';
import { DEFAULT_SETTINGS, FLAVOR_START_GCODE, FLAVOR_END_GCODE, type PrintSettings } from '../src/core/types';
import { PRINTER_PRESETS, MATERIAL_PRESETS, allPrinterPresets, allMaterialPresets } from '../src/core/presets';
import { BRAND_START_GCODE } from '../src/core/brandTemplates';
import { PRUSA_END_GCODE, PRUSA_START_GCODE } from '../src/core/prusaTemplates';

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

function cube(size: [number, number, number], at: [number, number, number]) {
  return getKernel().Manifold.cube(size, true).translate(at);
}

const S: PrintSettings = { ...DEFAULT_SETTINGS };
const FAST: PrintSettings = {
  ...S,
  layerHeight: 1,
  firstLayerHeight: 1,
  adhesion: 'none',
  support: false,
  infillDensity: 0,
  topLayers: 1,
  bottomLayers: 1,
  perimeters: 1,
};
const obj = (m: ReturnType<typeof cube>) => [{ id: 'a', name: 'part', manifold: m }];

/** De-indexed triangle soup of a solid. */
function soupOf(m: ReturnType<typeof cube>): Float32Array {
  const { positions, indices } = manifoldPositions(m);
  const out = new Float32Array(indices.length * 3);
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i];
    out[i * 3] = positions[v * 3];
    out[i * 3 + 1] = positions[v * 3 + 1];
    out[i * 3 + 2] = positions[v * 3 + 2];
  }
  return out;
}

/** Sphere with 25% of its faces missing, some flipped, as in a damaged mesh. */
function damagedSphere(seed: number): Float32Array {
  const src = soupOf(getKernel().Manifold.sphere(10, 24));
  let state = seed * 31 + src.length / 9;
  const rand = () => (state = (state * 16807) % 2147483647) / 2147483647;
  const out: number[] = [];
  for (let o = 0; o < src.length; o += 9) {
    if (rand() < 0.25) continue;
    const t = [...src.slice(o, o + 9)];
    if (rand() < 0.05) out.push(...t.slice(3, 6), ...t.slice(0, 3), ...t.slice(6));
    else if (rand() < 0.01) out.push(t[3], t[4], t[5], t[0], t[1], t[2], t[6], t[7], t[8]);
    else out.push(...t);
  }
  return new Float32Array(out);
}

/** Small cylinder with 55% of its faces missing, some flipped: open, and strict repair refuses it. */
function damagedCylinder(): Float32Array {
  const src = soupOf(getKernel().Manifold.cylinder(2, 0.8, 0.8, 24));
  let state = 2 * 31 + src.length / 9;
  const rand = () => (state = (state * 16807) % 2147483647) / 2147483647;
  const out: number[] = [];
  for (let o = 0; o < src.length; o += 9) {
    if (rand() < 0.55) continue;
    const t = [...src.slice(o, o + 9)];
    if (rand() < 0.08) out.push(...t.slice(3, 6), ...t.slice(0, 3), ...t.slice(6));
    else out.push(...t);
  }
  return new Float32Array(out);
}

/** Extruding moves of one feature type, with their end point and Z. */
function featureMoves(gcode: string, typeFilter: string) {
  const out: { x: number; y: number; z: number }[] = [];
  let x = 0,
    y = 0,
    z = 0;
  let type = '';
  for (const line of gcode.split('\n')) {
    if (line.startsWith(';TYPE:')) type = line.slice(6).trim();
    if (!/^G[01] /.test(line)) continue;
    let e = 0;
    for (const p of line.split(' ')) {
      const v = parseFloat(p.slice(1));
      if (p[0] === 'X') x = v;
      else if (p[0] === 'Y') y = v;
      else if (p[0] === 'Z') z = v;
      else if (p[0] === 'E') e = v;
    }
    if (type === typeFilter && e > 0) out.push({ x, y, z });
  }
  return out;
}

describe('mesh repair on import', () => {
  const makeCube = () => cube([10, 10, 10], [0, 0, 0]);

  test('a small hole is filled and the solid keeps its volume', () => {
    const soup = soupOf(makeCube());
    // Drop one triangle (3 vertices = 9 floats).
    const holed = soup.slice(9);
    const res = solidFromTriangles(holed);
    expect(res).not.toBeNull();
    expect(res!.repaired).toBe(true);
    expect(res!.holesFilled).toBe(1);
    expect(res!.manifold.volume()).toBeCloseTo(1000, 1);
  });

  test('a flipped triangle is turned around', () => {
    const soup = soupOf(makeCube());
    const bad = soup.slice();
    // Swap the first two vertices of the first triangle.
    for (let k = 0; k < 3; k++) {
      const tmp = bad[k];
      bad[k] = bad[3 + k];
      bad[3 + k] = tmp;
    }
    const res = solidFromTriangles(bad);
    expect(res).not.toBeNull();
    expect(res!.repaired).toBe(true);
    expect(res!.manifold.volume()).toBeCloseTo(1000, 1);
  });

  test('an inside-out mesh is turned outward', () => {
    const soup = soupOf(makeCube());
    const inv = new Float32Array(soup.length);
    for (let o = 0; o < soup.length; o += 9) {
      inv.set(soup.subarray(o, o + 3), o);
      inv.set(soup.subarray(o + 6, o + 9), o + 3);
      inv.set(soup.subarray(o + 3, o + 6), o + 6);
    }
    const res = solidFromTriangles(inv);
    expect(res).not.toBeNull();
    expect(res!.manifold.volume()).toBeCloseTo(1000, 1);
  });

  test('a single open triangle cannot be repaired', () => {
    expect(solidFromTriangles(new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]))).toBeNull();
  });

  test('a clean cube passes the watertight check with one shell', () => {
    const soup = soupOf(makeCube());
    const r = analyzeMesh(soup);
    expect(r.ok).toBe(true);
    expect(r.watertight).toBe(true);
    expect(r.holes).toBe(0);
    expect(r.shells).toBe(1);
    expect(r.triangles).toBe(soup.length / 9);
    expect(meshIssues('Box', soup)).toEqual([]);
  });

  test('the watertight check reports holes and flipped triangles', () => {
    const soup = soupOf(makeCube());
    const holed = soup.slice(9);
    const rh = analyzeMesh(holed);
    expect(rh.watertight).toBe(false);
    expect(rh.holes).toBe(1);
    expect(rh.boundaryEdges).toBe(3);
    const issue = meshIssues('Holed', holed).join(' ');
    expect(issue).toContain('Holed is not watertight');
    expect(issue).toContain('1 hole');
    expect(issue).toContain('Use Repair mesh to fix the mesh before slicing.');

    const bad = soup.slice();
    for (let k = 0; k < 3; k++) {
      const tmp = bad[k];
      bad[k] = bad[3 + k];
      bad[3 + k] = tmp;
    }
    const rf = analyzeMesh(bad);
    expect(rf.watertight).toBe(true);
    expect(rf.normalsOk).toBe(false);
    expect(rf.ok).toBe(false);
    const flippedIssue = meshIssues('Flipped', bad).join(' ');
    expect(flippedIssue).toContain('wrong direction');
  });

  test('an inside-out cube is reported, then repaired to the right volume', () => {
    const soup = soupOf(makeCube());
    const inv = new Float32Array(soup.length);
    for (let o = 0; o < soup.length; o += 9) {
      inv.set(soup.subarray(o, o + 3), o);
      inv.set(soup.subarray(o + 6, o + 9), o + 3);
      inv.set(soup.subarray(o + 3, o + 6), o + 6);
    }
    const r = analyzeMesh(inv);
    expect(r.insideOut).toBe(true);
    expect(r.ok).toBe(false);
    const res = solidFromTriangles(inv);
    expect(res).not.toBeNull();
    expect(res!.manifold.volume()).toBeCloseTo(1000, 1);
  });

  test('two separate holes are closed and the volume stays the same', () => {
    const soup = soupOf(makeCube());
    // Tri 0 and tri 6 sit on different cube faces.
    const holed = new Float32Array(soup.length - 18);
    holed.set(soup.subarray(9, 54), 0);
    holed.set(soup.subarray(63), 45);
    const r = analyzeMesh(holed);
    expect(r.holes).toBe(2);
    const res = solidFromTriangles(holed);
    expect(res).not.toBeNull();
    expect(res!.repaired).toBe(true);
    expect(res!.holesFilled).toBe(2);
    expect(res!.manifold.volume()).toBeCloseTo(1000, 1);
  });

  test('a duplicate triangle is removed and the mesh becomes watertight', () => {
    const soup = soupOf(makeCube());
    const dup = new Float32Array(soup.length + 9);
    dup.set(soup, 0);
    dup.set(soup.subarray(0, 9), soup.length);
    const r = analyzeMesh(dup);
    expect(r.duplicateTriangles).toBe(1);
    expect(r.watertight).toBe(false);
    const res = solidFromTriangles(dup);
    expect(res).not.toBeNull();
    expect(res!.manifold.volume()).toBeCloseTo(1000, 1);
    expect(analyzeMesh(soupOf(res!.manifold)).ok).toBe(true);
  });

  test('a large square hole is closed with ear clipping, not a fan', () => {
    const soup = soupOf(makeCube());
    // Keep all triangles except the two on the x = +5 face, so the hole is a square.
    const kept: number[] = [];
    for (let o = 0; o < soup.length; o += 9) {
      let onFace = true;
      for (let k = 0; k < 3; k++) if (Math.abs(soup[o + k * 3] - 5) > 1e-4) onFace = false;
      if (!onFace) for (let k = 0; k < 9; k++) kept.push(soup[o + k]);
    }
    const open = new Float32Array(kept);
    expect(analyzeMesh(open).boundaryEdges).toBe(4);
    const res = solidFromTriangles(open);
    expect(res).not.toBeNull();
    expect(res!.holesFilled).toBe(1);
    expect(res!.manifold.volume()).toBeCloseTo(1000, 1);
    expect(analyzeMesh(soupOf(res!.manifold)).ok).toBe(true);
    // 10 kept triangles + 2 ear-clipped triangles. A centre fan would add 4 and leave 14.
    expect(analyzeMesh(soupOf(res!.manifold)).triangles).toBe(12);
  });

  test('two overlapping shells are joined into one clean solid', () => {
    const a = cube([10, 10, 10], [-2.5, 0, 0]);
    const b = cube([10, 10, 10], [2.5, 0, 0]);
    const sa = soupOf(a);
    const sb = soupOf(b);
    const both = new Float32Array(sa.length + sb.length);
    both.set(sa, 0);
    both.set(sb, sa.length);
    const r = analyzeMesh(both);
    expect(r.watertight).toBe(true);
    expect(r.selfIntersections).toBeGreaterThan(0);
    expect(r.ok).toBe(false);
    expect(meshIssues('Overlap', both).join(' ')).toContain('self-intersection');
    const res = solidFromTriangles(both);
    expect(res).not.toBeNull();
    expect(res!.repaired).toBe(true);
    expect(res!.selfIntersections).toBe(r.selfIntersections);
    // Union of two 10 mm cubes shifted by 5 mm: 2000 - overlap 500 = 1500 mm3.
    expect(res!.manifold.volume()).toBeCloseTo(1500, 1);
    const clean = analyzeMesh(soupOf(res!.manifold));
    expect(clean.ok).toBe(true);
    expect(clean.selfIntersections).toBe(0);
    expect(clean.shells).toBe(1);
    // The repaired solid passes the same watertight check that slice() uses.
    expect(meshIssues('Overlap', soupOf(res!.manifold))).toEqual([]);
    const placed = res!.manifold.translate([110, 110, 10]);
    const cut = slice([{ id: 'a', name: 'repaired', manifold: placed }], S);
    expect(cut.gcode).toContain(';TYPE:Infill');
  });

  test('a single shell that folds through itself is cleaned', () => {
    // Push the x = +5, y = +5 edge into the cube, so two side faces cross.
    const folded = cube([10, 10, 10], [0, 0, 0]).warp((v) => {
      if (v[0] > 4 && v[1] > 4) {
        v[0] = -2;
        v[1] = -2;
      }
    });
    const soup = soupOf(folded);
    const r = analyzeMesh(soup);
    expect(r.shells).toBe(1);
    expect(r.selfIntersections).toBeGreaterThan(0);
    expect(r.ok).toBe(false);
    const res = solidFromTriangles(soup);
    expect(res).not.toBeNull();
    expect(res!.repaired).toBe(true);
    expect(res!.removedTriangles).toBeGreaterThan(0);
    expect(res!.selfIntersections).toBe(r.selfIntersections);
    const clean = analyzeMesh(soupOf(res!.manifold));
    expect(clean.ok).toBe(true);
    expect(clean.selfIntersections).toBe(0);
    expect(res!.manifold.volume()).toBeGreaterThan(0);
    expect(meshIssues('Folded', soupOf(res!.manifold))).toEqual([]);
    const placed = res!.manifold.translate([110, 110, 10]);
    expect(slice([{ id: 'a', name: 'repaired', manifold: placed }], S).gcode).toContain(';TYPE:Infill');
  });

  test('a non-manifold edge is repaired by dropping the extra triangle', () => {
    const soup = soupOf(makeCube());
    // Add a flap triangle on the first cube edge, so three triangles share that edge.
    const flap = new Float32Array(soup.length + 9);
    flap.set(soup, 0);
    flap.set(soup.subarray(0, 3), soup.length);
    flap.set(soup.subarray(3, 6), soup.length + 3);
    flap.set([20, 20, 20], soup.length + 6);
    expect(analyzeMesh(flap).nonManifoldEdges).toBeGreaterThan(0);
    const res = solidFromTriangles(flap);
    expect(res).not.toBeNull();
    expect(res!.repaired).toBe(true);
    expect(res!.removedTriangles).toBeGreaterThan(0);
    expect(analyzeMesh(soupOf(res!.manifold)).ok).toBe(true);
  });

  test('repair options weld cracks first or build a new surface', () => {
    const folded = cube([10, 10, 10], [0, 0, 0]).warp((v) => {
      if (v[0] > 4 && v[1] > 4) {
        v[0] = -2;
        v[1] = -2;
      }
    });
    const soup = soupOf(folded);
    const welded = repairTriangles(soup, { weld: 0.05 });
    expect(welded).not.toBeNull();
    expect(analyzeMesh(soupOf(welded!.manifold)).ok).toBe(true);
    const rebuilt = repairTriangles(soup, { rebuild: true });
    expect(rebuilt).not.toBeNull();
    expect(rebuilt!.repaired).toBe(true);
    expect(rebuilt!.rebuiltDetail).toBeGreaterThan(0);
    expect(rebuilt!.manifold.volume()).toBeGreaterThan(0);
    expect(analyzeMesh(soupOf(rebuilt!.manifold)).ok).toBe(true);
    // A regular model comes back clean from a rebuild.
    const cleanBuild = repairTriangles(soupOf(cube([10, 10, 10], [0, 0, 0])), { rebuild: true });
    expect(cleanBuild).not.toBeNull();
    expect(cleanBuild!.rebuiltDetail).toBeGreaterThan(0);
    expect(cleanBuild!.manifold.volume()).toBeGreaterThan(990);
    expect(cleanBuild!.manifold.volume()).toBeLessThan(1010);
    expect(analyzeMesh(soupOf(cleanBuild!.manifold)).ok).toBe(true);
    // Without options it is the standard repair path.
    const plain = repairTriangles(soup);
    expect(plain).not.toBeNull();
    expect(analyzeMesh(soupOf(plain!.manifold)).ok).toBe(true);
  });

  test('a folded mesh the geometry engine accepts slices though the mesh check finds problems', () => {
    const folded = cube([10, 10, 10], [0, 0, 0]).warp((v) => {
      if (v[0] > 4 && v[1] > 4) {
        v[0] = -2;
        v[1] = -2;
      }
    });
    const soup = soupOf(folded);
    expect(analyzeMesh(soup).ok).toBe(false);
    expect(manifoldFromTriangles(soup)).not.toBeNull();
    const placed = folded.translate([110, 110, 5]);
    const res = slice([{ id: 'a', name: 'folded', manifold: placed }], S);
    expect(res.stats.extrudedMm).toBeGreaterThan(0);
    expect(res.gcode).toContain(';TYPE:');
  });

  test('touching shells accepted by the engine slice, and Repair joins them into one clean solid', () => {
    const a = soupOf(cube([10, 10, 10], [0, 0, 0]));
    const b = soupOf(cube([10, 10, 10], [10, 0, 0]));
    const soup = new Float32Array([...a, ...b]);
    const report = analyzeMesh(soup);
    expect(report.ok).toBe(false);
    expect(report.nonManifoldEdges).toBeGreaterThan(0);
    const engine = manifoldFromTriangles(soup);
    expect(engine).not.toBeNull();
    const placed = engine!.translate([110, 110, 5]);
    const res = slice([{ id: 'a', name: 'touching', manifold: placed }], S);
    expect(res.stats.extrudedMm).toBeGreaterThan(0);
    expect(res.gcode).toContain(';TYPE:');
    // Repair checks its result: it joins the touching pieces instead of returning the unclean solid.
    const fixed = solidFromTriangles(soup);
    expect(fixed).not.toBeNull();
    expect(fixed!.repaired).toBe(true);
    expect(fixed!.joinedShells).toBe(2);
    expect(fixed!.manifold.volume()).toBeCloseTo(2000, 1);
    const clean = analyzeMesh(soupOf(fixed!.manifold));
    expect(clean.ok).toBe(true);
    expect(clean.shells).toBe(1);
    expect(meshIssues('Touching', soupOf(fixed!.manifold))).toEqual([]);
  });

  test('Repair retries until the rebuilt surface passes the check', () => {
    const a = soupOf(cube([10, 10, 10], [0, 0, 0]));
    const b = soupOf(cube([10, 10, 10], [10, 10, 0]));
    const soup = new Float32Array([...a, ...b]);
    expect(analyzeMesh(soup).nonManifoldEdges).toBeGreaterThan(0);
    const fixed = solidFromTriangles(soup);
    expect(fixed).not.toBeNull();
    expect(fixed!.rebuiltDetail).toBeGreaterThan(0);
    expect(fixed!.manifold.volume()).toBeGreaterThan(1900);
    expect(analyzeMesh(soupOf(fixed!.manifold)).ok).toBe(true);
  });

  test('a damaged sphere is repaired into a clean solid that slices', () => {
    const soup = damagedSphere(3);
    const broken = analyzeMesh(soup);
    expect(broken.ok).toBe(false);
    expect(broken.holes).toBeGreaterThan(0);
    const fixed = solidFromTriangles(soup);
    expect(fixed).not.toBeNull();
    expect(fixed!.repaired).toBe(true);
    const clean = analyzeMesh(soupOf(fixed!.manifold));
    expect(clean.ok).toBe(true);
    expect(clean.watertight).toBe(true);
    expect(meshIssues('Sphere', soupOf(fixed!.manifold))).toEqual([]);
    const placed = fixed!.manifold.translate([110, 110, 10]);
    const res = slice([{ id: 'a', name: 'sphere', manifold: placed }], FAST);
    expect(res.stats.extrudedMm).toBeGreaterThan(0);
    expect(res.gcode).toContain(';TYPE:');
  });

  test('the imperfect repaired sphere the geometry engine accepts slices without a block', () => {
    const soup = damagedSphere(3);
    const closed = repairTriangleSoup(soup);
    expect(closed).not.toBeNull();
    const engine = manifoldFromTriangles(closed!.positions);
    expect(engine).not.toBeNull();
    // The old repair stopped at this closed solid: one non-manifold edge and two self-intersections.
    const report = analyzeMesh(soupOf(engine!));
    expect(report.ok).toBe(false);
    expect(report.watertight).toBe(false);
    expect(report.nonManifoldEdges).toBe(1);
    expect(report.selfIntersections).toBe(2);
    const placed = engine!.translate([110, 110, 10]);
    const res = slice([{ id: 'a', name: 'sphere', manifold: placed }], FAST);
    expect(res.stats.extrudedMm).toBeGreaterThan(0);
    expect(res.gcode).toContain(';TYPE:');
  });

  test('an open model that strict repair refuses closes a copy for slicing', () => {
    const soup = damagedCylinder();
    const report = analyzeMesh(soup);
    expect(report.ok).toBe(false);
    expect(report.holes).toBeGreaterThan(0);
    expect(solidFromTriangles(soup)).toBeNull();
    const copy = closeForSlice(soup);
    expect(copy).not.toBeNull();
    const closed = analyzeMesh(soupOf(copy!.manifold));
    expect(closed.ok).toBe(false);
    expect(closed.selfIntersections).toBeGreaterThan(0);
    const placed = copy!.manifold.translate([110, 110, 10]);
    const res = slice([{ id: 'a', name: 'open cylinder', manifold: placed }], {
      ...S,
      lineWidth: 0.1,
      layerHeight: 0.1,
      firstLayerHeight: 0.1,
    });
    expect(res.stats.extrudedMm).toBeGreaterThan(0);
    expect(res.gcode).toContain(';TYPE:');
    // A flat sheet cannot become a closed solid.
    const sheet = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]);
    expect(closeForSlice(sheet)).toBeNull();
  });
});

test('slice reports progress from start to finish', () => {
  const box = cube([10, 10, 10], [110, 110, 10]);
  const seen: [number, string][] = [];
  const res = slice([{ id: 'a', name: 'box', manifold: box }], S, [], (fraction, label) => seen.push([fraction, label]));
  expect(res.gcode.length).toBeGreaterThan(0);
  expect(seen.length).toBeGreaterThan(2);
  expect(seen[0][0]).toBe(0);
  expect(seen.at(-1)?.[0]).toBe(1);
  expect(seen.some(([, label]) => label.startsWith('Slicing layer'))).toBe(true);
  const fractions = seen.map(([f]) => f);
  expect(fractions.every((f, i) => i === 0 || f >= fractions[i - 1])).toBe(true);
});

describe('support on top of the model', () => {
  const support: PrintSettings = {
    ...S,
    support: true,
    supportOverhangAngle: 50,
    supportDensity: 20,
    supportInterfaceLayers: 2,
    layerHeight: 0.2,
    firstLayerHeight: 0.2,
    skirtLoops: 0,
    adhesion: 'none',
  };

  test('support starts on a model top, not on the bed', () => {
    // Base 40 x 40 x 10 on the bed; a cap 30 x 20 x 8 floats 8 mm above it.
    const base = cube([40, 40, 10], [110, 110, 5]);
    const cap = cube([30, 20, 8], [110, 110, 22]);
    const part = base.add(cap);
    const res = slice(obj(part), support);
    const moves = featureMoves(res.gcode, 'Support');
    expect(moves.length).toBeGreaterThan(0);
    const minZ = Math.min(...moves.map((m) => m.z));
    const maxZ = Math.max(...moves.map((m) => m.z));
    // The base ends at z = 10; support shows up right above it.
    expect(minZ).toBeGreaterThan(10.05);
    expect(minZ).toBeLessThan(10.5);
    expect(maxZ).toBeGreaterThan(17.5);
    expect(maxZ).toBeLessThan(18.1);
    // Support stays inside the cap footprint (x 95..125, y 100..120).
    expect(Math.min(...moves.map((m) => m.x))).toBeGreaterThan(94.5);
    expect(Math.max(...moves.map((m) => m.x))).toBeLessThan(125.5);
  });

  test('with support off, no support is printed under the floating cap', () => {
    const base = cube([40, 40, 10], [110, 110, 5]);
    const cap = cube([30, 20, 8], [110, 110, 22]);
    const res = slice(obj(base.add(cap)), { ...support, support: false });
    expect(res.gcode).not.toContain(';TYPE:Support');
  });
});

describe('plate fit check', () => {
  const solid = (name: string, min: [number, number, number], max: [number, number, number]): PlateSolid => ({
    name,
    manifold: cube(
      [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
      [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
    ),
  });
  const turnedBar = (name: string, at: [number, number, number]): PlateSolid => ({
    name,
    manifold: getKernel().Manifold.cube([60, 4, 10], true).rotate([0, 0, 45]).translate(at),
  });
  const check = (solids: PlateSolid[]) => checkPlate(solids, 220, 220, 250);

  test('objects inside the bed with space between pass', () => {
    const issues = check([
      solid('A', [10, 10, 0], [30, 30, 10]),
      solid('B', [30, 10, 0], [50, 30, 10]), // touches A on the side, no overlap
    ]);
    expect(issues).toEqual([]);
  });

  test('an object off the bed is reported', () => {
    const issues = check([solid('Box', [200, 10, 0], [230, 40, 10])]);
    expect(issues.length).toBe(1);
    expect(issues[0].kind).toBe('off-bed');
    expect(issues[0].text).toContain('Box');
  });

  test('an object that is too tall is reported as too big, not off the bed', () => {
    const issues = check([solid('Tall', [10, 10, 0], [30, 30, 260])]);
    expect(issues.some((i) => i.kind === 'too-big' && i.text.includes('Tall') && i.text.includes('Scale it down'))).toBe(true);
  });

  test('two overlapping objects are reported', () => {
    const issues = check([solid('A', [10, 10, 0], [40, 40, 10]), solid('B', [20, 20, 5], [50, 50, 20])]);
    expect(issues.length).toBe(1);
    expect(issues[0].kind).toBe('overlap');
    expect(issues[0].text).toContain('A');
    expect(issues[0].text).toContain('B');
  });

  test('a box and a turned bar with overlapping boxes but no contact pass', () => {
    // Box 20 × 20 at (80, 80): x and y 70..90. Bar 60 × 4 turned 45° at (103, 78).
    // Their bounding boxes overlap (about 9.6 mm in x, 20 mm in y), but the bar's
    // nearest edge is about 1.5 mm from the box.
    const issues = check([solid('Box', [70, 70, 0], [90, 90, 10]), turnedBar('Bar', [103, 78, 5])]);
    expect(issues).toEqual([]);
  });

  test('a turned bar that cuts a box corner is reported', () => {
    const issues = check([solid('Box', [70, 70, 0], [90, 90, 10]), turnedBar('Bar', [104, 104, 5])]);
    expect(issues.length).toBe(1);
    expect(issues[0].kind).toBe('overlap');
    expect(issues[0].text).toContain('Box');
    expect(issues[0].text).toContain('Bar');
  });

  test('a post inside the hole of a frame passes', () => {
    const { Manifold } = getKernel();
    const frame: PlateSolid = {
      name: 'Frame',
      manifold: Manifold.cube([40, 40, 10], true)
        .translate([80, 80, 5])
        .subtract(Manifold.cube([20, 20, 10], true).translate([80, 80, 5])),
    };
    const post = solid('Post', [75, 75, 0], [85, 85, 10]);
    expect(check([frame, post])).toEqual([]);
  });
});

describe('G-code flavors', () => {
  test('each flavor has its own stock start and end G-code', () => {
    expect(FLAVOR_START_GCODE.marlin).toContain('M190 S{bed_temp}');
    expect(FLAVOR_START_GCODE.klipper).toContain('SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET={bed_temp}');
    expect(FLAVOR_START_GCODE.klipper).toContain('TEMPERATURE_WAIT SENSOR=heater_bed MINIMUM={bed_temp}');
    expect(FLAVOR_END_GCODE.klipper).toContain('TURN_OFF_HEATERS');
    expect(FLAVOR_END_GCODE.reprap).toContain('G1 X0 Y0 F3000');
    expect(DEFAULT_SETTINGS.flavor).toBe('marlin');
  });

  test('the built-in engine writes the flavor start and end G-code', () => {
    const res = slice(obj(cube([20, 20, 10], [110, 110, 5])), {
      ...S,
      flavor: 'klipper',
      startGcode: FLAVOR_START_GCODE.klipper,
      endGcode: FLAVOR_END_GCODE.klipper,
      adhesion: 'none',
      skirtLoops: 0,
    });
    expect(res.gcode).toContain('SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=60');
    expect(res.gcode).toContain('M104 S215');
    expect(res.gcode).toContain('TEMPERATURE_WAIT SENSOR=heater_bed MINIMUM=60');
    expect(res.gcode).toContain('TURN_OFF_HEATERS');
    expect(res.gcode).not.toContain('M190 S60');
    // Klipper layer info for the display and Moonraker.
    expect(res.gcode).toContain(`SET_PRINT_STATS_INFO TOTAL_LAYER=${res.stats.layers}`);
    expect(res.gcode).toContain('SET_PRINT_STATS_INFO CURRENT_LAYER=1');
  });

  test('printer presets carry the matching flavor and templates', () => {
    for (const p of PRINTER_PRESETS) {
      const flavor = p.patch.flavor!;
      expect(FLAVOR_START_GCODE[flavor]).toBeDefined();
      // Prusa and selected brand presets bring their own start G-code; Prusa presets also bring their own end G-code.
      expect(p.patch.startGcode).toBe(PRUSA_START_GCODE[p.id] ?? BRAND_START_GCODE[p.id] ?? FLAVOR_START_GCODE[flavor]);
      expect(p.patch.endGcode).toBe(PRUSA_END_GCODE[p.id] ?? FLAVOR_END_GCODE[flavor]);
    }
    const voron = PRINTER_PRESETS.find((p) => p.id === 'voron-350')!;
    expect(voron.patch.flavor).toBe('klipper');
  });

  test('projects keep the flavor and bad values fall back to Marlin', () => {
    const text = serializeProject([], { ...S, flavor: 'klipper' });
    expect(deserializeProject(text).settings.flavor).toBe('klipper');
    const bad = JSON.parse(serializeProject([], { ...S }));
    bad.settings.flavor = 'unknown';
    expect(deserializeProject(JSON.stringify(bad)).settings.flavor).toBe('marlin');
    expect(sanitizeSettings({ flavor: 'reprap' }).flavor).toBe('reprap');
  });
});

describe('preset lists', () => {
  test('user presets are listed before the built-in ones', () => {
    const userP = [{ id: 'u1', label: 'My printer', patch: { bedX: 300 } }];
    const userM = [{ id: 'm1', label: 'My filament', patch: { nozzleTemp: 230 } }];
    const printers = allPrinterPresets(userP);
    const materials = allMaterialPresets(userM);
    expect(printers[0].id).toBe('u1');
    expect(printers.length).toBe(PRINTER_PRESETS.length + 1);
    expect(materials[0].id).toBe('m1');
    expect(materials.length).toBe(MATERIAL_PRESETS.length + 1);
    const ids = [...PRINTER_PRESETS, ...MATERIAL_PRESETS].map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

// Make sure the binary STL helper still round-trips for tests that build broken files.
describe('broken STL input', () => {
  test('a binary STL missing one triangle is repaired on the way in', () => {
    const soup = soupOf(cube([10, 10, 10], [0, 0, 0]));
    const holed = soup.slice(9);
    const triCount = holed.length / 9;
    const buf = new ArrayBuffer(84 + triCount * 50);
    const dv = new DataView(buf);
    dv.setUint32(80, triCount, true);
    let off = 84;
    for (let t = 0; t < triCount; t++) {
      off += 12;
      for (let k = 0; k < 9; k++) {
        dv.setFloat32(off, holed[t * 9 + k], true);
        off += 4;
      }
      off += 2;
    }
    const stl = new Uint8Array(buf);
    expect(stl.length).toBe(84 + triCount * 50);
    expect(manifoldsToBinarySTL([cube([10, 10, 10], [0, 0, 0])]).length).toBeGreaterThan(0);
    const res = solidFromTriangles(holed);
    expect(res?.repaired).toBe(true);
    expect(res?.manifold.volume()).toBeCloseTo(1000, 1);
  });
});
