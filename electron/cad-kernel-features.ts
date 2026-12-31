// Face, edge and feature operations for the exact CAD engine.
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
} from '../src/core/cadPart';
import type { Pt2 } from '../src/core/sketch';
import type { Vec3 } from '../src/core/types';
import {
  booleanOp,
  carryNames,
  dist,
  dot,
  hash,
  indexer,
  listed,
  moveTo,
  nameFaces,
  positive,
  profileSolid,
  tuple,
  unwrap,
  volumeOf,
} from './cad-kernel-shape';
import { getOc } from './cad-kernel-state';
import { FeatureError, type Named, type Topo, type Tool } from './cad-kernel-types';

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

export function partFaces(part: Named): (PartFace & { shape: rc.Face; names: string[] })[] {
  const oc = getOc();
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

export function partEdges(part: Named): (PartEdge & { shape: rc.Edge; sides: [string[], string[]] })[] {
  const oc = getOc();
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
  const oc = getOc();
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
  const oc = getOc();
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
  const oc = getOc();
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
  const oc = getOc();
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
  const oc = getOc();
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
  const oc = getOc();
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

function solidsOf(shape: rc.AnyShape): rc.AnyShape[] {
  return [...rc.iterTopo(shape.wrapped, 'solid')].map((s) => rc.cast(rc.downcast(s)));
}

function importFeature(f: FeatureOf<'import'>): Named {
  const shape = rc.deserializeShape(f.brep);
  return { shape, names: shape.faces.map((_, i) => [`${f.id}:${i}`]) };
}

export interface Built {
  key: string;
  part: Named;
  tool?: Tool;
}

/** Results of the last build, so a change late in the history does not rebuild the start. */
let cache: Built[] = [];

export function runSteps(features: CadFeature[], known: Built[]): { part: Named; steps: Built[] } {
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

export function buildPartFromCache(features: CadFeature[]): Named {
  const { part, steps } = runSteps(features, cache);
  cache = steps;
  return part;
}
