// Settings of the sketch operations (built by the CAD engine), and mesh tools: shell, holes and threads.
import type { Manifold } from 'manifold-3d';
import { getKernel } from './kernel';
import { manifoldFromTriangles } from './stl';
import type { Pt2 } from './sketch';
import type { Vec3 } from './types';
import { hollowManifold, filletManifold, chamferManifold } from './shapeOps';

export type CadOperation =
  | { kind: 'extrude'; height: number; twistDegrees: number; draftAngle: number }
  | { kind: 'revolve'; angle: number }
  | { kind: 'sweep'; path: 'line' | 'arc' | 'circle' | 'helix'; length: number; radius: number; turns: number; angle: number }
  | { kind: 'loft'; height: number; midScale: number; topScale: number; twistDegrees: number; sections: 2 | 3 };

export const CAD_OPERATIONS: { id: CadOperation['kind']; label: string; hint: string }[] = [
  { id: 'extrude', label: 'Extrude', hint: 'Pull the profile straight out of its plane. Draft narrows or widens the end.' },
  { id: 'revolve', label: 'Revolve', hint: 'Turn the profile around the upright line through zero. Draw it on one side of that line.' },
  { id: 'sweep', label: 'Sweep', hint: 'Move the profile along a line, arc, circle or helix path.' },
  { id: 'loft', label: 'Loft', hint: 'Blend two or three scaled copies of the profile.' },
];

export function defaultCadOperation(kind: CadOperation['kind']): CadOperation {
  if (kind === 'extrude') return { kind, height: 20, twistDegrees: 0, draftAngle: 0 };
  if (kind === 'revolve') return { kind, angle: 360 };
  if (kind === 'sweep') return { kind, path: 'line', length: 30, radius: 5, turns: 3, angle: 180 };
  return { kind: 'loft', height: 30, midScale: 0.75, topScale: 0.45, twistDegrees: 0, sections: 3 };
}

function checkHeight(v: number, label = 'Height'): void {
  if (!Number.isFinite(v) || v <= 0) throw new Error(`${label} must be greater than zero.`);
}

interface MeshBuilder {
  tris: number[];
  push: (p: Vec3) => void;
  tri: (a: Vec3, b: Vec3, c: Vec3) => void;
}

function builder(): MeshBuilder {
  const tris: number[] = [];
  return {
    tris,
    push: (p) => tris.push(p[0], p[1], p[2]),
    tri: (a, b, c) => {
      tris.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    },
  };
}

/** Triangles of a 2D region set, as indices into the flattened contour points. */
function capTriangles(contours: Pt2[][]): [number, number, number][] {
  const { triangulate } = getKernel();
  const tris = triangulate(contours, 1e-6);
  return tris.map((t) => [Math.round(t[0]), Math.round(t[1]), Math.round(t[2])] as [number, number, number]);
}

function addCap(mb: MeshBuilder, ring: Vec3[], caps: [number, number, number][], reverse: boolean): void {
  for (const [a, b, c] of caps) {
    if (reverse) mb.tri(ring[a], ring[c], ring[b]);
    else mb.tri(ring[a], ring[b], ring[c]);
  }
}

function solidFromMesh(mb: MeshBuilder, label: string): Manifold {
  const first = manifoldFromTriangles(new Float32Array(mb.tris));
  if (first && first.status() === 'NoError' && !first.isEmpty() && first.volume() > 0) return first;
  // If the winding is the other way round, flip every triangle and try again.
  const flipped = new Float32Array(mb.tris.length);
  for (let i = 0; i + 8 < mb.tris.length; i += 9) {
    flipped[i] = mb.tris[i];
    flipped[i + 1] = mb.tris[i + 1];
    flipped[i + 2] = mb.tris[i + 2];
    flipped[i + 3] = mb.tris[i + 6];
    flipped[i + 4] = mb.tris[i + 7];
    flipped[i + 5] = mb.tris[i + 8];
    flipped[i + 6] = mb.tris[i + 3];
    flipped[i + 7] = mb.tris[i + 4];
    flipped[i + 8] = mb.tris[i + 5];
  }
  const second = manifoldFromTriangles(flipped);
  if (second && second.status() === 'NoError' && !second.isEmpty() && second.volume() > 0) return second;
  throw new Error(`${label} could not build a closed solid. Check the profile and settings.`);
}

interface Frame {
  pos: Vec3;
  side: Vec3;
  binormal: Vec3;
  tangent: Vec3;
}

const norm = (v: Vec3): Vec3 => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 1];
};
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function ringAt(frame: Frame, flat: Pt2[]): Vec3[] {
  return flat.map(([u, v]) => [
    frame.pos[0] + u * frame.side[0] + v * frame.binormal[0],
    frame.pos[1] + u * frame.side[1] + v * frame.binormal[1],
    frame.pos[2] + u * frame.side[2] + v * frame.binormal[2],
  ]);
}

/** Frames along a helix around the Z axis. */
function helixFrames(length: number, radius: number, turns: number): Frame[] {
  const count = Math.max(24, Math.ceil(turns * 48));
  const pitch = length / turns;
  return Array.from({ length: count + 1 }, (_, i) => {
    const u = i / count;
    const phi = u * turns * Math.PI * 2;
    const side: Vec3 = [Math.cos(phi), Math.sin(phi), 0];
    const tangent = norm([-radius * Math.sin(phi), radius * Math.cos(phi), pitch / (Math.PI * 2)]);
    return { pos: [radius * side[0], radius * side[1], length * u], side, binormal: norm(cross(tangent, side)), tangent };
  });
}

/**
 * Shell a solid. Closed keeps a wall all around. Open top removes the top wall, like a cup.
 * The wall has the same thickness on all sides.
 */
export function shellManifold(solid: Manifold, wall: number, openTop = false): Manifold {
  if (!openTop) return hollowManifold(solid, wall);
  if (!Number.isFinite(wall) || wall <= 0) throw new Error('Wall thickness must be greater than zero.');
  const bb = solid.boundingBox();
  const minSide = Math.min(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]);
  if (wall * 2 >= minSide) throw new Error('The wall is too thick for this object. Use a smaller wall.');
  const { Manifold } = getKernel();
  try {
    const inner = solid.minkowskiDifference(Manifold.sphere(wall, 24));
    if (inner.isEmpty()) throw new Error('The wall is too thick for this object. Use a smaller wall.');
    // Add a copy of the cavity moved up through the top face, so the top wall is removed.
    const opening = inner.translate([0, 0, wall + Math.max(1, wall * 0.5)]);
    const cavity = inner.add(opening);
    const shell = solid.subtract(cavity);
    if (shell.isEmpty() || shell.volume() >= solid.volume() - 1e-7) {
      throw new Error('The open shell failed on this object. Try a smaller wall.');
    }
    return shell;
  } catch (err) {
    if (err instanceof Error && /too thick|open shell failed/.test(err.message)) throw err;
    throw new Error('Open shell failed on this object. Try a smaller wall.');
  }
}

/** A round hole cut into a solid from a point on its surface along the inward direction. */
export function holeManifold(
  solid: Manifold,
  point: Vec3,
  outwardNormal: Vec3,
  diameter: number,
  depth: number,
  through = false,
): Manifold {
  if (!Number.isFinite(diameter) || diameter <= 0.2) throw new Error('Enter a hole diameter greater than 0.2 mm.');
  if (!through && (!Number.isFinite(depth) || depth <= 0)) throw new Error('Enter a hole depth greater than zero, or pick Through.');
  const n = norm(outwardNormal);
  const { Manifold } = getKernel();
  const bb = solid.boundingBox();
  const diag = Math.hypot(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]);
  const len = through ? diag + 10 : depth + 1;
  const radius = diameter / 2;
  // Build a cylinder along Z, then turn +Z to the outward normal and move its centre along the surface normal.
  const center: Vec3 = through
    ? [point[0] - n[0] * (diag / 2 + 1), point[1] - n[1] * (diag / 2 + 1), point[2] - n[2] * (diag / 2 + 1)]
    : [point[0] + (n[0] * (1 - len)) / 2, point[1] + (n[1] * (1 - len)) / 2, point[2] + (n[2] * (1 - len)) / 2];
  const cyl = Manifold.cylinder(len, radius, radius, Math.max(24, Math.min(96, Math.ceil(diameter * 4))), true);
  const q = quaternionFromTo([0, 0, 1], n);
  const m = rotationMatrix(q);
  const placed = cyl.transform(m).translate(center);
  const res = solid.subtract(placed);
  if (res.isEmpty() || res.volume() >= solid.volume() - 1e-7) {
    throw new Error('The hole did not cut the model. Move the hole point inside a face or use a larger size.');
  }
  return res;
}

/** Minimal unit quaternion helpers so the core does not depend on three.js. */
type Quat = [number, number, number, number];
function quaternionFromTo(a: Vec3, b: Vec3): Quat {
  const u = norm(a);
  const v = norm(b);
  const d = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  if (d > 0.999999) return [0, 0, 0, 1];
  if (d < -0.999999) {
    const axis = Math.abs(u[0]) < 0.9 ? norm(cross(u, [1, 0, 0])) : norm(cross(u, [0, 1, 0]));
    return [axis[0], axis[1], axis[2], 0];
  }
  const c = cross(u, v);
  const q: Quat = [c[0], c[1], c[2], 1 + d];
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

/**
 * Column-major 4x4 rotation matrix for the kernel. Maps +Z to the quaternion's +Z direction.
 */
export function rotationMatrix(
  q: Quat,
): [number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number] {
  const [x, y, z, w] = q;
  const xx = x * x,
    yy = y * y,
    zz = z * z;
  const xy = x * y,
    xz = x * z,
    yz = y * z;
  const wx = w * x,
    wy = w * y,
    wz = w * z;
  return [
    1 - 2 * (yy + zz),
    2 * (xy + wz),
    2 * (xz - wy),
    0,
    2 * (xy - wz),
    1 - 2 * (xx + zz),
    2 * (yz + wx),
    0,
    2 * (xz + wy),
    2 * (yz - wx),
    1 - 2 * (xx + yy),
    0,
    0,
    0,
    0,
    1,
  ];
}

/** A helical thread ridge as a swept triangle profile. */
export function threadRidge(majorDiameter: number, pitch: number, length: number, depth: number): Manifold {
  checkHeight(majorDiameter, 'Thread diameter');
  checkHeight(pitch, 'Thread pitch');
  checkHeight(length, 'Thread length');
  if (!Number.isFinite(depth) || depth <= 0 || depth >= majorDiameter * 0.45) {
    throw new Error('Thread depth must be greater than zero and under 45% of the diameter.');
  }
  const turns = length / pitch;
  if (turns > 200) throw new Error('Too many thread turns. Use a larger pitch or a shorter thread.');
  const rh = majorDiameter / 2 + depth / 2;
  const frames = helixFrames(length, rh, turns);
  // Triangle profile in the radial (u) and side (v) plane of the helix.
  const profile: Pt2[] = [
    [-depth / 2, -pitch * 0.38],
    [depth / 2, 0],
    [-depth / 2, pitch * 0.38],
  ];
  const mb = builder();
  const rings = frames.map((f) => ringAt(f, profile));
  // Connect ring pairs with quads and close both ends with the profile triangle.
  for (let i = 0; i < rings.length - 1; i++) {
    for (let j = 0; j < 3; j++) {
      const k = (j + 1) % 3;
      const a = rings[i][j];
      const b = rings[i][k];
      const c = rings[i + 1][k];
      const d = rings[i + 1][j];
      mb.tri(a, b, c);
      mb.tri(a, c, d);
    }
  }
  const caps = capTriangles([profile]);
  addCap(mb, rings[0], caps, true);
  addCap(mb, rings[rings.length - 1], caps, false);
  return solidFromMesh(mb, 'Thread');
}

/**
 * Build a threaded part. External makes a threaded rod; internal makes a threaded ring (nut).
 * The profile is a simple triangular thread form, not a certifying thread standard.
 */
export function threadedPart(opts: {
  diameter: number;
  pitch: number;
  length: number;
  depth?: number;
  internal: boolean;
  wall?: number;
}): Manifold {
  checkHeight(opts.diameter, 'Major diameter');
  checkHeight(opts.pitch, 'Pitch');
  checkHeight(opts.length, 'Length');
  const depth =
    Number.isFinite(opts.depth) && (opts.depth ?? 0) > 0 ? (opts.depth as number) : Math.min(opts.pitch * 0.6, opts.diameter * 0.12);
  const { Manifold } = getKernel();
  const segs = Math.max(32, Math.min(128, Math.ceil(opts.diameter * 6)));
  if (!opts.internal) {
    const coreR = Math.max(0.2, opts.diameter / 2 - depth * 0.55);
    const core = Manifold.cylinder(opts.length, coreR, coreR, segs, false);
    const ridge = threadRidge(opts.diameter - depth * 2, opts.pitch, opts.length, depth).translate([0, 0, opts.pitch * 0.38]);
    const rod = core.add(ridge).intersect(Manifold.cylinder(opts.length, opts.diameter / 2 + 1, opts.diameter / 2 + 1, segs, false));
    if (rod.isEmpty()) throw new Error('The threaded rod is empty. Check the diameter, pitch and depth.');
    return rod;
  }
  const wall = Number.isFinite(opts.wall) && (opts.wall ?? 0) > 0 ? (opts.wall as number) : Math.max(2, opts.diameter * 0.25);
  const outer = opts.diameter / 2 + wall;
  const holeR = Math.max(0.3, opts.diameter / 2 - depth * 0.55);
  const blank = Manifold.cylinder(opts.length, outer, outer, segs, false);
  const hole = Manifold.cylinder(opts.length + 2, holeR, holeR, segs, false).translate([0, 0, -1]);
  // The ridge starts at the hole wall and cuts outward by its depth.
  const ridge = threadRidge(2 * holeR, opts.pitch, opts.length, depth).translate([0, 0, opts.pitch * 0.38]);
  const ring = blank.subtract(hole).subtract(ridge);
  if (ring.isEmpty()) throw new Error('The threaded ring is empty. Check the diameter, pitch and wall.');
  return ring;
}

/** Round or bevel an amount helper re-exported for CAD UI. */
export { filletManifold, chamferManifold };
