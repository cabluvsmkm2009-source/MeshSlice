// Paint data: colored triangle groups and the flat faces they form.

export interface PaintGroup {
  color: string;
  positions: Float32Array;
}

/** Triangles with one color (9 numbers per triangle, local or plate space). */
export type PaintTriangles = PaintGroup;

/** Support paint: force support under the painted faces (enforce) or stop it there (block). */
export type SupportPaintMode = 'enforce' | 'block';

export interface SupportPaintGroup {
  mode: SupportPaintMode;
  positions: Float32Array;
}

/** Colors that show support paint on the model in the 3D view. */
export const SUPPORT_PAINT_COLORS: Record<SupportPaintMode, string> = {
  enforce: '#f59e0b',
  block: '#3b82f6',
};

/**
 * Paint or erase support paint on triangles (9 numbers each). target is the mode to paint, or null to erase.
 * A triangle painted with the other mode moves to the new mode.
 * Returns the new group list (undefined when no support paint is left), or null when nothing changes.
 */
export function changeSupportPaint(
  groups: SupportPaintGroup[] | undefined,
  tris: ArrayLike<number>,
  target: SupportPaintMode | null,
): SupportPaintGroup[] | undefined | null {
  const asPaint = groups?.map((g) => ({ color: g.mode as string, positions: g.positions }));
  const res = changePaint(asPaint, tris, target);
  if (res === null) return null;
  return res?.map((g) => ({ mode: (g.color === 'block' ? 'block' : 'enforce') as SupportPaintMode, positions: g.positions }));
}

/** Lower-case #rrggbb, or null for any other value. */
export function normalizeHex(color: unknown): string | null {
  return typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color) ? color.toLowerCase() : null;
}

/** Order-independent key for one triangle, rounded to 0.01 mm. */
export function triangleKey(p: ArrayLike<number>, offset = 0): string {
  const v = [0, 3, 6]
    .map((i) => {
      const x = Math.round(p[offset + i] * 100) / 100;
      const y = Math.round(p[offset + i + 1] * 100) / 100;
      const z = Math.round(p[offset + i + 2] * 100) / 100;
      return `${x},${y},${z}`;
    })
    .sort();
  return v.join('|');
}

/**
 * Paint or erase triangles (9 numbers per triangle).
 * target is the paint color, or null to erase. A triangle that moves to another color leaves its old group.
 * Returns the new group list (undefined when no paint is left), or null when nothing changes.
 */
export function changePaint(
  groups: PaintGroup[] | undefined,
  tris: ArrayLike<number>,
  target: string | null,
): PaintGroup[] | undefined | null {
  const keys = new Set<string>();
  for (let i = 0; i + 8 < tris.length; i += 9) keys.add(triangleKey(tris, i));
  if (keys.size === 0) return null;
  const existing = groups ?? [];

  // Where each input triangle sits now, and whether every copy is in the target color.
  const seen = new Map<string, { count: number; inTarget: boolean }>();
  for (const g of existing) {
    const inTarget = target !== null && g.color.toLowerCase() === target;
    for (let i = 0; i + 8 < g.positions.length; i += 9) {
      const k = triangleKey(g.positions, i);
      if (!keys.has(k)) continue;
      const e = seen.get(k);
      if (e) {
        e.count++;
        e.inTarget = e.inTarget && inTarget;
      } else {
        seen.set(k, { count: 1, inTarget });
      }
    }
  }
  if (target === null) {
    if (seen.size === 0) return null;
  } else {
    let done = true;
    for (const k of keys) {
      const e = seen.get(k);
      if (!e || e.count !== 1 || !e.inTarget) {
        done = false;
        break;
      }
    }
    if (done) return null;
  }

  // Remove the input triangles from every group.
  const next: PaintGroup[] = [];
  for (const g of existing) {
    const old = g.positions;
    let keep = 0;
    for (let i = 0; i + 8 < old.length; i += 9) {
      if (!keys.has(triangleKey(old, i))) keep++;
    }
    if (keep === old.length / 9) {
      next.push(g);
      continue;
    }
    if (keep === 0) continue;
    const arr = new Float32Array(keep * 9);
    let w = 0;
    for (let i = 0; i + 8 < old.length; i += 9) {
      if (keys.has(triangleKey(old, i))) continue;
      arr.set(old.subarray(i, i + 9), w);
      w += 9;
    }
    next.push({ color: g.color, positions: arr });
  }
  if (target === null) return next.length ? next : undefined;

  // Add the triangles once each to the target color group.
  const added = new Set<string>();
  const add: number[] = [];
  for (let i = 0; i + 8 < tris.length; i += 9) {
    const k = triangleKey(tris, i);
    if (added.has(k)) continue;
    added.add(k);
    for (let j = 0; j < 9; j++) add.push(tris[i + j]);
  }
  const idx = next.findIndex((g) => g.color.toLowerCase() === target);
  if (idx >= 0) {
    const g = next[idx];
    const arr = new Float32Array(g.positions.length + add.length);
    arr.set(g.positions, 0);
    arr.set(add, g.positions.length);
    next[idx] = { color: g.color, positions: arr };
  } else {
    next.push({ color: target, positions: new Float32Array(add) });
  }
  return next;
}

/** Unit normal and plane offset (n . v0) of the triangle at offset o. */
function trianglePlane(p: ArrayLike<number>, o: number): [number, number, number, number] {
  const ax = p[o + 3] - p[o];
  const ay = p[o + 4] - p[o + 1];
  const az = p[o + 5] - p[o + 2];
  const bx = p[o + 6] - p[o];
  const by = p[o + 7] - p[o + 1];
  const bz = p[o + 8] - p[o + 2];
  let nx = ay * bz - az * by;
  let ny = az * bx - ax * bz;
  let nz = ax * by - ay * bx;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-12) return [0, 0, 0, 0];
  nx /= len;
  ny /= len;
  nz /= len;
  return [nx, ny, nz, nx * p[o] + ny * p[o + 1] + nz * p[o + 2]];
}

// Same direction within about 0.8 degrees, and the same plane within 0.01 mm.
const SAME_NORMAL_DOT = 0.9999;
const SAME_PLANE_OFFSET = 0.01;

/**
 * The flat face around one triangle: all triangles joined to it by shared edges that lie in the same plane.
 * positions is a flat triangle list without indices (9 numbers per triangle). The hit triangle comes first.
 */
export function coplanarFace(positions: ArrayLike<number>, face: number): Float32Array[] {
  const count = Math.floor(positions.length / 9);
  if (face < 0 || face >= count) return [];
  const hit = trianglePlane(positions, face * 9);
  if (hit[0] === 0 && hit[1] === 0 && hit[2] === 0) return [];

  const q = (v: number) => Math.round(v * 1000);
  const vertexKey = (t: number, i: number): string => {
    const o = t * 9 + i * 3;
    return `${q(positions[o])},${q(positions[o + 1])},${q(positions[o + 2])}`;
  };
  const edgeKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

  const edgeMap = new Map<string, number[]>();
  for (let t = 0; t < count; t++) {
    const n = trianglePlane(positions, t * 9);
    if (n[0] * hit[0] + n[1] * hit[1] + n[2] * hit[2] < SAME_NORMAL_DOT) continue;
    if (Math.abs(n[3] - hit[3]) > SAME_PLANE_OFFSET) continue;
    const k = [vertexKey(t, 0), vertexKey(t, 1), vertexKey(t, 2)];
    for (let i = 0; i < 3; i++) {
      const e = edgeKey(k[i], k[(i + 1) % 3]);
      const list = edgeMap.get(e);
      if (list) list.push(t);
      else edgeMap.set(e, [t]);
    }
  }

  const seen = new Set<number>([face]);
  const queue = [face];
  while (queue.length > 0) {
    const t = queue.pop() as number;
    const k = [vertexKey(t, 0), vertexKey(t, 1), vertexKey(t, 2)];
    for (let i = 0; i < 3; i++) {
      const list = edgeMap.get(edgeKey(k[i], k[(i + 1) % 3]));
      if (!list) continue;
      for (const nb of list) {
        if (seen.has(nb)) continue;
        seen.add(nb);
        queue.push(nb);
      }
    }
  }

  const out: Float32Array[] = [];
  for (const t of seen) {
    const arr = new Float32Array(9);
    for (let i = 0; i < 9; i++) arr[i] = positions[t * 9 + i];
    out.push(arr);
  }
  return out;
}


/** Paintable slicer feature masks: where the seam starts (seam) or fuzzy skin goes (fuzzy). */
export type PaintFeature = 'seam' | 'fuzzy';

/** Colors that show seam and fuzzy paint on the model in the 3D view. */
export const FEATURE_PAINT_COLORS: Record<PaintFeature, string> = {
  seam: '#22c55e',
  fuzzy: '#f97316',
};

/**
 * Paint or erase a feature mask (seam or fuzzy skin) on triangles. A triangle has no color here:
 * it is either in the mask or not. Returns the new triangle list (undefined when empty) or null
 * when nothing changes.
 */
export function changeMaskPaint(
  current: Float32Array | undefined,
  tris: ArrayLike<number>,
  on: boolean,
): Float32Array | undefined | null {
  const keys = new Set<string>();
  for (let i = 0; i + 8 < tris.length; i += 9) keys.add(triangleKey(tris, i));
  if (keys.size === 0) return null;
  const old = current ?? new Float32Array(0);
  if (!on) {
    let remove = 0;
    for (let i = 0; i + 8 < old.length; i += 9) if (keys.has(triangleKey(old, i))) remove++;
    if (remove === 0) return null;
    if (remove === old.length / 9) return undefined;
    const out = new Float32Array(old.length - remove * 9);
    let w = 0;
    for (let i = 0; i + 8 < old.length; i += 9) {
      if (keys.has(triangleKey(old, i))) continue;
      out.set(old.subarray(i, i + 9), w);
      w += 9;
    }
    return out;
  }
  const have = new Set<string>();
  for (let i = 0; i + 8 < old.length; i += 9) have.add(triangleKey(old, i));
  const add: number[] = [];
  const added = new Set<string>();
  for (let i = 0; i + 8 < tris.length; i += 9) {
    const k = triangleKey(tris, i);
    if (have.has(k) || added.has(k)) continue;
    added.add(k);
    for (let j = 0; j < 9; j++) add.push(tris[i + j]);
  }
  if (add.length === 0) return null;
  const out = new Float32Array(old.length + add.length);
  out.set(old, 0);
  out.set(add, old.length);
  return out;
}

/** Triangles whose centres lie within radius (same units as positions) of point p. */
export function brushTriangles(positions: ArrayLike<number>, p: readonly [number, number, number], radius: number): Float32Array[] {
  const out: Float32Array[] = [];
  if (!(radius > 0)) return out;
  const r2 = radius * radius;
  for (let i = 0; i + 8 < positions.length; i += 9) {
    const cx = (positions[i] + positions[i + 3] + positions[i + 6]) / 3;
    const cy = (positions[i + 1] + positions[i + 4] + positions[i + 7]) / 3;
    const cz = (positions[i + 2] + positions[i + 5] + positions[i + 8]) / 3;
    const dx = cx - p[0];
    const dy = cy - p[1];
    const dz = cz - p[2];
    if (dx * dx + dy * dy + dz * dz > r2) continue;
    const t = new Float32Array(9);
    for (let j = 0; j < 9; j++) t[j] = positions[i + j];
    out.push(t);
  }
  return out;
}
