import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { getKernel, setKernel } from '../src/core/kernel';
import {
  chamferEdge,
  chamferEdges,
  curvedFacet,
  distancePointToSegment,
  edgeChain,
  extrudeFace,
  faceSummary,
  findSharpEdges,
  nearestSharpEdge,
  roundEdge,
  roundEdges,
  trianglesOfManifold,
} from '../src/core/direct';
import { coplanarFace } from '../src/core/paint';
import { DEFAULT_SETTINGS, type Vec3 } from '../src/core/types';
import { basePrimitive, useStore, worldTrianglePositions, type SceneObject } from '../src/renderer/store';
import { sharpEdgesForObject } from '../src/renderer/scene';

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

const cube = (size = 30) => getKernel().Manifold.cube([size, size, size], true);
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

/** Index of the first triangle with this unit normal (and optional plane height). */
function triangleIndexWithNormal(tris: ArrayLike<number>, n: Vec3, planeCoord?: number): number {
  const count = Math.floor(tris.length / 9);
  for (let t = 0; t < count; t++) {
    const o = t * 9;
    const ax = tris[o],
      ay = tris[o + 1],
      az = tris[o + 2];
    const ux = tris[o + 3] - ax,
      uy = tris[o + 4] - ay,
      uz = tris[o + 5] - az;
    const vx = tris[o + 6] - ax,
      vy = tris[o + 7] - ay,
      vz = tris[o + 8] - az;
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    if ((nx / l) * n[0] + (ny / l) * n[1] + (nz / l) * n[2] < 0.99) continue;
    if (planeCoord !== undefined) {
      const d = ax * n[0] + ay * n[1] + az * n[2];
      if (Math.abs(d - planeCoord) > 0.01) continue;
    }
    return t;
  }
  return -1;
}

describe('face and edge picking', () => {
  test('a cube has 12 sharp outer edges of 30 mm', () => {
    const solid = cube();
    const edges = findSharpEdges(trianglesOfManifold(solid));
    expect(edges.length).toBe(12);
    for (const e of edges) {
      expect(near(e.length, 30, 0.01)).toBe(true);
      expect(e.convex).toBe(true);
      expect(near(distancePointToSegment(e.a, e.a, e.b), 0, 1e-9)).toBe(true);
      // The face directions lie in the faces and point away from the edge.
      const u: Vec3 = [e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]].map((v) => v / e.length) as Vec3;
      for (const v of [e.e1, e.e2]) {
        expect(near(v[0] * u[0] + v[1] * u[1] + v[2] * u[2], 0, 1e-6)).toBe(true);
        expect(near(Math.hypot(v[0], v[1], v[2]), 1, 1e-6)).toBe(true);
      }
      expect(near(e.n1[0] * e.n2[0] + e.n1[1] * e.n2[1] + e.n1[2] * e.n2[2], 0, 1e-6)).toBe(true);
    }
  });

  test('flat faces and sharp edges split on a box union; the inner corner is not convex', () => {
    // L-shape: base slab and wall, with a concave inner corner along y at x = 5, z = 10.
    const base = getKernel().Manifold.cube([30, 30, 10], true).translate([0, 0, 5]);
    const wall = getKernel().Manifold.cube([10, 30, 10], true).translate([10, 0, 15]);
    const solid = base.add(wall);
    const edges = findSharpEdges(trianglesOfManifold(solid));
    const inner = edges.filter((e) => !e.convex);
    expect(inner.length).toBeGreaterThan(0);
    const corner = inner.find((e) => near(e.a[1], -15, 0.01) && near(e.b[1], 15, 0.01) && near(e.a[0], 5, 0.01) && near(e.a[2], 10, 0.01));
    expect(corner).toBeDefined();
    expect(near(corner!.length, 30, 0.01)).toBe(true);
    // Every convex edge is still convex.
    expect(edges.filter((e) => e.convex).length).toBeGreaterThan(10);
    // Chamfer and round refuse the inner edge.
    expect(() => chamferEdge(solid, corner!, 1)).toThrow('Only outer edges');
    expect(() => roundEdge(solid, corner!, 1)).toThrow('Only outer edges');
  });

  test('round primitives do not show smooth facet seams as sharp edges', () => {
    const { Manifold } = getKernel();
    const cyl = basePrimitive('cylinder');
    const ce = findSharpEdges(trianglesOfManifold(cyl));
    // Only the top and bottom rim chords are sharp: 64 + 64. No vertical facet seams.
    expect(ce.length).toBe(128);
    for (const e of ce) {
      expect(near(e.length, 2 * 12 * Math.sin(Math.PI / 64), 0.01)).toBe(true);
      expect(e.convex).toBe(true);
    }
    expect(nearestSharpEdge(ce, [0, 0, 0])).not.toBeNull();
    // A stock sphere has no sharp edges at all.
    expect(findSharpEdges(trianglesOfManifold(basePrimitive('sphere'))).length).toBe(0);
    // A cone keeps its round rims as short chords, and no side seams.
    const coneEdges = findSharpEdges(trianglesOfManifold(basePrimitive('cone')));
    expect(coneEdges.length).toBeGreaterThan(64);
    for (const e of coneEdges) expect(e.length).toBeLessThan(2);
    // A coarse 32-sided cylinder has 11.25 degree side facets, still below 36 degrees.
    const coarse = Manifold.cylinder(20, 10, 10, 32, true);
    const coarseEdges = findSharpEdges(trianglesOfManifold(coarse));
    expect(coarseEdges.length).toBe(64); // top + bottom rims only
  });

  test('a single smooth facet is not a flat face; caps and box faces are', () => {
    const cubeTris = trianglesOfManifold(cube());
    expect(curvedFacet(cubeTris, triangleIndexWithNormal(cubeTris, [0, 0, 1], 15))).toBe(false);
    const cylTris = trianglesOfManifold(basePrimitive('cylinder'));
    // Find a side facet (horizontal normal) and a cap triangle (vertical normal).
    let side = -1;
    let cap = -1;
    for (let t = 0; t < cylTris.length / 9; t++) {
      const o = t * 9;
      const ax = cylTris[o],
        ay = cylTris[o + 1],
        az = cylTris[o + 2];
      const ux = cylTris[o + 3] - ax,
        uy = cylTris[o + 4] - ay,
        uz = cylTris[o + 5] - az;
      const vx = cylTris[o + 6] - ax,
        vy = cylTris[o + 7] - ay,
        vz = cylTris[o + 8] - az;
      const nx = uy * vz - uz * vy,
        ny = uz * vx - ux * vz,
        nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1;
      if (Math.abs(nz / l) < 0.1 && side < 0) side = t;
      if (Math.abs(nz / l) > 0.99 && cap < 0) cap = t;
    }
    expect(side).toBeGreaterThanOrEqual(0);
    expect(cap).toBeGreaterThanOrEqual(0);
    expect(curvedFacet(cylTris, side)).toBe(true);
    expect(curvedFacet(cylTris, cap)).toBe(false);
    const sphereTris = trianglesOfManifold(basePrimitive('sphere'));
    expect(curvedFacet(sphereTris, 0)).toBe(true);
  });

  test('face summary gives the normal and the area', () => {
    const tris = trianglesOfManifold(cube());
    const top = triangleIndexWithNormal(tris, [0, 0, 1], 15);
    expect(top).toBeGreaterThanOrEqual(0);
    const face = coplanarFace(tris, top);
    expect(face.length).toBe(2);
    const flat = new Float32Array(face.length * 9);
    face.forEach((t, i) => flat.set(t, i * 9));
    const sum = faceSummary(flat);
    expect(sum).not.toBeNull();
    expect(sum!.normal[2]).toBeGreaterThan(0.999);
    expect(near(sum!.area, 900, 1e-3)).toBe(true);
    expect(faceSummary(new Float32Array(0))).toBeNull();
  });
});

describe('face extrude', () => {
  test('a positive distance pulls the top face out and adds a prism', () => {
    const solid = cube();
    const tris = trianglesOfManifold(solid);
    const top = triangleIndexWithNormal(tris, [0, 0, 1], 15);
    const face = coplanarFace(tris, top);
    const flat = new Float32Array(face.length * 9);
    face.forEach((t, i) => flat.set(t, i * 9));
    const out = extrudeFace(solid, flat, [0, 0, 1], 5);
    expect(near(out.volume(), 30 * 30 * 35, 1e-3)).toBe(true);
    const bb = out.boundingBox();
    expect(near(bb.max[2], 20, 1e-6)).toBe(true);
    expect(near(bb.min[2], -15, 1e-6)).toBe(true);
  });

  test('a negative distance pushes the face in and cuts a pocket', () => {
    const solid = cube();
    const tris = trianglesOfManifold(solid);
    const top = triangleIndexWithNormal(tris, [0, 0, 1], 15);
    const face = coplanarFace(tris, top);
    const flat = new Float32Array(face.length * 9);
    face.forEach((t, i) => flat.set(t, i * 9));
    const inw = extrudeFace(solid, flat, [0, 0, 1], -5);
    expect(near(inw.volume(), 30 * 30 * 25, 1e-3)).toBe(true);
    const bb = inw.boundingBox();
    expect(near(bb.max[2], 10, 1e-6)).toBe(true);
    // A face surrounded by higher walls pushed in makes a pocket, not a through hole.
    const { Manifold } = getKernel();
    const plate = Manifold.cube([30, 30, 10], true).translate([0, 0, 5]);
    const groove = Manifold.cube([10, 30, 6], true).translate([0, 0, 7]);
    const channel = plate.subtract(groove);
    const channelTris = trianglesOfManifold(channel);
    const floor = triangleIndexWithNormal(channelTris, [0, 0, 1], 4);
    expect(floor).toBeGreaterThanOrEqual(0);
    const floorFace = coplanarFace(channelTris, floor);
    const floorFlat = new Float32Array(floorFace.length * 9);
    floorFace.forEach((t, i) => floorFlat.set(t, i * 9));
    const pocket = extrudeFace(channel, floorFlat, [0, 0, 1], -2);
    expect(near(pocket.volume(), 30 * 30 * 10 - 10 * 30 * 6 - 10 * 30 * 2, 1e-2)).toBe(true);
    // The walls stay at z = 10; only the floor moves down from z = 4 to z = 2.
    expect(near(pocket.boundingBox().max[2], 10, 1e-6)).toBe(true);
  });

  test('a face of a turned solid extrudes along its world normal', () => {
    const solid = getKernel().Manifold.cube([30, 30, 30], true).rotate([0, 0, 45]);
    const tris = trianglesOfManifold(solid);
    const top = triangleIndexWithNormal(tris, [0, 0, 1], 15);
    expect(top).toBeGreaterThanOrEqual(0);
    const face = coplanarFace(tris, top);
    const flat = new Float32Array(face.length * 9);
    face.forEach((t, i) => flat.set(t, i * 9));
    const out = extrudeFace(solid, flat, [0, 0, 1], 4);
    expect(near(out.volume(), 30 * 30 * 34, 1e-2)).toBe(true);
    expect(near(out.boundingBox().max[2], 19, 1e-6)).toBe(true);
  });

  test('a face with a through hole extrudes as a ring', () => {
    const { Manifold } = getKernel();
    const outer = Manifold.cube([30, 30, 10], true).translate([0, 0, 5]);
    const hole = Manifold.cube([10, 10, 12], true).translate([0, 0, 5]);
    const frame = outer.subtract(hole);
    const tris = trianglesOfManifold(frame);
    const top = triangleIndexWithNormal(tris, [0, 0, 1], 10);
    expect(top).toBeGreaterThanOrEqual(0);
    const face = coplanarFace(tris, top);
    const flat = new Float32Array(face.length * 9);
    face.forEach((t, i) => flat.set(t, i * 9));
    const up = extrudeFace(frame, flat, [0, 0, 1], 3);
    expect(near(up.volume(), 30 * 30 * 10 - 10 * 10 * 10 + (900 - 100) * 3, 1e-2)).toBe(true);
    expect(near(up.boundingBox().max[2], 13, 1e-6)).toBe(true);
    expect(up.genus()).toBe(1);
    const down = extrudeFace(frame, flat, [0, 0, 1], -2);
    // The ring is the whole top face, so pushing it in makes the frame 2 mm shorter.
    expect(near(down.volume(), 30 * 30 * 8 - 10 * 10 * 8, 1e-2)).toBe(true);
    expect(near(down.boundingBox().max[2], 8, 1e-6)).toBe(true);
    expect(down.genus()).toBe(1);
  });

  test('zero distance and bad faces stop with a clear error', () => {
    const solid = cube();
    const tris = trianglesOfManifold(solid);
    const top = triangleIndexWithNormal(tris, [0, 0, 1], 15);
    const face = coplanarFace(tris, top);
    const flat = new Float32Array(face.length * 9);
    face.forEach((t, i) => flat.set(t, i * 9));
    expect(() => extrudeFace(solid, flat, [0, 0, 1], 0)).toThrow('not zero');
    expect(() => extrudeFace(solid, new Float32Array(0), [0, 0, 1], 5)).toThrow('Could not build the extrude');
  });
});

describe('edge chamfer and round', () => {
  const topFrontEdge = (solid: ReturnType<typeof cube>) => {
    const edges = findSharpEdges(trianglesOfManifold(solid));
    const e = edges.find(
      (x) =>
        x.convex &&
        // Top face (+z at z = 15) meets the front face (-y at y = -15).
        near(Math.abs(x.n1[2]), 1, 0.01) &&
        near(Math.abs(x.n2[1]), 1, 0.01) &&
        near(x.a[2], 15, 0.01) &&
        near(x.a[1], -15, 0.01),
    );
    if (!e) throw new Error('top/front edge not found');
    return e;
  };

  test('chamfering one cube edge removes a triangular prism', () => {
    const solid = cube();
    const edge = topFrontEdge(solid);
    expect(near(edge.length, 30, 0.01)).toBe(true);
    const cut = chamferEdge(solid, edge, 2);
    // For a 90 degree corner the removed cross-section is a 2 x 2 triangle: 0.5 * 2 * 2 = 2 mm2, 30 mm long.
    expect(near(cut.volume(), 27000 - 0.5 * 2 * 2 * 30, 1e-2)).toBe(true);
    const bb = cut.boundingBox();
    expect(near(bb.max[2], 15, 1e-6)).toBe(true);
    expect(near(bb.min[1], -15, 1e-6)).toBe(true);
    // The old edge is gone. Two long edges run along the chamfer face, and each end gets a short edge.
    const after = findSharpEdges(trianglesOfManifold(cut));
    expect(after.length).toBe(15);
    // 7 original edges stay at 30 mm, plus the 2 new edges along the chamfer face.
    expect(after.filter((e) => near(e.length, 30, 0.01)).length).toBe(9);
    // 4 edges are cut back from 30 mm to 28 mm, and 2 short ends close the chamfer.
    expect(after.filter((e) => near(e.length, 28, 0.01)).length).toBe(4);
    expect(after.filter((e) => near(e.length, 2 * Math.SQRT2, 0.01)).length).toBe(2);
  });

  test('rounding one cube edge removes less than the same-size chamfer', () => {
    const solid = cube();
    const edge = topFrontEdge(solid);
    const rounded = roundEdge(solid, edge, 2);
    const drop = 27000 - rounded.volume();
    // A full quarter round removes (1 - pi/4) * r^2 * L = 25.75 mm3. The 6-cut round stays close to it.
    const full = (1 - Math.PI / 4) * 4 * 30;
    expect(drop).toBeGreaterThan(full * 0.85);
    expect(drop).toBeLessThan(full);
    const bb = rounded.boundingBox();
    expect(near(bb.max[2], 15, 1e-6)).toBe(true);
    expect(near(bb.min[1], -15, 1e-6)).toBe(true);
    // More faces than before, and the corner points are gone.
    const after = findSharpEdges(trianglesOfManifold(rounded));
    expect(after.length).toBeGreaterThan(12);
  });

  test('sizes that are too large or bad values give clear errors', () => {
    const solid = cube();
    const edge = topFrontEdge(solid);
    expect(() => chamferEdge(solid, edge, 0)).toThrow('greater than zero');
    expect(() => roundEdge(solid, edge, -1)).toThrow('greater than zero');
    expect(() => chamferEdge(solid, edge, 35)).toThrow('too large');
    expect(() => roundEdge(solid, edge, 35)).toThrow('too large');
    // A chamfer larger than half the face is still valid as long as it fits the faces (up to 30 mm).
    const big = chamferEdge(solid, edge, 20);
    expect(near(big.volume(), 27000 - 0.5 * 20 * 20 * 30, 1e-2)).toBe(true);
  });

  test('a cylinder rim picks the whole edge chain and can be chamfered and rounded', () => {
    const cyl = basePrimitive('cylinder');
    const edges = findSharpEdges(trianglesOfManifold(cyl));
    const rim = edges.find((e) => e.convex)!;
    expect(rim).toBeDefined();
    const chain = edgeChain(edges, rim);
    // Both rims of the 64-sided cylinder are closed loops of 64 chords.
    expect(chain.length).toBe(64);
    const before = cyl.volume();
    const chamfered = chamferEdges(cyl, chain, 0.5);
    expect(chamfered.volume()).toBeLessThan(before - 5);
    expect(chamfered.volume()).toBeGreaterThan(before - 15);
    const rounded = roundEdges(cyl, chain, 0.5);
    const drop = before - rounded.volume();
    // A full quarter round of the rim (radius 12, r = 0.5) removes about (1 - pi/4) * 0.25 * 75.4 = 4.0 mm3.
    const full = (1 - Math.PI / 4) * 0.25 * 2 * Math.PI * 12;
    expect(drop).toBeGreaterThan(full * 0.8);
    expect(drop).toBeLessThan(chamfered.volume() < before ? before - chamfered.volume() : Infinity);
  });

  test('a flat box edge is a chain of one; a gentle bend joins two edges', () => {
    const solid = cube();
    const edges = findSharpEdges(trianglesOfManifold(solid));
    const edge = edges.find((e) => e.convex)!;
    expect(edgeChain(edges, edge).length).toBe(1);
    // A 12-sided prism: rim chords turn 30 degrees, above the 25 degree chain limit.
    const coarse = getKernel().Manifold.cylinder(20, 10, 10, 12, true);
    const ce = findSharpEdges(trianglesOfManifold(coarse));
    expect(edgeChain(ce, ce[0]).length).toBe(1);
    // A 32-sided prism: rim chords turn 11.25 degrees, so the whole rim is one chain.
    const fine = getKernel().Manifold.cylinder(20, 10, 10, 32, true);
    const fe = findSharpEdges(trianglesOfManifold(fine));
    expect(edgeChain(fe, fe.find((e) => e.convex)!).length).toBe(32);
  });

  test('a thin plate accepts a chamfer and a round on its vertical edge', () => {
    const plate = getKernel().Manifold.cube([30, 30, 1], true);
    const edges = findSharpEdges(trianglesOfManifold(plate));
    const corner = edges.find((e) => e.convex && near(e.length, 1, 0.01));
    expect(corner).toBeDefined();
    // Local face extent is 30 mm, so size 2 fits even though the plate is 1 mm thick along the edge.
    const chamfered = chamferEdge(plate, corner!, 2);
    expect(near(chamfered.volume(), 30 * 30 * 1 - 0.5 * 2 * 2 * 1, 1e-2)).toBe(true);
    const rounded = roundEdge(plate, corner!, 2);
    expect(rounded.volume()).toBeLessThan(900);
    expect(rounded.volume()).toBeGreaterThan(899.1);
  });

  test('a chamfer and a round work on a 45 degree edge', () => {
    const { Manifold } = getKernel();
    const pts: Vec3[] = [];
    for (const y of [-10, 10]) pts.push([0, y, 0], [30, y, 0], [0, y, 30]);
    const wedge = Manifold.hull(pts);
    expect(near(wedge.volume(), 0.5 * 30 * 30 * 20, 1e-3)).toBe(true);
    const edges = findSharpEdges(trianglesOfManifold(wedge));
    // Edge along y at the sharp tip (x = 30, z = 0); the tip angle is 45 degrees.
    const tip = edges.find((e) => e.convex && near(Math.abs(e.b[1] - e.a[1]), 20, 0.01) && near(e.a[0], 30, 0.01) && near(e.a[2], 0, 0.01));
    expect(tip).toBeDefined();
    // Removing a triangle with two 2 mm sides and a 45 degree angle: 0.5 * 2 * 2 * sin 45 = 1.4142 mm2.
    const chamfered = chamferEdge(wedge, tip!, 2);
    expect(near(chamfered.volume(), 9000 - 20 * 0.5 * 2 * 2 * Math.sin(Math.PI / 4), 1e-2)).toBe(true);
    const rounded = roundEdge(wedge, tip!, 2);
    const drop = 9000 - rounded.volume();
    // A full quarter-like 45 degree round would remove t*r - (r^2/2)*(pi - theta) = 4.944 mm2 per mm.
    const full = 20 * (2 * (2 / Math.tan(Math.PI / 8)) - (4 / 2) * (Math.PI - Math.PI / 4));
    expect(drop).toBeGreaterThan(full * 0.9);
    expect(drop).toBeLessThan(full);
  });

  test('a chamfered cube edge can be chamfered and rounded again', () => {
    const solid = cube();
    let current = chamferEdge(solid, topFrontEdge(solid), 3);
    // Pick one of the new edges on the chamfer face (length 30) and round it.
    const edges = findSharpEdges(trianglesOfManifold(current));
    // Chamfer size 3: the chamfer face meets the top face (z = 15) 3 mm in from the old edge (y = -12).
    const next = edges.find((e) => e.convex && near(e.length, 30, 0.01) && near(e.a[2], 15, 0.01) && near(e.a[1], -12, 0.01));
    expect(next).toBeDefined();
    const rounded = roundEdge(current, next!, 1);
    expect(rounded.volume()).toBeLessThan(current.volume());
    expect(rounded.volume()).toBeGreaterThan(current.volume() - 30);
    current = rounded;
  });
});

describe('store face and edge tool', () => {
  let obj: SceneObject;

  beforeEach(() => {
    obj = {
      id: 'box-1',
      name: 'Box',
      color: '#4f8cff',
      manifold: basePrimitive('box'),
      position: [0, 0, 15],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      visible: true,
    };
    useStore.setState({
      objects: [obj],
      selectedId: null,
      selectedIds: [],
      settings: { ...DEFAULT_SETTINGS },
      tool: null,
      directSelection: null,
      mode: 'model',
      past: [],
      future: [],
      notice: null,
      busy: false,
      gcode: null,
      sliceStats: null,
      sliceSource: null,
      preview: null,
      dirty: false,
    });
    useStore.getState().startTool({ kind: 'direct' });
  });

  const topTriangle = () => {
    const tris = worldTrianglePositions(obj);
    return { tris, idx: triangleIndexWithNormal(tris, [0, 0, 1], 30) };
  };

  test('the tool needs a visible model; Done closes it and clears the pick', () => {
    useStore.getState().cancelTool();
    useStore.setState({ objects: [] });
    useStore.getState().startTool({ kind: 'direct' });
    expect(useStore.getState().tool).toBeNull();
    expect(useStore.getState().notice?.text).toContain('Add or show a model first');

    useStore.setState({ objects: [obj] });
    useStore.getState().startTool({ kind: 'direct' });
    const { tris, idx } = topTriangle();
    useStore.getState().pickDirect('box-1', idx, [0, 0, 30], false);
    expect(useStore.getState().directSelection?.kind).toBe('face');
    useStore.getState().cancelTool();
    expect(useStore.getState().tool).toBeNull();
    expect(useStore.getState().directSelection).toBeNull();
    expect(tris.length).toBeGreaterThan(0);
  });

  test('clicking a face selects the whole flat face; Extrude face rebuilds the model and is one undo step', () => {
    const { idx } = topTriangle();
    useStore.getState().pickDirect('box-1', idx, [0, 0, 30], false);
    const sel = useStore.getState().directSelection;
    expect(sel?.kind).toBe('face');
    if (sel?.kind !== 'face') return;
    expect(near(sel.area, 900, 1e-2)).toBe(true);
    expect(sel.normal[2]).toBeGreaterThan(0.999);
    expect(sel.objectName).toBe('Box');

    useStore.getState().applyDirectEdit('extrude', 5);
    const st = useStore.getState();
    expect(st.notice).toEqual({ kind: 'info', text: 'Extruded the face by 5 mm.' });
    expect(near(st.objects[0].manifold.volume(), 31500, 1e-2)).toBe(true);
    expect(st.directSelection).toBeNull();
    expect(st.tool?.kind).toBe('direct');
    expect(st.dirty).toBe(true);

    useStore.getState().undo();
    expect(near(useStore.getState().objects[0].manifold.volume(), 27000, 1e-2)).toBe(true);
    expect(useStore.getState().directSelection).toBeNull();
    expect(useStore.getState().tool).toBeNull();
  });

  test('a click near an edge selects the edge; Chamfer edge and Round edge work on it', () => {
    const { idx } = topTriangle();
    // Near the top/front edge (y = -15, z = 30).
    useStore.getState().pickDirect('box-1', idx, [0, -14.9, 29.9], true);
    const sel = useStore.getState().directSelection;
    expect(sel?.kind).toBe('edge');
    if (sel?.kind !== 'edge') return;
    expect(sel.edge.convex).toBe(true);
    expect(near(sel.edge.length, 30, 0.01)).toBe(true);

    useStore.getState().applyDirectEdit('chamfer', 2);
    let st = useStore.getState();
    expect(st.notice).toEqual({ kind: 'info', text: 'Chamfered the edge by 2 mm.' });
    expect(near(st.objects[0].manifold.volume(), 26940, 1e-2)).toBe(true);
    expect(st.directSelection).toBeNull();

    useStore.getState().undo();
    // Undo closes the tool; open it again for the next edit.
    useStore.getState().startTool({ kind: 'direct' });
    useStore.getState().pickDirect('box-1', idx, [0, -14.9, 29.9], true);
    useStore.getState().applyDirectEdit('round', 2);
    st = useStore.getState();
    expect(st.notice).toEqual({ kind: 'info', text: 'Rounded the edge with radius 2 mm.' });
    expect(st.objects[0].manifold.volume()).toBeLessThan(27000);
    expect(st.objects[0].manifold.volume()).toBeGreaterThan(26970);
  });

  test('shift-click adds and removes edges in the pick', () => {
    const { idx } = topTriangle();
    useStore.getState().pickDirect('box-1', idx, [0, -14.9, 29.9], true, false);
    useStore.getState().pickDirect('box-1', idx, [0, 14.9, 29.9], true, true);
    let sel = useStore.getState().directSelection;
    expect(sel?.kind).toBe('edge');
    if (sel?.kind !== 'edge') return;
    expect(sel.edges.length).toBe(2);
    for (const e of sel.edges) expect(e.convex).toBe(true);
    // Shift-click the same edge again removes it.
    useStore.getState().pickDirect('box-1', idx, [0, 14.9, 29.9], true, true);
    sel = useStore.getState().directSelection;
    expect(sel?.kind).toBe('edge');
    if (sel?.kind !== 'edge') return;
    expect(sel.edges.length).toBe(1);
    // Shift-click the last edge removes the pick.
    useStore.getState().pickDirect('box-1', idx, [0, -14.9, 29.9], true, true);
    expect(useStore.getState().directSelection).toBeNull();
  });

  test('chamfering two picked edges removes more than one edge', () => {
    const { idx } = topTriangle();
    useStore.getState().pickDirect('box-1', idx, [0, -14.9, 29.9], true);
    useStore.getState().pickDirect('box-1', idx, [0, 14.9, 29.9], true, true);
    useStore.getState().applyDirectEdit('chamfer', 2);
    const st = useStore.getState();
    expect(st.notice).toEqual({ kind: 'info', text: 'Chamfered 2 edges by 2 mm.' });
    expect(st.objects[0].manifold.volume()).toBeLessThan(27000 - 100);
    expect(st.objects[0].features?.[0].kind).toBe('chamfer');
    if (st.objects[0].features?.[0].kind === 'chamfer') {
      expect(st.objects[0].features[0].edges.length).toBe(2);
    }
  });

  test('the segment count sets the round and is kept in the feature list', () => {
    const { idx } = topTriangle();
    useStore.getState().setDirectSegments(2);
    useStore.getState().pickDirect('box-1', idx, [0, -14.9, 29.9], true);
    useStore.getState().applyDirectEdit('round', 2);
    let st = useStore.getState();
    const vol2 = st.objects[0].manifold.volume();
    const feat = st.objects[0].features?.[0];
    expect(feat?.kind).toBe('round');
    if (feat?.kind === 'round') expect(feat.segments).toBe(2);

    // Undo, pick the same edge again with 12 segments: a smoother round removes more material.
    useStore.getState().undo();
    useStore.getState().startTool({ kind: 'direct' });
    useStore.getState().setDirectSegments(12);
    useStore.getState().pickDirect('box-1', idx, [0, -14.9, 29.9], true);
    useStore.getState().applyDirectEdit('round', 2);
    st = useStore.getState();
    const vol12 = st.objects[0].manifold.volume();
    expect(vol12).toBeLessThan(vol2);
    expect(vol12).toBeGreaterThan(26970);
    expect(st.notice).toEqual({ kind: 'info', text: 'Rounded the edge with radius 2 mm.' });
    const feat2 = st.objects[0].features?.[0];
    if (feat2?.kind === 'round') expect(feat2.segments).toBe(12);
    // Bad segment counts are refused.
    useStore.getState().startTool({ kind: 'direct' });
    useStore.getState().pickDirect('box-1', idx, [0, -14.9, 29.9], true);
    useStore.setState({ directSegments: 0 });
    useStore.getState().applyDirectEdit('round', 2);
    expect(useStore.getState().notice?.text).toContain('Segments must be between 1 and 32');
  });

  test('the angle limit decides which creases count as sharp edges', () => {
    const cyl: SceneObject = {
      id: 'cyl-1',
      name: 'Cylinder',
      color: '#4f8cff',
      manifold: basePrimitive('cylinder'),
      position: [0, 0, 15],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      visible: true,
    };
    const rimsOnly = sharpEdgesForObject(cyl, 36);
    const allCreases = sharpEdgesForObject(cyl, 3);
    expect(rimsOnly.length).toBe(128);
    expect(allCreases.length).toBeGreaterThan(128);
    // The setters keep the values in range.
    useStore.getState().setDirectAngle(0);
    expect(useStore.getState().directAngle).toBe(5);
    useStore.getState().setDirectAngle(200);
    expect(useStore.getState().directAngle).toBe(85);
    useStore.getState().setDirectSegments(99);
    expect(useStore.getState().directSegments).toBe(32);
    useStore.getState().setDirectSegments(0);
    expect(useStore.getState().directSegments).toBe(1);
  });

  test('bad amounts, wrong picks and empty clicks give clear messages and change nothing', () => {
    const { idx } = topTriangle();
    useStore.getState().pickDirect('box-1', idx, [0, 0, 30], false);
    useStore.getState().applyDirectEdit('extrude', 0);
    expect(useStore.getState().notice?.kind).toBe('error');
    expect(useStore.getState().notice?.text).toContain('not zero');
    expect(useStore.getState().directSelection?.kind).toBe('face');

    useStore.getState().pickDirect('box-1', idx, [0, -14.9, 29.9], true);
    useStore.getState().applyDirectEdit('chamfer', 0);
    expect(useStore.getState().notice?.text).toContain('greater than zero');
    useStore.getState().applyDirectEdit('chamfer', 35);
    expect(useStore.getState().notice?.text).toContain('too large');
    expect(near(useStore.getState().objects[0].manifold.volume(), 27000, 1e-2)).toBe(true);

    useStore.getState().pickDirect(null, -1, [0, 0, 0], false);
    expect(useStore.getState().directSelection).toBeNull();
    useStore.getState().pickDirect('missing', 0, [0, 0, 0], false);
    expect(useStore.getState().directSelection).toBeNull();
  });

  test('a moved and turned object picks and edits in plate space', () => {
    useStore.setState({
      objects: [{ ...obj, position: [10, 20, 15], rotation: [0, 0, 45] }],
    });
    const moved: SceneObject = useStore.getState().objects[0];
    const tris = worldTrianglePositions(moved);
    // The top face is still horizontal at z = 30.
    const idx = triangleIndexWithNormal(tris, [0, 0, 1], 30);
    expect(idx).toBeGreaterThanOrEqual(0);
    useStore.getState().pickDirect('box-1', idx, [10, 20, 30], false);
    const sel = useStore.getState().directSelection;
    expect(sel?.kind).toBe('face');
    if (sel?.kind !== 'face') return;
    expect(near(sel.area, 900, 0.1)).toBe(true);
    useStore.getState().applyDirectEdit('extrude', 5);
    expect(near(useStore.getState().objects[0].manifold.volume(), 31500, 0.1)).toBe(true);
  });

  test('a scaled object picks in plate space and extrudes its true face size', () => {
    useStore.setState({ objects: [{ ...obj, scale: [2, 1, 1] }] });
    const scaled: SceneObject = useStore.getState().objects[0];
    const tris = worldTrianglePositions(scaled);
    const idx = triangleIndexWithNormal(tris, [0, 0, 1], 30);
    expect(idx).toBeGreaterThanOrEqual(0);
    useStore.getState().pickDirect('box-1', idx, [0, 0, 30], false);
    const sel = useStore.getState().directSelection;
    expect(sel?.kind).toBe('face');
    if (sel?.kind !== 'face') return;
    expect(near(sel.area, 60 * 30, 0.1)).toBe(true);
    useStore.getState().applyDirectEdit('extrude', 5);
    // The solid is stored in the local frame, so the local face grows by the same 5 mm.
    expect(near(useStore.getState().objects[0].manifold.volume(), 30 * 30 * 35, 0.1)).toBe(true);
    // The edit is in the local frame: the scale stays and the feature list stays editable.
    const after = useStore.getState().objects[0];
    expect(after.scale).toEqual([2, 1, 1]);
    expect(after.position).toEqual([0, 0, 15]);
    expect(after.features?.length).toBe(1);
  });

  test('a direct edit drops paint and rounds the edit amount for geometry and message', () => {
    useStore.setState({
      objects: [
        {
          ...obj,
          paint: [{ color: '#ff0000', positions: new Float32Array([0, 0, 15, 5, 0, 15, 0, 5, 15]) }],
        },
      ],
    });
    const { idx } = topTriangle();
    useStore.getState().pickDirect('box-1', idx, [0, 0, 30], false);
    useStore.getState().applyDirectEdit('extrude', 0.004);
    // Rounded to 0.00 mm: refused, no geometry change, paint kept.
    expect(useStore.getState().notice?.kind).toBe('error');
    expect(near(useStore.getState().objects[0].manifold.volume(), 27000, 1e-2)).toBe(true);
    expect(useStore.getState().objects[0].paint?.length).toBe(1);
    useStore.getState().applyDirectEdit('extrude', 5);
    expect(useStore.getState().objects[0].paint).toBeUndefined();
    expect(useStore.getState().notice?.text).toBe('Extruded the face by 5 mm.');
  });

  test('a curved side is not a flat face; a curved rim picks the whole chain', () => {
    const cyl: SceneObject = { ...obj, name: 'Cylinder', manifold: basePrimitive('cylinder') };
    useStore.setState({ objects: [cyl] });
    const tris = worldTrianglePositions(cyl);
    let side = -1;
    for (let t = 0; t < tris.length / 9; t++) {
      const o = t * 9;
      const ax = tris[o],
        ay = tris[o + 1],
        az = tris[o + 2];
      const ux = tris[o + 3] - ax,
        uy = tris[o + 4] - ay,
        uz = tris[o + 5] - az;
      const vx = tris[o + 6] - ax,
        vy = tris[o + 7] - ay,
        vz = tris[o + 8] - az;
      const nx = uy * vz - uz * vy,
        ny = uz * vx - ux * vz,
        nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1;
      if (Math.abs(nz / l) < 0.1) {
        side = t;
        break;
      }
    }
    expect(side).toBeGreaterThanOrEqual(0);
    useStore.getState().pickDirect('box-1', side, [0, 0, 15], false);
    expect(useStore.getState().directSelection).toBeNull();
    expect(useStore.getState().notice?.text).toContain('Curved surfaces are not flat faces');

    const rim = findSharpEdges(tris).find((e) => e.convex)!;
    expect(rim).toBeDefined();
    const mid: Vec3 = [(rim.a[0] + rim.b[0]) / 2, (rim.a[1] + rim.b[1]) / 2, (rim.a[2] + rim.b[2]) / 2];
    useStore.getState().pickDirect('box-1', 0, mid, true);
    const picked = useStore.getState().directSelection;
    expect(picked?.kind).toBe('edge');
    if (picked?.kind !== 'edge') return;
    // The whole rim comes with the pick: 64 chords on this cylinder.
    expect(picked.edges.length).toBe(64);
    useStore.getState().applyDirectEdit('chamfer', 0.5);
    expect(useStore.getState().notice?.text).toBe('Chamfered 64 edges by 0.5 mm.');
    expect(useStore.getState().objects[0].manifold.volume()).toBeLessThan(cyl.manifold.volume() - 5);
    // The edit is in the feature list of the object.
    expect(useStore.getState().objects[0].features?.length).toBe(1);
  });

  test('hiding, moving, deleting or selecting another object clears a stale pick', () => {
    const pickTop = () => {
      const tris = worldTrianglePositions(useStore.getState().objects[0]);
      const idx = triangleIndexWithNormal(tris, [0, 0, 1], 30);
      useStore.getState().pickDirect('box-1', idx, [0, 0, 30], false);
      expect(useStore.getState().directSelection?.kind).toBe('face');
    };
    pickTop();
    useStore.getState().toggleVisible('box-1');
    expect(useStore.getState().directSelection).toBeNull();
    useStore.getState().toggleVisible('box-1');

    pickTop();
    useStore.getState().updateTransform('box-1', { position: [5, 0, 15] });
    expect(useStore.getState().directSelection).toBeNull();
    useStore.setState({ tool: { kind: 'direct' } });
    useStore.getState().updateTransform('box-1', { position: [0, 0, 15] });

    const other: SceneObject = { ...obj, id: 'box-2', name: 'Box 2', position: [40, 0, 15] };
    useStore.setState({ objects: [obj, other] });
    pickTop();
    // Selecting the picked object keeps the pick; another object clears it.
    useStore.getState().select('box-2');
    expect(useStore.getState().directSelection).toBeNull();

    pickTop();
    useStore.getState().removeMany(['box-1']);
    expect(useStore.getState().directSelection).toBeNull();
  });
  test('a feature can be changed and removed later without losing the base shape', () => {
    const s = () => useStore.getState();
    s().pickDirect('box-1', topTriangle().idx, [0, 0, 30], false);
    s().applyDirectEdit('extrude', 5);
    const o1 = s().objects[0];
    expect(o1.features?.length).toBe(1);
    expect(o1.manifold.volume()).toBeCloseTo(30 * 30 * 35, 0);
    const fid = o1.features![0].id;
    s().updateDirectFeature('box-1', fid, 10);
    expect(s().notice?.text).toBe('Updated the feature.');
    expect(s().objects[0].manifold.volume()).toBeCloseTo(30 * 30 * 40, 0);
    s().updateDirectFeature('box-1', fid, 0);
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toContain('not zero');
    expect(s().objects[0].manifold.volume()).toBeCloseTo(30 * 30 * 40, 0);
    s().removeDirectFeature('box-1', fid);
    expect(s().notice?.text).toBe('Removed the feature.');
    const back = s().objects[0];
    expect(back.manifold.volume()).toBeCloseTo(27000, 0);
    expect(back.features).toBeUndefined();
    expect(back.base).toBeUndefined();
    expect(back.position).toEqual([0, 0, 15]);
  });

  test('two features replay in order; moving, turning and scaling keep the list', () => {
    const s = () => useStore.getState();
    s().pickDirect('box-1', topTriangle().idx, [0, 0, 30], false);
    s().applyDirectEdit('extrude', 5);
    const top2 = worldTrianglePositions(s().objects[0]);
    s().pickDirect('box-1', triangleIndexWithNormal(top2, [0, 0, 1], 35), [0, 0, 35], false);
    s().applyDirectEdit('extrude', 5);
    expect(s().objects[0].features?.length).toBe(2);
    expect(s().objects[0].manifold.volume()).toBeCloseTo(30 * 30 * 40, 0);
    const [f1, f2] = s().objects[0].features!;
    // The last feature can always change its amount.
    s().updateDirectFeature('box-1', f2.id, 10);
    expect(s().objects[0].manifold.volume()).toBeCloseTo(30 * 30 * 45, 0);
    s().removeDirectFeature('box-1', f2.id);
    expect(s().objects[0].manifold.volume()).toBeCloseTo(30 * 30 * 35, 0);

    s().updateTransform('box-1', { position: [25, 10, 0] });
    expect(s().objects[0].features?.length).toBe(1);
    expect(s().objects[0].base).toBeDefined();
    expect(s().objects[0].position).toEqual([25, 10, 0]);
    s().updateDirectFeature('box-1', f1.id, 10);
    expect(s().objects[0].manifold.volume()).toBeCloseTo(30 * 30 * 40, 0);

    // Turn and scale keep the feature list because picks live in the local frame.
    s().updateTransform('box-1', { rotation: [0, 0, 30] });
    expect(s().objects[0].features?.length).toBe(1);
    expect(s().objects[0].base).toBeDefined();
    s().updateDirectFeature('box-1', f1.id, 5);
    expect(s().objects[0].manifold.volume()).toBeCloseTo(30 * 30 * 35, 0);
    s().updateTransform('box-1', { rotation: [0, 0, 0], scale: [2, 1, 1] });
    expect(s().objects[0].features?.length).toBe(1);
    s().updateDirectFeature('box-1', f1.id, 10);
    expect(s().objects[0].manifold.volume()).toBeCloseTo(30 * 30 * 40, 0);
  });

  test('a cut can keep one half only; the default keeps both', () => {
    const s = () => useStore.getState();
    s().select('box-1');
    s().startTool({ kind: 'cut' });
    s().setCutKeep('pos');
    s().applyTool();
    // The test box sits at the plate corner, so the live off-plate warning shows; the cut itself is clean.
    expect(s().notice?.kind).toBe('warning');
    expect(s().notice?.fix?.label).toBe('Move onto plate');
    expect(s().objects.length).toBe(1);
    expect(s().objects[0].name).toBe('Box');
    expect(s().objects[0].color).toBe('#4f8cff');
    expect(s().objects[0].manifold.volume()).toBeCloseTo(13500, 0);
    expect(s().tool).toBeNull();

    s().undo();
    expect(s().objects[0].manifold.volume()).toBeCloseTo(27000, 0);

    s().startTool({ kind: 'cut' });
    s().applyTool();
    expect(s().objects.length).toBe(2);
    expect(
      s()
        .objects.map((o) => Math.round(o.manifold.volume()))
        .sort(),
    ).toEqual([13500, 13500]);

    s().undo();
    s().startTool({ kind: 'cut' });
    s().setCutKeep('neg');
    s().applyTool();
    expect(s().objects.length).toBe(1);
    expect(s().objects[0].manifold.volume()).toBeCloseTo(13500, 0);

    // A plane on the edge leaves nothing on the kept side: refuse with a message.
    s().undo();
    s().startTool({ kind: 'cut' });
    s().setPending({ position: [0, 15, 15] });
    s().setCutKeep('neg');
    s().applyTool();
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toContain('leaves no part on the side you keep');
    expect(s().objects[0].manifold.volume()).toBeCloseTo(27000, 0);
  });
  test('changing or removing an earlier step that would split the model is refused', () => {
    const s = () => useStore.getState();
    s().pickDirect('box-1', topTriangle().idx, [0, 0, 30], false);
    s().applyDirectEdit('extrude', 5);
    const top2 = worldTrianglePositions(s().objects[0]);
    s().pickDirect('box-1', triangleIndexWithNormal(top2, [0, 0, 1], 35), [0, 0, 35], false);
    s().applyDirectEdit('extrude', 5);
    const [f1, f2] = s().objects[0].features!;
    expect(s().objects[0].manifold.volume()).toBeCloseTo(30 * 30 * 40, 0);

    s().updateDirectFeature('box-1', f1.id, 2);
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toContain('break the model apart');
    expect(s().objects[0].manifold.volume()).toBeCloseTo(30 * 30 * 40, 0);
    expect(s().objects[0].features?.length).toBe(2);

    s().removeDirectFeature('box-1', f1.id);
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toContain('break apart from the model');
    expect(s().objects[0].features?.length).toBe(2);

    // The last step can still change.
    s().updateDirectFeature('box-1', f2.id, 10);
    expect(s().notice?.text).toBe('Updated the feature.');
    expect(s().objects[0].manifold.volume()).toBeCloseTo(30 * 30 * 45, 0);
  });

  test('Select tool selects a group of objects and Shift toggles them', () => {
    const s = () => useStore.getState();
    const other: SceneObject = { ...obj, id: 'box-2', name: 'Box 2', position: [40, 0, 15] };
    useStore.setState({ objects: [obj, other] });
    s().startTool({ kind: 'select', mode: 'objects' });
    expect(s().tool).toEqual({ kind: 'select', mode: 'objects' });
    s().selectMany(['box-1', 'box-2']);
    expect(s().selectedIds).toEqual(['box-1', 'box-2']);
    expect(s().selectedId).toBe('box-2');
    s().selectMany(['box-2'], true);
    expect(s().selectedIds).toEqual(['box-1']);
    s().selectMany([], false);
    expect(s().selectedIds).toEqual([]);
    expect(s().selectedId).toBeNull();
  });

  test('Select Faces picks multiple flat faces and extrudes them in one undo step', () => {
    const s = () => useStore.getState();
    s().startTool({ kind: 'select', mode: 'faces' });
    const tris = worldTrianglePositions(obj);
    const top = triangleIndexWithNormal(tris, [0, 0, 1], 30);
    const side = triangleIndexWithNormal(tris, [1, 0, 0], 15);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(side).toBeGreaterThanOrEqual(0);
    s().selectFaces('box-1', [top, side]);
    let sel = s().directSelection;
    expect(sel?.kind).toBe('face');
    if (sel?.kind !== 'face') return;
    expect(sel.faces?.length).toBe(2);
    expect(sel.area).toBeCloseTo(1800, 0);
    // Shift-drag adds more faces to the same object; the same face does not count twice.
    s().selectFaces('box-1', [top], true);
    sel = s().directSelection;
    expect(sel?.kind).toBe('face');
    if (sel?.kind !== 'face') return;
    expect(sel.faces?.length).toBe(2);

    s().applyDirectEdit('extrude', 5);
    const st = s();
    expect(st.notice).toEqual({ kind: 'info', text: 'Extruded 2 faces by 5 mm.' });
    // The top and side prisms meet along an edge only, so the added material is 4500 + 4500 mm³.
    expect(st.objects[0].manifold.volume()).toBeCloseTo(27000 + 9000, 0);
    expect(st.objects[0].features?.length).toBe(2);
    expect(st.directSelection).toBeNull();
    expect(st.tool?.kind).toBe('select');
  });

  test('Select Edges picks sharp edges and chamfers them; switching mode clears the pick', () => {
    const s = () => useStore.getState();
    s().startTool({ kind: 'select', mode: 'edges' });
    const all = sharpEdgesForObject(obj, 36).filter((e) => e.convex);
    const onTop = (y: number) =>
      all.find((e) => near(e.a[2], 30, 0.01) && near(e.b[2], 30, 0.01) && near(e.a[1], y, 0.01) && near(e.b[1], y, 0.01))!;
    const front = onTop(-15);
    const back = onTop(15);
    expect(front).toBeDefined();
    expect(back).toBeDefined();
    s().selectEdges('box-1', [front, back]);
    let sel = s().directSelection;
    expect(sel?.kind).toBe('edge');
    if (sel?.kind !== 'edge') return;
    expect(sel.edges.length).toBe(2);
    // Shift-drag adds an edge, and the same edge does not count twice.
    const third = all.find((e) => e !== front && e !== back)!;
    s().selectEdges('box-1', [front, third], true);
    sel = s().directSelection;
    expect(sel?.kind).toBe('edge');
    if (sel?.kind !== 'edge') return;
    expect(sel.edges.length).toBe(3);
    s().setSelectMode('objects');
    expect(s().directSelection).toBeNull();
    expect(s().tool).toEqual({ kind: 'select', mode: 'objects' });

    // Pick the two top edges again and chamfer them from the Select tool.
    s().setSelectMode('edges');
    s().selectEdges('box-1', [front, back]);
    s().applyDirectEdit('chamfer', 2);
    const st = s();
    expect(st.notice).toEqual({ kind: 'info', text: 'Chamfered 2 edges by 2 mm.' });
    expect(st.objects[0].manifold.volume()).toBeLessThan(27000 - 100);
    expect(st.tool?.kind).toBe('select');
  });
});
