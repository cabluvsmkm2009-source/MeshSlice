// An editable CAD part: an ordered list of features that the CAD engine rebuilds from the first to the last.
// Faces and edges are remembered by the feature and sketch line they came from, not by number or position,
// so a fillet stays on its edge when an earlier dimension changes.
import type { CadOperation } from './cad';
import type { Pt2, Sketch } from './sketch';
import type { Vec3 } from './types';

/** Which one of the n faces or edges with the same name, and where its middle was when it was picked. */
interface Pick {
  i: number;
  n: number;
  at: Vec3;
}
export interface FaceRef extends Pick {
  face: string;
}
/** An edge is the line where two faces meet. */
export interface EdgeRef extends Pick {
  a: string;
  b: string;
}

export type BasePlane = 'XY' | 'XZ' | 'YZ';
/** Where a sketch lies: on a main plane moved along its normal, or on a flat face of the part. */
export type PlaneRef = { base: BasePlane; offset: number } | { on: FaceRef };

export type PartAxis = 'X' | 'Y' | 'Z';
export type SolidMode = 'add' | 'cut' | 'intersect';
export type HoleHead = 'plain' | 'counterbore' | 'countersink';

export type CadFeature = { id: string; off?: boolean } & (
  | {
      kind: 'solid';
      sketch: Sketch;
      op: CadOperation;
      plane: PlaneRef;
      mode: SolidMode;
      /** Build to the other side of the sketch plane. */
      flip?: boolean;
      /** Extrude through the whole part, whatever its size. */
      through?: boolean;
    }
  | {
      kind: 'hole';
      face: FaceRef;
      /** Hole centres in the frame of the face (see faceFrame). */
      points: Pt2[];
      diameter: number;
      depth: number;
      through: boolean;
      head: HoleHead;
      headDiameter: number;
      headDepth: number;
    }
  | { kind: 'round'; edges: EdgeRef[]; size: number }
  | { kind: 'bevel'; edges: EdgeRef[]; size: number }
  | { kind: 'shell'; open: FaceRef[]; wall: number }
  /** A screw thread cut into a round face: into the outside of a rod or the inside of a hole. */
  | { kind: 'thread'; face: FaceRef; pitch: number; depth: number; left: boolean }
  /** Do an earlier step again at other places: in a row along an axis, or around it. */
  | {
      kind: 'pattern';
      /** Id of the step that is repeated. */
      source: string;
      how: 'row' | 'circle';
      axis: PartAxis;
      /** How many there are, with the first one. */
      count: number;
      /** Row: mm from one to the next. */
      spacing: number;
      /** Circle: degrees from the first to the last, or 360 for all the way round. */
      angle: number;
      /** Circle: a point on the axis, in part coordinates. */
      center: Vec3;
    }
  /** Join another CAD part to this one, cut it out, or keep the overlap. */
  | {
      kind: 'combine';
      mode: SolidMode;
      name: string;
      features: CadFeature[];
      /** Place of the other part in this one: 16 numbers, column by column. */
      matrix: number[];
    }
  /** A solid from a STEP file, kept as exact OpenCascade BREP text. */
  | { kind: 'import'; brep: string; source: string }
);
export type FeatureOf<K extends CadFeature['kind']> = Extract<CadFeature, { kind: K }>;

/** CAD data of one object on the plate. */
export interface CadPart {
  features: CadFeature[];
  /** Part coordinates of the object's local zero point: local = part - origin. */
  origin: Vec3;
}

/** Axes of a plane: x and y lie in it and n points out of it. */
export interface Frame3 {
  o: Vec3;
  x: Vec3;
  y: Vec3;
  n: Vec3;
}

export interface PartFace extends FaceRef {
  /** PLANE, CYLINDRE, TORUS and so on. */
  type: string;
  /** Set on flat faces only. */
  frame?: Frame3;
  /** Set on round (cylinder) faces only. */
  radius?: number;
}
export interface PartEdge extends EdgeRef {
  /** Points along the edge in part coordinates. */
  line: Vec3[];
}
/** Faces and edges of a built part, for picking. */
export interface PartTopology {
  faces: PartFace[];
  edges: PartEdge[];
}

export interface PartMesh extends PartTopology {
  /** 9 numbers per triangle, in part coordinates. */
  positions: Float32Array;
  /** Face index of each triangle. */
  triFace: Uint32Array;
  volume: number;
}

const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

export function planeFrame(base: BasePlane, offset = 0): Frame3 {
  const x: Vec3 = base === 'YZ' ? [0, 1, 0] : [1, 0, 0];
  const y: Vec3 = base === 'XY' ? [0, 1, 0] : [0, 0, 1];
  const n = cross(x, y);
  return { o: [n[0] * offset, n[1] * offset, n[2] * offset], x, y, n };
}

/**
 * Frame of a flat face. Its zero point is the part's zero point projected on the face, so a hole stays
 * where it is when the face grows. On an upright face y points up; on a level face x is the part's X.
 */
export function faceFrame(pointOnFace: Vec3, normal: Vec3): Frame3 {
  const n = unit(normal);
  const d = dot(pointOnFace, n);
  const x = Math.abs(n[2]) > 0.999 ? unit(sub([1, 0, 0], [n[0] * n[0], n[0] * n[1], n[0] * n[2]])) : unit(cross([0, 0, 1], n));
  return { o: [n[0] * d, n[1] * d, n[2] * d], x, y: cross(n, x), n };
}

export const toFrame = (f: Frame3, p: Vec3): Pt2 => [dot(sub(p, f.o), f.x), dot(sub(p, f.o), f.y)];
export const fromFrame = (f: Frame3, [u, v]: Pt2, w = 0): Vec3 =>
  [0, 1, 2].map((k) => f.o[k] + f.x[k] * u + f.y[k] * v + f.n[k] * w) as Vec3;

/** The face or edge a reference means among those with its name: by number while the count is unchanged, else the nearest. */
export function resolvePick<T extends Pick>(ref: Pick, found: T[]): T | undefined {
  if (found.length === ref.n) return found.find((f) => f.i === ref.i);
  const far = (f: T) => Math.hypot(...sub(f.at, ref.at));
  return [...found].sort((a, b) => far(a) - far(b))[0];
}

export const faceRef = ({ face, i, n, at }: FaceRef): FaceRef => ({ face, i, n, at });
export const edgeRef = ({ a, b, i, n, at }: EdgeRef): EdgeRef => ({ a, b, i, n, at });
export const sameEdge = (p: EdgeRef, q: EdgeRef) => p.a === q.a && p.b === q.b && p.i === q.i;

function segmentDistance(p: Vec3, a: Vec3, b: Vec3): number {
  const ab = sub(b, a);
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / (dot(ab, ab) || 1)));
  return Math.hypot(...sub(p, [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t]));
}

/** Nearest edge of the part to a point, or null when none is within the limit. */
export function nearestPartEdge(topo: PartTopology, p: Vec3, limit: number): PartEdge | null {
  let best: PartEdge | null = null;
  for (const e of topo.edges) {
    for (let i = 1; i < e.line.length; i++) {
      const d = segmentDistance(p, e.line[i - 1], e.line[i]);
      if (d < limit) {
        limit = d;
        best = e;
      }
    }
  }
  return best;
}

/** Flat face of the part that contains the triangle point p with outward normal n. */
export function flatFaceAt(mesh: PartMesh, p: Vec3, n: Vec3): PartFace | null {
  const q = mesh.positions;
  let best: PartFace | null = null;
  let bestOut = 0.05;
  for (let t = 0; t < mesh.triFace.length; t++) {
    const face = mesh.faces[mesh.triFace[t]];
    if (!face.frame || dot(face.frame.n, n) < 0.99 || Math.abs(dot(sub(p, face.frame.o), face.frame.n)) > 0.05) continue;
    const v = [0, 3, 6].map((k) => [q[t * 9 + k], q[t * 9 + k + 1], q[t * 9 + k + 2]] as Vec3);
    // How far the point lies outside the triangle, along the triangle's plane.
    const out = Math.max(...v.map((a, k) => -dot(cross(face.frame!.n, unit(sub(v[(k + 1) % 3], a))), sub(p, a))));
    if (out < bestOut) {
      bestOut = out;
      best = face;
    }
  }
  return best;
}

const round = (v: number) => String(Math.round(v * 100) / 100);

/** Name of a feature in the history list. */
export function featureLabel(f: CadFeature): string {
  if (f.kind === 'import') return `From ${f.source}`;
  if (f.kind === 'round' || f.kind === 'bevel') return `${f.kind === 'round' ? 'Round' : 'Bevel'} ${round(f.size)} mm`;
  if (f.kind === 'shell') return `Shell ${round(f.wall)} mm`;
  if (f.kind === 'thread') return `Thread, ${round(f.pitch)} mm pitch`;
  if (f.kind === 'pattern') return `${f.how === 'row' ? 'Row' : 'Circle'} of ${f.count}`;
  if (f.kind === 'combine') return `${{ add: 'Join', cut: 'Cut out', intersect: 'Keep overlap with' }[f.mode]} ${f.name}`;
  if (f.kind === 'hole') return `${f.points.length > 1 ? `${f.points.length} holes` : 'Hole'} ⌀${round(f.diameter)}`;
  const word = { add: '', cut: 'Cut: ', intersect: 'Keep overlap: ' }[f.mode];
  const op = f.op;
  if (op.kind === 'extrude') return `${word}Extrude ${f.through ? 'through' : `${round(op.height)} mm`}`;
  if (op.kind === 'revolve') return `${word}Revolve ${round(op.angle)}°`;
  return `${word}${op.kind === 'sweep' ? `Sweep (${op.path})` : `Loft ${round(op.height)} mm`}`;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';
const nums = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every((x) => Number.isFinite(x));
const isPick = (v: unknown): v is Record<string, unknown> => isObj(v) && Number.isInteger(v.i) && Number.isInteger(v.n) && nums(v.at, 3);
const isFace = (v: unknown) => isPick(v) && typeof v.face === 'string';
const isEdge = (v: unknown) => isPick(v) && typeof v.a === 'string' && typeof v.b === 'string';
const allNums = (o: Record<string, unknown>, keys: string[]) => keys.every((k) => Number.isFinite(o[k]));

const OP_NUMBERS: Record<string, string[]> = {
  extrude: ['height', 'twistDegrees', 'draftAngle'],
  revolve: ['angle'],
  sweep: ['length', 'radius', 'turns', 'angle'],
  loft: ['height', 'midScale', 'topScale', 'twistDegrees', 'sections'],
};
export const isCadOp = (v: unknown): v is CadOperation =>
  isObj(v) && typeof v.kind === 'string' && Object.hasOwn(OP_NUMBERS, v.kind) && allNums(v, OP_NUMBERS[v.kind]);

/** True for a sketch whose points, entities and constraints all have the right shape. */
export function isSketch(v: unknown): v is Sketch {
  if (!isObj(v) || !Array.isArray(v.points) || !Array.isArray(v.entities) || !Array.isArray(v.constraints)) return false;
  const text = (o: Record<string, unknown>, keys: string[]) => keys.every((k) => typeof o[k] === 'string');
  return (
    v.points.every((p) => isObj(p) && typeof p.id === 'string' && allNums(p, ['x', 'y'])) &&
    v.entities.every(
      (e) =>
        isObj(e) &&
        typeof e.id === 'string' &&
        (e.kind === 'line'
          ? text(e, ['a', 'b'])
          : e.kind === 'arc'
            ? text(e, ['center', 'start', 'end'])
            : e.kind === 'spline' && Array.isArray(e.points) && e.points.length > 1 && e.points.every((p) => typeof p === 'string')),
    ) &&
    v.constraints.every(
      (c) =>
        isObj(c) &&
        text(c, ['id', 'kind']) &&
        (text(c, ['entity']) || text(c, ['a', 'b'])) &&
        (!('value' in c) || Number.isFinite(c.value)),
    )
  );
}

/** Parts can hold other parts, up to this many levels. */
const MAX_LEVELS = 8;
export const MAX_COPIES = 200;

function isFeature(v: unknown, level = 0): v is CadFeature {
  if (!isObj(v) || typeof v.id !== 'string') return false;
  switch (v.kind) {
    case 'solid':
      return (
        isSketch(v.sketch) &&
        isCadOp(v.op) &&
        ['add', 'cut', 'intersect'].includes(v.mode as string) &&
        isObj(v.plane) &&
        ('on' in v.plane ? isFace(v.plane.on) : ['XY', 'XZ', 'YZ'].includes(v.plane.base as string) && Number.isFinite(v.plane.offset))
      );
    case 'hole':
      return (
        isFace(v.face) &&
        Array.isArray(v.points) &&
        v.points.every((p) => nums(p, 2)) &&
        allNums(v, ['diameter', 'depth', 'headDiameter', 'headDepth']) &&
        ['plain', 'counterbore', 'countersink'].includes(v.head as string)
      );
    case 'round':
    case 'bevel':
      return Array.isArray(v.edges) && v.edges.every(isEdge) && Number.isFinite(v.size);
    case 'shell':
      return Array.isArray(v.open) && v.open.every(isFace) && Number.isFinite(v.wall);
    case 'thread':
      return isFace(v.face) && allNums(v, ['pitch', 'depth']);
    case 'pattern':
      return (
        typeof v.source === 'string' &&
        ['row', 'circle'].includes(v.how as string) &&
        ['X', 'Y', 'Z'].includes(v.axis as string) &&
        Number.isInteger(v.count) &&
        (v.count as number) >= 2 &&
        (v.count as number) <= MAX_COPIES &&
        allNums(v, ['spacing', 'angle']) &&
        nums(v.center, 3)
      );
    case 'combine':
      return (
        level < MAX_LEVELS &&
        ['add', 'cut', 'intersect'].includes(v.mode as string) &&
        typeof v.name === 'string' &&
        nums(v.matrix, 16) &&
        Array.isArray(v.features) &&
        v.features.length > 0 &&
        v.features.every((f) => isFeature(f, level + 1))
      );
    case 'import':
      return typeof v.brep === 'string' && typeof v.source === 'string';
    default:
      return false;
  }
}

/**
 * CAD data from a project file. Files from before the feature history hold one sketch and one operation;
 * those become a history with one feature. Returns null when the data is damaged.
 */
export function readCadPart(raw: unknown): CadPart | null {
  if (!isObj(raw)) return null;
  if (Array.isArray(raw.features)) {
    if (!raw.features.length || !raw.features.every((f) => isFeature(f)) || !nums(raw.origin, 3)) return null;
    return { features: raw.features, origin: raw.origin as Vec3 };
  }
  if (!isSketch(raw.sketch) || !isCadOp(raw.op)) return null;
  let sketch = raw.sketch;
  if (raw.op.kind === 'revolve') {
    // The old revolve moved a profile that crossed the axis to its right side.
    const minX = Math.min(...sketch.points.map((p) => p.x));
    if (minX < 0) sketch = { ...sketch, points: sketch.points.map((p) => ({ ...p, x: p.x - minX })) };
  }
  const base = raw.op.kind === 'revolve' ? 'XZ' : 'XY';
  return { features: [{ id: 'f1', kind: 'solid', sketch, op: raw.op, plane: { base, offset: 0 }, mode: 'add' }], origin: [0, 0, 0] };
}
