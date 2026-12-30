// The exact CAD engine: OpenCascade (WebAssembly) driven through replicad. Curves stay true curves here;
// triangles are only made for the 3D view and the slicer. It runs in a worker thread (cad-worker.ts).
import * as rc from 'replicad';
import {
  faceFrame,
  MAX_COPIES,
  planeFrame,
  resolvePick,
  type CadFeature,
  type EdgeRef,
  type FaceRef,
  type FeatureOf,
  type Frame3,
  type PartEdge,
  type PartFace,
  type PartMesh,
  type SolidMode,
} from '../src/core/cadPart';
import type { CadOperation } from '../src/core/cad';
import { sampleEntity, signedArea, sketchProfiles, splineControls, type Pt2, type Sketch, type SketchLoop } from '../src/core/sketch';
import type { Vec3 } from '../src/core/types';
import type { CadExportItem } from '../src/shared/api';

type Oc = ReturnType<typeof rc.getOC>;
type Topo = rc.AnyShape['wrapped'];

/** What a step took away or added, so a pattern can do it again. */
interface Tool {
  mode: SolidMode;
  named: Named;
}

/** A shape and the names of its faces, in face order. A merged face has several names. */
interface Named {
  shape: rc.AnyShape;
  names: string[][];
}

/** A feature that could not be built. The history list marks it. */
export class FeatureError extends Error {
  constructor(
    message: string,
    public featureId: string,
  ) {
    super(message);
  }
}

const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const tuple = (v: rc.Vector): Vec3 => [v.x, v.y, v.z];

/** Short stable name for a combination of other names. */
function hash(text: string): string {
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < text.length; i++) h = BigInt.asUintN(64, (h ^ BigInt(text.charCodeAt(i))) * 0x100000001b3n);
  return h.toString(36);
}

let oc: Oc;
export function startKernel(instance: Oc): void {
  oc = instance;
  rc.setOC(instance);
}

/** Look up the number of a face or edge, whatever its direction. -1 when it is not in the list. */
function indexer(shapes: { wrapped: Topo }[]): (s: Topo) => number {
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
function listed(list: { Extent(): number; First(): Topo; RemoveFirst(): void }): Topo[] {
  const out: Topo[] = [];
  while (list.Extent() > 0) {
    out.push(rc.downcast(list.First()) as Topo);
    list.RemoveFirst();
  }
  return out;
}

/** OpenCascade returns one solid inside a compound. Take it out. */
function unwrap(shape: unknown): rc.AnyShape {
  const s = rc.cast(rc.downcast(shape as never));
  if (!(s instanceof rc.Compound)) return s;
  const solids = solidsOf(s);
  return solids.length === 1 ? solids[0] : s;
}

/** Volume in mm3. The plain OpenCascade measure is up to 1% off on free curves, so this uses the adaptive one. */
function volumeOf(s: rc.AnyShape): number {
  const props = new oc.GProp_GProps();
  oc.BRepGProp.VolumePropertiesGK(s.wrapped as never, props, 1e-5, false, true, true, false, false);
  return props.Mass();
}

interface History {
  Modified(s: Topo): never;
  IsDeleted(s: Topo): boolean;
}

/** Carry face names over an operation. Faces nobody claims get a name from the feature itself. */
function carryNames(id: string, op: unknown, from: Named[], result: rc.AnyShape, extra: [Topo, string][] = []): Named {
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
function nameFaces(id: string, shape: rc.AnyShape, marks: { name: string; p: Vec3 }[], caps: { name: string; o: Vec3; n: Vec3 }[]): Named {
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

function positive(v: number, label: string): number {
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

function profileSolid(id: string, raw: Sketch, op: CadOperation, reach: number | null, flip: boolean): Named {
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

function moveTo(named: Named, frame: Frame3): Named {
  const { o, x, y, n } = frame;
  const t = new oc.gp_Trsf();
  t.SetValues(x[0], y[0], n[0], o[0], x[1], y[1], n[1], o[1], x[2], y[2], n[2], o[2]);
  const shape = rc.cast(rc.downcast(new oc.BRepBuilderAPI_Transform(named.shape.wrapped, t, true, false).Shape()));
  // A moved copy keeps the order of its faces.
  return { shape, names: named.names };
}

function booleanOp(id: string, mode: 'add' | 'cut' | 'intersect', a: Named, b: Named): Named {
  const Op = { add: oc.BRepAlgoAPI_Fuse, cut: oc.BRepAlgoAPI_Cut, intersect: oc.BRepAlgoAPI_Common }[mode];
  const op = new Op(a.shape.wrapped, b.shape.wrapped);
  if (!op.IsDone()) throw new Error('The two shapes could not be combined. Move the sketch a little and try again.');
  // Merge flat pieces that lie in one plane, so the solid has no needless seams.
  op.SimplifyResult(true, true, 1e-4);
  return carryNames(id, op, [a, b], unwrap(op.Shape()));
}

// ---- Faces and edges of a part ----

const lexical = (a: Vec3, b: Vec3) => {
  for (let k = 0; k < 3; k++) if (Math.abs(a[k] - b[k]) > 1e-4) return a[k] - b[k];
  return 0;
};

/** Number the items that share a name, in the order of their position. */
function numbered<T extends { at: Vec3 }>(items: T[], key: (t: T) => string): (T & { i: number; n: number })[] {
  const groups = new Map<string, T[]>();
  for (const t of items) groups.set(key(t), [...(groups.get(key(t)) ?? []), t]);
  for (const g of groups.values()) g.sort((a, b) => lexical(a.at, b.at));
  return items.map((t) => {
    const g = groups.get(key(t))!;
    return { ...t, i: g.indexOf(t), n: g.length };
  });
}

function partFaces(part: Named): (PartFace & { shape: rc.Face; names: string[] })[] {
  return numbered(
    part.shape.faces.map((f, k) => {
      const at = tuple(f.center);
      const type = f.geomType;
      return {
        face: part.names[k][0],
        names: part.names[k],
        shape: f,
        at,
        type,
        ...(type === 'PLANE' ? { frame: faceFrame(at, tuple(f.normalAt())) } : {}),
        ...(type === 'CYLINDRE' ? { radius: new oc.BRepAdaptor_Surface(f.wrapped as never, true).Cylinder().Radius() } : {}),
      };
    }),
    (f) => f.face,
  );
}

function partEdges(part: Named): (PartEdge & { shape: rc.Edge; sides: [string[], string[]] })[] {
  const edges = part.shape.edges;
  const indexOf = indexer(edges);
  const sides: number[][] = edges.map(() => []);
  part.shape.faces.forEach((f, k) => {
    for (const e of f.edges) sides[indexOf(e.wrapped)].push(k);
  });
  const found = edges.flatMap((e, k) => {
    // A seam inside one round face is not an edge that people see.
    const [f, g] = sides[k];
    if (sides[k].length !== 2 || f === g || oc.BRep_Tool.Degenerated(e.wrapped)) return [];
    const steps = e.geomType === 'LINE' ? 1 : 24;
    const line = Array.from({ length: steps + 1 }, (_, i) => tuple(e.pointAt(i / steps)));
    const at: Vec3 = steps === 1 ? (line[0].map((v, i) => (v + line[1][i]) / 2) as Vec3) : line[steps / 2];
    const [a, b] = [part.names[f], part.names[g]].sort((p, q) => (p[0] < q[0] ? -1 : 1));
    return [{ a: a[0], b: b[0], at, line, shape: e, sides: [a, b] as [string[], string[]] }];
  });
  return numbered(found, (e) => `${e.a}|${e.b}`);
}

function findFace(part: Named, ref: FaceRef) {
  // A face can carry more names after a merge, so any of them counts.
  const f = resolvePick(ref, renumber(partFaces(part).filter((x) => x.names.includes(ref.face))));
  if (!f) throw new Error('The face this step was placed on no longer exists. Pick a face again.');
  return f;
}

function renumber<T extends { at: Vec3 }>(items: T[]): (T & { i: number; n: number })[] {
  return numbered(items, () => '');
}

function findEdges(part: Named, refs: EdgeRef[]) {
  const all = partEdges(part);
  return refs.map((ref) => {
    const match = all.filter(({ sides: [p, q] }) => (p.includes(ref.a) && q.includes(ref.b)) || (p.includes(ref.b) && q.includes(ref.a)));
    const e = resolvePick(ref, renumber(match));
    if (!e) throw new Error('An edge of this step no longer exists. Pick the edges again.');
    return e;
  });
}

// ---- Features ----

function planeOf(part: Named | null, f: FeatureOf<'solid'>): Frame3 {
  if ('base' in f.plane) return planeFrame(f.plane.base, f.plane.offset);
  if (!part) throw new Error('The first step needs a main plane.');
  const face = findFace(part, f.plane.on);
  if (!face.frame) throw new Error('A sketch needs a flat face.');
  return face.frame;
}

function sizeOf(shape: rc.AnyShape): number {
  const [lo, hi] = shape.boundingBox.bounds;
  return dist(lo as Vec3, hi as Vec3);
}

function solidFeature(part: Named | null, f: FeatureOf<'solid'>, keep: (t: Tool) => void): Named {
  if (!part && f.mode !== 'add') throw new Error('The first step must add material.');
  const frame = planeOf(part, f);
  // On a face, new material grows outward and a cut goes inward.
  const inward = 'on' in f.plane && f.mode !== 'add';
  const flip = !!f.flip !== inward;
  let reach: number | null = null;
  if (f.through && part && f.mode !== 'add' && f.op.kind === 'extrude') {
    reach = sizeOf(part.shape) + dist(frame.o, part.shape.boundingBox.center as Vec3) + 1;
  }
  const tool = moveTo(profileSolid(f.id, f.sketch, f.op, reach, flip), frame);
  keep({ mode: f.mode, named: tool });
  if (!part) return tool;
  const out = booleanOp(f.id, f.mode, part, tool);
  const [before, after] = [volumeOf(part.shape), volumeOf(out.shape)];
  if (!(after > 1e-6)) throw new Error('This step removes the whole part.');
  if (Math.abs(before - after) < 1e-6) throw new Error('This step does not touch the part. Move the sketch or turn the direction around.');
  return out;
}

function holeFeature(part: Named, f: FeatureOf<'hole'>, keep: (t: Tool) => void): Named {
  const face = findFace(part, f.face);
  if (!face.frame) throw new Error('A hole needs a flat face.');
  if (!f.points.length) throw new Error('Add at least one hole position.');
  const r = positive(f.diameter, 'The hole diameter') / 2;
  const depth = f.through ? sizeOf(part.shape) + 1 : positive(f.depth, 'The hole depth');
  const profile: Pt2[] = [[0, 0]];
  if (f.head === 'plain') profile.push([r, 0]);
  else {
    const R = f.headDiameter / 2;
    if (!(R > r)) throw new Error('The head must be wider than the hole.');
    // A countersink is a 90 degree cone, for standard flat screws.
    const d = f.head === 'countersink' ? R - r : positive(f.headDepth, 'The head depth');
    if (d >= depth) throw new Error('The hole must be deeper than its head.');
    profile.push([R, 0], ...(f.head === 'countersink' ? [] : [[R, -d] as Pt2]), [r, -d]);
  }
  profile.push([r, -depth], [0, -depth]);
  const edges = profile.map((p, i) => {
    const q = profile[(i + 1) % profile.length];
    return rc.makeLine([p[0], 0, p[1]], [q[0], 0, q[1]]);
  });
  const single = rc.revolution(rc.makeFace(rc.assembleWire(edges)), [0, 0, 0], [0, 0, 1], 360);
  const tools = f.points.map(([u, v], k): Named => {
    const marks = profile.slice(0, -1).map((p, i) => {
      const q = profile[i + 1];
      return { name: `${k}w${profile.length - i}`, p: [(p[0] + q[0]) / 2 + u, v, (p[1] + q[1]) / 2] as Vec3 };
    });
    return nameFaces(f.id, single.clone().translate([u, v, 0]), marks, []);
  });
  const tool: Named =
    tools.length === 1 ? tools[0] : { shape: rc.makeCompound(tools.map((t) => t.shape)), names: tools.flatMap((t) => t.names) };
  const placed = moveTo(tool, face.frame);
  keep({ mode: 'cut', named: placed });
  const out = booleanOp(f.id, 'cut', part, placed);
  if (Math.abs(volumeOf(part.shape) - volumeOf(out.shape)) < 1e-6) throw new Error('The hole is not on the part. Change its position.');
  return out;
}

function edgeFeature(part: Named, f: FeatureOf<'round' | 'bevel'>): Named {
  positive(f.size, f.kind === 'round' ? 'The radius' : 'The size');
  if (!f.edges.length) throw new Error('Pick at least one edge.');
  const picked = findEdges(part, f.edges);
  const tooBig = `${f.size} mm does not fit on ${picked.length > 1 ? 'these edges' : 'this edge'}. Use a smaller ${f.kind === 'round' ? 'radius' : 'size'}.`;
  const op =
    f.kind === 'round' ? new oc.BRepFilletAPI_MakeFillet(part.shape.wrapped) : new oc.BRepFilletAPI_MakeChamfer(part.shape.wrapped);
  try {
    for (const e of picked) if (op.Contour(e.shape.wrapped) === 0) op.Add(f.size, e.shape.wrapped);
    op.Build();
  } catch {
    throw new Error(tooBig);
  }
  if (!op.IsDone()) throw new Error(tooBig);
  const result = unwrap(op.Shape());
  const extra = partEdges(part).flatMap((e) =>
    listed(op.Generated(e.shape.wrapped)).map((face): [Topo, string] => [face, `${f.id}:${hash(`${e.a}|${e.b}|${e.i}`)}`]),
  );
  if (!new oc.BRepCheck_Analyzer(result.wrapped).IsValid() || !(volumeOf(result) > 1e-6)) throw new Error(tooBig);
  return carryNames(f.id, op, [part], result, extra);
}

function shellFeature(part: Named, f: FeatureOf<'shell'>): Named {
  positive(f.wall, 'The wall');
  const fail = 'The wall is too thick for this part. Use a thinner wall.';
  const inner = (op: { Generated(s: Topo): never }) =>
    part.shape.faces.flatMap((face, k) =>
      listed(op.Generated(face.wrapped)).map((g): [Topo, string] => [g, `${f.id}:${hash(part.names[k][0])}`]),
    );
  try {
    if (!f.open.length) {
      const op = new oc.BRepOffsetAPI_MakeOffsetShape();
      op.PerformByJoin(
        part.shape.wrapped,
        -f.wall,
        1e-3,
        oc.BRepOffset_Mode.BRepOffset_Skin,
        false,
        false,
        oc.GeomAbs_JoinType.GeomAbs_Intersection,
      );
      const core = rc.cast(rc.downcast(op.Shape()));
      const solid = core instanceof rc.Shell ? rc.makeSolid([core]) : core;
      if (!(volumeOf(solid) > 1e-6) || volumeOf(solid) >= volumeOf(part.shape)) throw new Error(fail);
      return booleanOp(
        f.id,
        'cut',
        part,
        carryNames(
          f.id,
          { Modified: () => new oc.NCollection_List_TopoDS_Shape(), IsDeleted: () => true },
          [part],
          solid,
          inner(op as never),
        ),
      );
    }
    const list = new oc.NCollection_List_TopoDS_Shape();
    for (const ref of f.open) list.Append(findFace(part, ref).shape.wrapped as never);
    const op = new oc.BRepOffsetAPI_MakeThickSolid();
    op.MakeThickSolidByJoin(
      part.shape.wrapped,
      list,
      -f.wall,
      1e-3,
      oc.BRepOffset_Mode.BRepOffset_Skin,
      false,
      false,
      oc.GeomAbs_JoinType.GeomAbs_Intersection,
    );
    op.Build();
    const result = unwrap(op.Shape());
    if (!(volumeOf(result) > 1e-6) || volumeOf(result) >= volumeOf(part.shape) - 1e-6) throw new Error(fail);
    return carryNames(f.id, op, [part], result, inner(op as never));
  } catch (e) {
    throw e instanceof Error && /no longer exists/.test(e.message) ? e : new Error(fail);
  }
}

/** Axis, radius and ends of a round face. */
function roundFace(face: rc.Face) {
  const surface = new oc.BRepAdaptor_Surface(face.wrapped as never, true);
  const cylinder = surface.Cylinder();
  const axis = cylinder.Axis();
  const [dir, at] = [axis.Direction(), axis.Location()];
  const n: Vec3 = [dir.X(), dir.Y(), dir.Z()];
  const along = (v: number): Vec3 => [at.X() + n[0] * v, at.Y() + n[1] * v, at.Z() + n[2] * v];
  const [from, to] = [surface.FirstVParameter(), surface.LastVParameter()];
  const turn = surface.LastUParameter() - surface.FirstUParameter();
  const middle = along((from + to) / 2);
  // The middle of a full round face lies on its axis, so use a point on the face.
  const p = tuple(face.pointOnSurface(0.25, 0.5));
  const away = p.map((v, k) => v - middle[k]) as Vec3;
  return { n, along, from, to, turn, radius: cylinder.Radius(), inside: dot(tuple(face.normalAt(p)), away) < 0 };
}

function threadFeature(part: Named, f: FeatureOf<'thread'>, keep: (t: Tool) => void): Named {
  const { shape: face } = findFace(part, f.face);
  if (face.geomType !== 'CYLINDRE') throw new Error('A thread needs a round face: the outside of a rod or the inside of a hole.');
  const pitch = positive(f.pitch, 'The pitch');
  const depth = positive(f.depth, 'The thread depth');
  const { n, along, from, to, turn, radius: r, inside } = roundFace(face);
  if (turn < Math.PI * 2 - 1e-3) throw new Error('A thread needs a face that goes all the way round.');
  if (to - from < pitch) throw new Error('This face is shorter than one turn. Use a smaller pitch.');
  if ((to - from) / pitch > 100) throw new Error('This thread has more than 100 turns. Use a larger pitch.');
  if (!inside && depth > r * 0.6) throw new Error('The thread is too deep for this rod.');
  // 60 degree sides, as on metric screws, with a flat bottom. The groove is a little narrower than one turn.
  const wide = pitch * 0.44;
  const flat = wide - depth * Math.tan(Math.PI / 6);
  if (flat < pitch * 0.03) throw new Error(`This thread is too deep for its pitch. Use at most ${(pitch * 0.7).toFixed(2)} mm.`);
  const out = inside ? 1 : -1;
  const over = Math.min(0.2, depth * 0.3);
  const slope = (wide - flat) / depth;
  const side = faceFrame([0, 0, 0], n);
  const solid = rc.cast(part.shape.wrapped);
  /** True when there is material just past an end of the face, so the thread has to stop before it. */
  const blocked = (v: number) =>
    [0, 1, 2, 3].some((q) => {
      const a = (q * Math.PI) / 2 + 0.3;
      const reach = r + (out * depth) / 2;
      const p = along(v).map((c, k) => c + reach * (Math.cos(a) * side.x[k] + Math.sin(a) * side.y[k])) as Vec3;
      return rc.measureDistanceBetween(rc.makeVertex(p), solid) < 1e-6;
    });
  const low = blocked(from - 0.05) ? from + wide + 0.05 : from - pitch;
  const high = blocked(to + 0.05) ? to - wide - 0.05 : to + pitch;
  if (high - low < pitch) throw new Error('This face is too short for a thread.');
  const profile: Pt2[] = [
    [-over * out, -wide - slope * over],
    [depth * out, -flat],
    [depth * out, flat],
    [-over * out, wide + slope * over],
  ];
  const wire = rc.assembleWire(
    profile.map((p, i) => {
      const q = profile[(i + 1) % profile.length];
      return rc.makeLine([r + p[0], 0, p[1]], [r + q[0], 0, q[1]]);
    }),
  );
  // One piece of the path for each turn. With a single long piece OpenCascade often cuts wrongly.
  const turns = (high - low) / pitch;
  const path = Array.from({ length: Math.ceil(turns - 1e-6) }, (_, k) =>
    rc.makeHelix(pitch, pitch * Math.min(1, turns - k), r, [0, 0, 0], [0, 0, 1], f.left).translate([0, 0, k * pitch]),
  );
  const groove = rc.genericSweep(wire, rc.assembleWire(path), { frenet: true });
  const expected = depth * (wide + flat) * 2 * Math.PI * (r + (out * depth) / 2) * ((Math.min(high, to) - Math.max(low, from)) / pitch);
  // A groove that starts on the seam of the round face can fail, so try other places around it.
  for (const start of [37, 111, 200]) {
    const tool = moveTo(nameFaces(f.id, groove.clone().rotate(start, [0, 0, 0], [0, 0, 1]), [], []), { ...side, o: along(low) });
    const done = booleanOp(f.id, 'cut', part, tool);
    const removed = volumeOf(part.shape) - volumeOf(done.shape);
    if (Math.abs(removed / expected - 1) > 0.2 || !new oc.BRepCheck_Analyzer(done.shape.wrapped as never).IsValid()) continue;
    keep({ mode: 'cut', named: tool });
    return done;
  }
  throw new Error('This thread could not be cut. Change the pitch or the depth a little.');
}

function patternFeature(part: Named, f: FeatureOf<'pattern'>, tools: Map<string, Tool>): Named {
  const tool = tools.get(f.source);
  if (!tool) throw new Error('The step this pattern repeats is turned off, deleted or cannot be repeated.');
  if (!Number.isInteger(f.count) || f.count < 2 || f.count > MAX_COPIES) throw new Error(`Use 2 to ${MAX_COPIES} copies.`);
  const axis: Vec3 = [f.axis === 'X' ? 1 : 0, f.axis === 'Y' ? 1 : 0, f.axis === 'Z' ? 1 : 0];
  if (f.how === 'row' && !(Math.abs(f.spacing) > 1e-6)) throw new Error('The distance must not be zero.');
  if (f.how === 'circle' && !(Math.abs(f.angle) > 1e-6)) throw new Error('The angle must not be zero.');
  const full = Math.abs(Math.abs(f.angle) - 360) < 1e-9;
  const step = f.how === 'row' ? f.spacing : f.angle / (full ? f.count : f.count - 1);
  let out = part;
  for (let k = 1; k < f.count; k++) {
    const t = new oc.gp_Trsf();
    if (f.how === 'row') t.SetTranslation(new oc.gp_Vec(axis[0] * step * k, axis[1] * step * k, axis[2] * step * k));
    else t.SetRotation(new oc.gp_Ax1(rc.asPnt(f.center), rc.asDir(axis)), (step * k * Math.PI) / 180);
    const shape = rc.cast(rc.downcast(new oc.BRepBuilderAPI_Transform(tool.named.shape.wrapped, t, true, false).Shape()));
    out = booleanOp(f.id, tool.mode, out, { shape, names: tool.named.names.map((list) => list.map((n) => `${f.id}:${k}/${n}`)) });
  }
  const [before, after] = [volumeOf(part.shape), volumeOf(out.shape)];
  if (!(after > 1e-6)) throw new Error('This pattern removes the whole part.');
  if (Math.abs(before - after) < 1e-6) throw new Error('The copies do not touch the part. Change the direction or the distance.');
  return out;
}

function combineFeature(part: Named, f: FeatureOf<'combine'>, keep: (t: Tool) => void): Named {
  const other = runSteps(f.features, []).part;
  const m = f.matrix;
  const t = new oc.gp_Trsf();
  t.SetValues(m[0], m[4], m[8], m[12], m[1], m[5], m[9], m[13], m[2], m[6], m[10], m[14]);
  const shape = rc.cast(rc.downcast(new oc.BRepBuilderAPI_Transform(other.shape.wrapped, t, true, false).Shape()));
  // Both parts can have steps with the same id.
  const tool: Named = { shape, names: other.names.map((list) => list.map((n) => `${f.id}/${n}`)) };
  if (f.mode !== 'intersect') keep({ mode: f.mode, named: tool });
  const out = booleanOp(f.id, f.mode, part, tool);
  const [before, after] = [volumeOf(part.shape), volumeOf(out.shape)];
  if (!(after > 1e-6)) throw new Error('Nothing is left of the part after this step.');
  if (f.mode !== 'intersect' && Math.abs(before - after) < 1e-6) throw new Error('The two parts do not touch.');
  if (f.mode === 'add' && solidsOf(out.shape).length > solidsOf(part.shape).length) {
    throw new Error('The two parts do not touch, so they cannot be joined. Move one until they overlap.');
  }
  return out;
}

function importFeature(f: FeatureOf<'import'>): Named {
  const shape = rc.deserializeShape(f.brep);
  return { shape, names: shape.faces.map((_, i) => [`${f.id}:${i}`]) };
}

interface Built {
  key: string;
  part: Named;
  tool?: Tool;
}

/** Results of the last build, so a change late in the history does not rebuild the start. */
let cache: Built[] = [];

function runSteps(features: CadFeature[], known: Built[]): { part: Named; steps: Built[] } {
  let part: Named | null = null;
  const steps: Built[] = [];
  const tools = new Map<string, Tool>();
  let fresh = false;
  for (const f of features) {
    if (f.off) continue;
    const key = JSON.stringify(f);
    const old = known[steps.length];
    let tool: Tool | undefined;
    if (!fresh && old?.key === key) ({ part, tool } = old);
    else {
      fresh = true;
      const keep = (t: Tool) => {
        if (t.mode !== 'intersect') tool = t;
      };
      try {
        if (!part && f.kind !== 'solid' && f.kind !== 'import') throw new Error('The first step must be a sketch.');
        if (f.kind === 'import') part = importFeature(f);
        else if (f.kind === 'solid') part = solidFeature(part, f, keep);
        else if (f.kind === 'hole') part = holeFeature(part!, f, keep);
        else if (f.kind === 'thread') part = threadFeature(part!, f, keep);
        else if (f.kind === 'pattern') part = patternFeature(part!, f, tools);
        else if (f.kind === 'combine') part = combineFeature(part!, f, keep);
        else if (f.kind === 'shell') part = shellFeature(part!, f);
        else part = edgeFeature(part!, f);
      } catch (e) {
        if (known === cache) cache = steps;
        throw new FeatureError(e instanceof Error ? e.message : 'The CAD engine could not build this step.', f.id);
      }
    }
    if (tool) tools.set(f.id, tool);
    steps.push({ key, part, ...(tool ? { tool } : {}) });
  }
  if (!part) throw new Error('The history has no active step.');
  return { part, steps };
}

export function buildPart(features: CadFeature[]): Named {
  const { part, steps } = runSteps(features, cache);
  cache = steps;
  return part;
}

/** Triangles, faces and edges of a part for the 3D view and the slicer. */
export function meshPart(part: Named): PartMesh {
  const faces = partFaces(part);
  // Fine enough for printing: at most 0.02 mm away from the true curve.
  const mesh = part.shape.mesh({ tolerance: 0.02, angularTolerance: 0.2 });
  const order = new Map(part.shape.faces.map((f, i) => [f.hashCode, i]));
  const tris = mesh.triangles;
  const positions = new Float32Array(tris.length * 3);
  const triFace = new Uint32Array(tris.length / 3);
  tris.forEach((v, i) => positions.set(mesh.vertices.slice(v * 3, v * 3 + 3), i * 3));
  for (const g of mesh.faceGroups) triFace.fill(order.get(g.faceId) ?? 0, g.start / 3, (g.start + g.count) / 3);
  return {
    positions,
    triFace,
    volume: volumeOf(part.shape),
    faces: faces.map(({ shape: _s, names: _n, ...f }) => f),
    edges: partEdges(part).map(({ shape: _s, sides: _d, ...e }) => e),
  };
}

// ---- STEP files ----

function solidsOf(shape: rc.AnyShape): rc.AnyShape[] {
  return [...rc.iterTopo(shape.wrapped, 'solid')].map((s) => rc.cast(rc.downcast(s)));
}

/** Every solid of a STEP file as a feature that keeps its exact curves. */
export async function readStep(data: Uint8Array): Promise<string[]> {
  const shape = await rc.importSTEP(new Blob([data as Uint8Array<ArrayBuffer>]));
  return solidsOf(shape).map((s) => s.serialize());
}

export async function writeStep(items: CadExportItem[]): Promise<string> {
  const shapes = [];
  for (const it of items) {
    let shape: rc.AnyShape;
    if (it.features) shape = buildPart(it.features).shape;
    else {
      const all = solidsOf(await rc.importSTEP(new Blob([it.facets!])));
      shape = all.length === 1 ? all[0] : rc.makeCompound(all);
    }
    if (it.matrix) {
      const m = it.matrix;
      const t = new oc.gp_Trsf();
      t.SetValues(m[0], m[4], m[8], m[12], m[1], m[5], m[9], m[13], m[2], m[6], m[10], m[14]);
      shape = rc.cast(rc.downcast(new oc.BRepBuilderAPI_Transform(shape.wrapped, t, true, false).Shape()));
    }
    shapes.push({ shape, name: it.name, color: it.color });
  }
  const session = new oc.XSControl_WorkSession();
  const writer = new oc.STEPCAFControl_Writer(session, false);
  writer.SetColorMode(true);
  writer.SetNameMode(true);
  oc.Interface_Static.SetIVal('write.surfacecurve.mode', 1);
  oc.Interface_Static.SetIVal('write.step.assembly', 2);
  // AP214 is the version that the most CAD programs read.
  oc.Interface_Static.SetIVal('write.step.schema', 4);
  const doc = rc.createAssembly(shapes as never);
  const file = 'export.step';
  if (!writer.Perform(doc.wrapped, file, new oc.Message_ProgressRange())) throw new Error('The STEP file could not be written.');
  const text = new TextDecoder().decode(oc.FS.readFile(`/${file}`));
  oc.FS.unlink(`/${file}`);
  return text;
}
