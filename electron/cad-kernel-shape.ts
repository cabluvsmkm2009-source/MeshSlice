// Sketch, profile and shape helpers for the exact CAD engine.
import * as rc from 'replicad';
import type { CadOperation } from '../src/core/cad';
import type { Frame3 } from '../src/core/cadPart';
import { sampleEntity, signedArea, sketchProfiles, splineControls, type Pt2, type Sketch, type SketchLoop } from '../src/core/sketch';
import type { Vec3 } from '../src/core/types';
import { getOc } from './cad-kernel-state';
import type { Named, Topo } from './cad-kernel-types';

export const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const tuple = (v: rc.Vector): Vec3 => [v.x, v.y, v.z];

/** Short stable name for a combination of other names. */
export function hash(text: string): string {
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < text.length; i++) h = BigInt.asUintN(64, (h ^ BigInt(text.charCodeAt(i))) * 0x100000001b3n);
  return h.toString(36);
}

/** Look up the number of a face or edge, whatever its direction. -1 when it is not in the list. */
export function indexer(shapes: { wrapped: Topo }[]): (s: Topo) => number {
  const oc = getOc();
  const code = (s: Topo) => oc.ReplicadShapeHasher.HashCode(s as never, 2147483647);
  const buckets = new Map<number, number[]>();
  shapes.forEach((s, i) => {
    const h = code(s.wrapped);
    const list = buckets.get(h);
    if (list) list.push(i);
    else buckets.set(h, [i]);
  });
  return (s) => buckets.get(code(s))?.find((i) => shapes[i].wrapped.IsSame(s as never)) ?? -1;
}

/** Items of an OpenCascade shape list. The list itself is emptied. */
export function listed(list: { Extent(): number; First(): Topo; RemoveFirst(): void }): Topo[] {
  const out: Topo[] = [];
  while (list.Extent() > 0) {
    out.push(rc.downcast(list.First()) as Topo);
    list.RemoveFirst();
  }
  return out;
}

function solidsOf(shape: rc.AnyShape): rc.AnyShape[] {
  return [...rc.iterTopo(shape.wrapped, 'solid')].map((s) => rc.cast(rc.downcast(s)));
}

/** OpenCascade returns one solid inside a compound. Take it out. */
export function unwrap(shape: unknown): rc.AnyShape {
  const s = rc.cast(rc.downcast(shape as never));
  if (!(s instanceof rc.Compound)) return s;
  const solids = solidsOf(s);
  return solids.length === 1 ? solids[0] : s;
}

/** Volume in mm3. The plain OpenCascade measure is up to 1% off on free curves, so this uses the adaptive one. */
export function volumeOf(s: rc.AnyShape): number {
  const oc = getOc();
  const props = new oc.GProp_GProps();
  oc.BRepGProp.VolumePropertiesGK(s.wrapped as never, props, 1e-5, false, true, true, false, false);
  return props.Mass();
}

interface History {
  Modified(s: Topo): never;
  IsDeleted(s: Topo): boolean;
}

/** Carry face names over an operation. Faces nobody claims get a name from the feature itself. */
export function carryNames(id: string, op: unknown, from: Named[], result: rc.AnyShape, extra: [Topo, string][] = []): Named {
  const h = op as History;
  const faces = result.faces;
  const indexOf = indexer(faces);
  const names: string[][] = faces.map(() => []);
  const claim = (face: Topo, list: string[]) => {
    const i = indexOf(face);
    if (i >= 0) for (const n of list) if (!names[i].includes(n)) names[i].push(n);
  };
  for (const src of from) {
    src.shape.faces.forEach((f, i) => {
      const now = listed(h.Modified(f.wrapped));
      if (now.length) for (const g of now) claim(g, src.names[i]);
      else if (!h.IsDeleted(f.wrapped)) claim(f.wrapped, src.names[i]);
    });
  }
  for (const [face, name] of extra) claim(face, [name]);
  names.forEach((n, i) => n.length || n.push(`${id}:x${i}`));
  return { shape: result, names };
}

// ---- Sketches ----

/** Points that should share an x or y do so exactly. The sketch solver leaves differences around 1e-10 mm. */
function aligned(sketch: Sketch): Sketch {
  const points = sketch.points.map((p) => ({ ...p }));
  for (const k of ['x', 'y'] as const) {
    let last = NaN;
    for (const p of [...points].sort((a, b) => a[k] - b[k])) {
      if (!(p[k] - last < 1e-6)) last = Math.round(p[k] * 1e9) / 1e9;
      p[k] = last;
    }
  }
  return { ...sketch, points };
}

const p3 = ([x, y]: Pt2, z = 0): Vec3 => [x, y, z];

function splineEdge(controls: Pt2[]): rc.Edge {
  const oc = getOc();
  // One smooth cubic curve: the joints between two Bezier spans are not poles of their own.
  const spans = (controls.length - 1) / 3;
  const poles = controls.filter((_, i) => i % 3 !== 0 || i === 0 || i === controls.length - 1);
  const P = new oc.NCollection_Array1_gp_Pnt(1, poles.length);
  poles.forEach((p, i) => P.SetValue(i + 1, rc.asPnt(p3(p))));
  const K = new oc.NCollection_Array1_double(1, spans + 1);
  const M = new oc.NCollection_Array1_int(1, spans + 1);
  for (let i = 0; i <= spans; i++) {
    K.SetValue(i + 1, i);
    M.SetValue(i + 1, i === 0 || i === spans ? 4 : 2);
  }
  const curve = new oc.Geom_BSplineCurve(P, K, M, 3, false);
  return rc.cast(new oc.BRepBuilderAPI_MakeEdge(curve as never).Edge()) as rc.Edge;
}

/** The outline as a wire that runs counter-clockwise, or clockwise for a hole. */
function loopWire(sketch: Sketch, loop: SketchLoop, hole = false): rc.Wire {
  const at = (id: string): Pt2 => {
    const p = sketch.points.find((q) => q.id === id)!;
    return [p.x, p.y];
  };
  // Every edge runs along the loop, so the wire has the direction of the loop's points.
  const edges = loop.parts.map(({ entity: e, reversed }) => {
    if (e.kind === 'arc' && e.start === e.end) {
      const [c, s] = [at(e.center), at(e.start)];
      return rc.makeCircle(Math.hypot(s[0] - c[0], s[1] - c[1]), p3(c), [0, 0, 1]);
    }
    let pts =
      e.kind === 'line' ? [at(e.a), at(e.b)] : e.kind === 'arc' ? sampleEntity(sketch, e) : splineControls(e.points.map(at), !!e.closed);
    if (reversed) pts = [...pts].reverse();
    if (e.kind === 'spline') return splineEdge(pts);
    if (e.kind === 'line') return rc.makeLine(p3(pts[0]), p3(pts[1]));
    return rc.makeThreePointArc(p3(pts[0]), p3(pts[pts.length >> 1]), p3(pts[pts.length - 1]));
  });
  const wire = rc.assembleWire(edges);
  const [only] = loop.parts;
  const ccw = (loop.parts.length === 1 && only.entity.kind === 'arc') || signedArea(loop.points) > 0;
  return ccw === hole ? (rc.cast(rc.downcast(wire.wrapped.Reversed())) as rc.Wire) : wire;
}

/** A point on the middle of each sketch line, to find the face that the line made. */
function entityMarks(sketch: Sketch, loops: SketchLoop[]): { name: string; p: Vec3 }[] {
  return loops.flatMap((l) =>
    l.parts.map(({ entity }) => {
      const pts = sampleEntity(sketch, entity);
      const m = pts.length >> 1;
      const p: Pt2 = pts.length === 2 ? [(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2] : pts[m];
      return { name: entity.id, p: p3(p) };
    }),
  );
}

/** Name the faces of a new solid: caps by their plane, sides by the sketch line they came from. */
export function nameFaces(
  id: string,
  shape: rc.AnyShape,
  marks: { name: string; p: Vec3 }[],
  caps: { name: string; o: Vec3; n: Vec3 }[],
): Named {
  const faces = shape.faces;
  const names: string[][] = faces.map(() => []);
  const open = new Set(faces.keys());
  faces.forEach((f, i) => {
    if (f.geomType !== 'PLANE') return;
    const n = tuple(f.normalAt());
    const c = tuple(f.center);
    const cap = caps.find(
      (k) => Math.abs(dot(n, k.n)) > 1 - 1e-7 && Math.abs(dot([c[0] - k.o[0], c[1] - k.o[1], c[2] - k.o[2]], k.n)) < 1e-5,
    );
    if (!cap) return;
    names[i].push(`${id}:${cap.name}`);
    open.delete(i);
  });
  const boxes = faces.map((f) => f.boundingBox.bounds);
  for (const m of marks) {
    const v = rc.makeVertex(m.p);
    for (const i of open) {
      const [lo, hi] = boxes[i];
      if ([0, 1, 2].some((k) => m.p[k] < lo[k] - 0.01 || m.p[k] > hi[k] + 0.01)) continue;
      if (rc.measureDistanceBetween(v, faces[i]) > 1e-4) continue;
      names[i].push(`${id}:${m.name}`);
      open.delete(i);
      break;
    }
  }
  for (const i of open) names[i].push(`${id}:x${i}`);
  return { shape, names };
}

// ---- Solids from sketches (built in the frame of the sketch: x and y in the sketch, z out of it) ----

export function positive(v: number, label: string): number {
  if (!Number.isFinite(v) || v <= 0) throw new Error(`${label} must be greater than zero.`);
  return v;
}

function scaledWire(w: rc.Wire, scale: number, turn: number, z: number): rc.Wire {
  let out = w.clone();
  if (Math.abs(scale - 1) > 1e-9) out = out.scale(scale, [0, 0, 0]);
  if (turn) out = out.rotate(turn, [0, 0, 0], [0, 0, 1]);
  return out.translate([0, 0, z]);
}

function draftSides(solid: rc.AnyShape, height: number, angle: number): rc.AnyShape {
  const oc = getOc();
  const op = new oc.BRepOffsetAPI_DraftAngle(solid.wrapped);
  const up = Math.sign(height);
  const plane = rc.makePln([0, 0, 0], [0, 0, 1]);
  for (const f of solid.faces) {
    if (f.geomType === 'PLANE' && Math.abs(f.normalAt().z) > 0.999) continue;
    op.Add(f.wrapped, rc.asDir([0, 0, up]), (angle * Math.PI) / 180, plane, true);
    if (!op.AddDone()) throw new Error('These sides cannot be tapered. Use lines and circles in the sketch, or no draft.');
  }
  op.Build();
  if (!op.IsDone()) throw new Error('The draft is too large for this height. Use a smaller angle.');
  return rc.cast(op.Shape());
}

export function profileSolid(id: string, raw: Sketch, op: CadOperation, reach: number | null, flip: boolean): Named {
  const sketch = aligned(raw);
  const profiles = sketchProfiles(sketch);
  if (!profiles.length) throw new Error('The sketch has no closed profile. Close the outline first.');
  const loops = profiles.flatMap((p) => [p.outer, ...p.holes]);
  const up = flip ? -1 : 1;
  const start = { name: 'start', o: [0, 0, 0] as Vec3, n: [0, 0, 1] as Vec3 };
  const caps = [start];
  const top = (z: number) => caps.push({ name: 'end', o: [0, 0, z], n: [0, 0, 1] });

  /** Sweep each outline on its own and cut the holes out. */
  const perLoop = (make: (w: rc.Wire) => rc.Shape3D): rc.AnyShape[] =>
    profiles.map((p) => {
      let s = make(loopWire(sketch, p.outer));
      for (const h of p.holes) s = s.cut(make(loopWire(sketch, h)) as never) as rc.Shape3D;
      return s;
    });
  const faces = () =>
    profiles.map((p) =>
      rc.makeFace(
        loopWire(sketch, p.outer),
        p.holes.map((h) => loopWire(sketch, h, true)),
      ),
    );
  const turned = (center: Vec3, dir: Vec3, angle: number) => faces().map((face) => rc.revolution(face, center, dir, angle));

  let solids: rc.AnyShape[];
  if (op.kind === 'extrude') {
    const h = (reach ?? positive(op.height, 'Height')) * up;
    if (Math.abs(op.draftAngle) >= 89) throw new Error('Use a draft angle under 89 degrees.');
    top(h);
    if (reach === null && op.twistDegrees) {
      const inset = Math.abs(h) * Math.tan((op.draftAngle * Math.PI) / 180);
      const half = Math.max(...loops[0].points.map(([x, y]) => Math.max(Math.abs(x), Math.abs(y))));
      const law = op.draftAngle ? ({ profile: 'linear', endFactor: Math.max(0.02, 1 - inset / half) } as rc.ExtrusionProfile) : undefined;
      solids = perLoop((w) => rc.twistExtrude(w, op.twistDegrees, [0, 0, 0], [0, 0, h], law));
    } else {
      solids = faces().map((face) => rc.basicFaceExtrusion(face, new rc.Vector([0, 0, h])));
      if (op.draftAngle && reach === null) solids = solids.map((s) => draftSides(s, h, op.draftAngle));
    }
  } else if (op.kind === 'revolve') {
    const angle = Math.min(360, positive(op.angle, 'The angle'));
    const xs = loops.flatMap((l) => l.points.map((p) => p[0]));
    if (Math.min(...xs) < -1e-6 && Math.max(...xs) > 1e-6) {
      throw new Error('The profile crosses the turn axis (the upright line through zero). Move it to one side.');
    }
    const a = ((angle * Math.PI) / 180) * up;
    caps.push({ name: 'end', o: [0, 0, 0], n: [Math.sin(a), 0, Math.cos(a)] });
    solids = turned([0, 0, 0], [0, 1, 0], angle * up);
  } else if (op.kind === 'loft') {
    const h = positive(op.height, 'Height') * up;
    const levels: [number, number, number][] = [[1, 0, 0]];
    if (op.sections === 3) levels.push([positive(op.midScale, 'The middle scale'), op.twistDegrees / 2, h / 2]);
    levels.push([positive(op.topScale, 'The top scale'), op.twistDegrees, h]);
    top(h);
    solids = perLoop((w) =>
      rc.loft(
        levels.map(([s, t, z]) => scaledWire(w, s, t, z)),
        { ruled: true },
      ),
    );
  } else if (op.path === 'line') {
    const h = positive(op.length, 'Path length') * up;
    top(h);
    solids = faces().map((face) => rc.basicFaceExtrusion(face, new rc.Vector([0, 0, h])));
  } else if (op.path === 'helix') {
    const h = positive(op.length, 'Path length');
    const r = positive(op.radius, 'The radius');
    const pitch = h / Math.min(200, positive(op.turns, 'The number of turns'));
    // The profile stands on the start of the helix: sketch x points away from the axis and y up.
    const spine = rc.makeHelix(pitch, h, r, [0, 0, 0], [0, 0, 1]);
    const place = (w: rc.Wire) => w.rotate(90, [0, 0, 0], [1, 0, 0]).translate([r, 0, 0]);
    solids = perLoop((w) => rc.genericSweep(place(w), spine, { frenet: true }));
    if (flip) solids = solids.map((s) => s.mirror('XY'));
    caps.length = 0;
  } else {
    const r = positive(op.radius, 'The radius');
    const angle = op.path === 'circle' ? 360 : Math.min(360, positive(op.angle, 'The angle'));
    if (Math.max(...loops.flatMap((l) => l.points.map((p) => p[0]))) > r - 1e-6) {
      throw new Error('The profile is wider than the bend. Use a larger radius.');
    }
    solids = turned([r, 0, 0], [0, 1, 0], angle * up);
    caps.push({ name: 'end', o: [r, 0, 0], n: [Math.sin((angle * up * Math.PI) / 180), 0, Math.cos((angle * up * Math.PI) / 180)] });
  }
  const shape = solids.length > 1 ? rc.makeCompound(solids) : solids[0];
  return nameFaces(id, shape, entityMarks(sketch, loops), caps);
}

export function moveTo(named: Named, frame: Frame3): Named {
  const oc = getOc();
  const { o, x, y, n } = frame;
  const t = new oc.gp_Trsf();
  t.SetValues(x[0], y[0], n[0], o[0], x[1], y[1], n[1], o[1], x[2], y[2], n[2], o[2]);
  const shape = rc.cast(rc.downcast(new oc.BRepBuilderAPI_Transform(named.shape.wrapped, t, true, false).Shape()));
  // A moved copy keeps the order of its faces.
  return { shape, names: named.names };
}

export function booleanOp(id: string, mode: 'add' | 'cut' | 'intersect', a: Named, b: Named): Named {
  const oc = getOc();
  const Op = { add: oc.BRepAlgoAPI_Fuse, cut: oc.BRepAlgoAPI_Cut, intersect: oc.BRepAlgoAPI_Common }[mode];
  const op = new Op(a.shape.wrapped, b.shape.wrapped);
  if (!op.IsDone()) throw new Error('The two shapes could not be combined. Move the sketch a little and try again.');
  // Merge flat pieces that lie in one plane, so the solid has no needless seams.
  op.SimplifyResult(true, true, 1e-4);
  return carryNames(id, op, [a, b], unwrap(op.Shape()));
}
