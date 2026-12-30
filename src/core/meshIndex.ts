// Fast lookups for large triangle meshes: shared corners, shared edges and overlapping triangles, all in typed
// arrays. A model with a million triangles goes through here on every import.

/** Position grid for merging corners: steps per mm (0.001 mm). */
export const GRID = 1000;

const mix = (a: number, b: number, c: number): number => {
  let h = Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b) ^ Math.imul(c, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  return (h ^ (h >>> 13)) >>> 0;
};

/** Smallest power of two of at least n, and at least 16. */
function tableSize(n: number): number {
  let size = 16;
  while (size < n) size *= 2;
  return size;
}

/** Give corners on the same grid point the same number. The first corner on a point gives its position. */
export function weldCorners(positions: Float32Array, grid = GRID): { ids: Uint32Array; verts: Float32Array } {
  const cell = (v: number): number => {
    const r = Math.round(v * grid);
    return Number.isNaN(r) ? Infinity : r;
  };
  const count = Math.floor(positions.length / 3);
  const ids = new Uint32Array(count);
  let verts = new Float32Array(Math.max(48, Math.ceil(count / 4) * 3));
  let used = 0;
  let table = new Int32Array(tableSize(count / 2)).fill(-1);
  let mask = table.length - 1;
  for (let i = 0; i < count; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    const cx = cell(x);
    const cy = cell(y);
    const cz = cell(z);
    let slot = mix(cx, cy, cz) & mask;
    let id = table[slot];
    while (id >= 0) {
      const o = id * 3;
      if (cell(verts[o]) === cx && cell(verts[o + 1]) === cy && cell(verts[o + 2]) === cz) break;
      slot = (slot + 1) & mask;
      id = table[slot];
    }
    if (id < 0) {
      id = used++;
      table[slot] = id;
      if (id * 3 >= verts.length) {
        const bigger = new Float32Array(verts.length * 2);
        bigger.set(verts);
        verts = bigger;
      }
      verts[id * 3] = x;
      verts[id * 3 + 1] = y;
      verts[id * 3 + 2] = z;
      if (used * 2 > table.length) {
        table = new Int32Array(table.length * 2).fill(-1);
        mask = table.length - 1;
        for (let v = 0; v < used; v++) {
          let s = mix(cell(verts[v * 3]), cell(verts[v * 3 + 1]), cell(verts[v * 3 + 2])) & mask;
          while (table[s] >= 0) s = (s + 1) & mask;
          table[s] = v;
        }
      }
    }
    ids[i] = id;
  }
  return { ids, verts: verts.slice(0, used * 3) };
}

/** Give corners at exactly the same place the same number. */
export function joinEqualCorners(positions: Float32Array): { ids: Uint32Array; verts: Float32Array } {
  const count = Math.floor(positions.length / 3);
  const ids = new Uint32Array(count);
  const verts = new Float32Array(count * 3);
  // Adding 0 turns -0 into 0, so equal numbers have equal bits.
  for (let i = 0; i < count * 3; i++) verts[i] = positions[i] + 0;
  const bits = new Int32Array(verts.buffer);
  const table = new Int32Array(tableSize(count * 1.5)).fill(-1);
  const mask = table.length - 1;
  let used = 0;
  for (let i = 0; i < count; i++) {
    const x = bits[i * 3];
    const y = bits[i * 3 + 1];
    const z = bits[i * 3 + 2];
    let slot = mix(x, y, z) & mask;
    let id = table[slot];
    while (id >= 0 && (bits[id * 3] !== x || bits[id * 3 + 1] !== y || bits[id * 3 + 2] !== z)) {
      slot = (slot + 1) & mask;
      id = table[slot];
    }
    if (id < 0) {
      id = used++;
      table[slot] = id;
      bits[id * 3] = x;
      bits[id * 3 + 1] = y;
      bits[id * 3 + 2] = z;
    }
    ids[i] = id;
  }
  return { ids, verts: verts.slice(0, used * 3) };
}

export interface IndexedTriangles {
  verts: Float32Array;
  /** Three corner numbers per triangle, without flat and repeated triangles. */
  tris: Uint32Array;
  duplicates: number;
  degenerate: number;
}

/** Shared corners of a triangle soup, without flat triangles and without copies of the same triangle. */
export function indexTriangles(positions: Float32Array): IndexedTriangles {
  const { ids, verts } = weldCorners(positions);
  const count = Math.floor(ids.length / 3);
  const tris = new Uint32Array(count * 3);
  const table = new Int32Array(tableSize(count * 2)).fill(-1);
  const mask = table.length - 1;
  let kept = 0;
  let duplicates = 0;
  let degenerate = 0;
  for (let t = 0; t < count; t++) {
    const a = ids[t * 3];
    const b = ids[t * 3 + 1];
    const c = ids[t * 3 + 2];
    if (a === b || b === c || c === a) {
      degenerate++;
      continue;
    }
    const ax = verts[a * 3],
      ay = verts[a * 3 + 1],
      az = verts[a * 3 + 2];
    const ux = verts[b * 3] - ax,
      uy = verts[b * 3 + 1] - ay,
      uz = verts[b * 3 + 2] - az;
    const vx = verts[c * 3] - ax,
      vy = verts[c * 3 + 1] - ay,
      vz = verts[c * 3 + 2] - az;
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    if (Math.sqrt(nx * nx + ny * ny + nz * nz) < 1e-12) {
      degenerate++;
      continue;
    }
    const lo = Math.min(a, b, c);
    const hi = Math.max(a, b, c);
    const sum = a + b + c;
    let slot = mix(lo, hi, sum) & mask;
    let other = table[slot];
    while (other >= 0) {
      const o = other * 3;
      const p = tris[o],
        q = tris[o + 1],
        r = tris[o + 2];
      if (p + q + r === sum && Math.min(p, q, r) === lo && Math.max(p, q, r) === hi) break;
      slot = (slot + 1) & mask;
      other = table[slot];
    }
    if (other >= 0) {
      duplicates++;
      continue;
    }
    table[slot] = kept;
    tris[kept * 3] = a;
    tris[kept * 3 + 1] = b;
    tris[kept * 3 + 2] = c;
    kept++;
  }
  return { verts, tris: kept === count ? tris : tris.slice(0, kept * 3), duplicates, degenerate };
}

export interface EdgeTable {
  /** Number of different edges. Edges are numbered in the order they first appear. */
  count: number;
  /** Edge number of each triangle side: side k of triangle t runs from corner k to corner k + 1. */
  sides: Uint32Array;
  /** Triangles on each edge. */
  uses: Uint32Array;
  /** The first side on each edge. */
  first: Uint32Array;
}

/** Find the edges that triangles share. */
export function edgeTable(tris: Uint32Array): EdgeTable {
  const n = tris.length;
  const sides = new Uint32Array(n);
  const uses = new Uint32Array(n);
  const first = new Uint32Array(n);
  // Most edges have two sides, so there are about half as many edges as sides.
  let table = new Int32Array(tableSize(n)).fill(-1);
  let mask = table.length - 1;
  let count = 0;
  const end = (side: number): number => tris[side % 3 === 2 ? side - 2 : side + 1];
  for (let s = 0; s < n; s++) {
    const p = tris[s];
    const q = end(s);
    const lo = Math.min(p, q);
    const hi = Math.max(p, q);
    let slot = mix(lo, hi, 0) & mask;
    let e = table[slot];
    while (e >= 0) {
      const f = first[e];
      const u = tris[f];
      const v = end(f);
      if ((u === lo && v === hi) || (u === hi && v === lo)) break;
      slot = (slot + 1) & mask;
      e = table[slot];
    }
    if (e < 0) {
      e = count++;
      table[slot] = e;
      first[e] = s;
      if (count * 1.5 > table.length) {
        table = new Int32Array(table.length * 2).fill(-1);
        mask = table.length - 1;
        for (let i = 0; i < count; i++) {
          const u = tris[first[i]];
          const v = end(first[i]);
          let at = mix(Math.min(u, v), Math.max(u, v), 0) & mask;
          while (table[at] >= 0) at = (at + 1) & mask;
          table[at] = i;
        }
      }
    }
    sides[s] = e;
    uses[e]++;
  }
  return { count, sides, uses, first };
}

/** Spread the low 10 bits of v so there are two free bits between them. */
function spread(v: number): number {
  v = (v | (v << 16)) & 0x030000ff;
  v = (v | (v << 8)) & 0x0300f00f;
  v = (v | (v << 4)) & 0x030c30c3;
  return (v | (v << 2)) & 0x09249249;
}

const LEAF = 8;

/**
 * Call `visit` once for each pair of triangles whose boxes touch or overlap. Triangles that are close together
 * are grouped, and the groups are grouped again, so only neighbors are compared.
 */
export function overlappingBoxes(verts: ArrayLike<number>, tris: ArrayLike<number>, visit: (a: number, b: number) => void): Float32Array {
  const n = Math.floor(tris.length / 3);
  const boxes = new Float32Array(n * 6);
  const all = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let t = 0; t < n; t++) {
    const a = tris[t * 3] * 3,
      b = tris[t * 3 + 1] * 3,
      c = tris[t * 3 + 2] * 3;
    for (let k = 0; k < 3; k++) {
      const x = verts[a + k],
        y = verts[b + k],
        z = verts[c + k];
      const lo = Math.min(x, y, z);
      const hi = Math.max(x, y, z);
      boxes[t * 6 + k] = lo;
      boxes[t * 6 + 3 + k] = hi;
      if (lo < all[k]) all[k] = lo;
      if (hi > all[k + 3]) all[k + 3] = hi;
    }
  }
  if (n < 2) return boxes;

  // Order the triangles along a curve that keeps neighbors in space close to each other.
  const scale = [0, 1, 2].map((k) => 1023 / Math.max(1e-9, all[k + 3] - all[k]));
  const code = new Uint32Array(n);
  for (let t = 0; t < n; t++) {
    let m = 0;
    for (let k = 0; k < 3; k++) {
      const mid = (boxes[t * 6 + k] + boxes[t * 6 + 3 + k]) / 2;
      m |= spread(Math.min(1023, Math.max(0, Math.floor((mid - all[k]) * scale[k])))) << k;
    }
    code[t] = m;
  }
  let order = new Uint32Array(n);
  for (let t = 0; t < n; t++) order[t] = t;
  let spare = new Uint32Array(n);
  const starts = new Uint32Array(1025);
  for (let shift = 0; shift < 30; shift += 10) {
    starts.fill(0);
    for (let i = 0; i < n; i++) starts[((code[i] >>> shift) & 1023) + 1]++;
    for (let i = 0; i < 1024; i++) starts[i + 1] += starts[i];
    for (let i = 0; i < n; i++) {
      const t = order[i];
      spare[starts[(code[t] >>> shift) & 1023]++] = t;
    }
    [order, spare] = [spare, order];
  }

  // Level 0 has one box for each group of LEAF triangles, and each next level one for LEAF boxes below it.
  const levels: Float32Array[] = [];
  let below = n;
  while (below > 1 || levels.length === 0) {
    const size = Math.ceil(below / LEAF);
    const level = new Float32Array(size * 6);
    const from = levels.length ? levels[levels.length - 1] : boxes;
    for (let g = 0; g < size; g++) {
      for (let k = 0; k < 3; k++) {
        let lo = Infinity;
        let hi = -Infinity;
        for (let i = g * LEAF; i < Math.min(below, (g + 1) * LEAF); i++) {
          const o = (levels.length ? i : order[i]) * 6;
          if (from[o + k] < lo) lo = from[o + k];
          if (from[o + 3 + k] > hi) hi = from[o + 3 + k];
        }
        level[g * 6 + k] = lo;
        level[g * 6 + 3 + k] = hi;
      }
    }
    levels.push(level);
    below = size;
  }

  const touch = (p: Float32Array, i: number, q: Float32Array, j: number): boolean =>
    p[i] <= q[j + 3] && q[j] <= p[i + 3] && p[i + 1] <= q[j + 4] && q[j + 1] <= p[i + 4] && p[i + 2] <= q[j + 5] && q[j + 2] <= p[i + 5];

  const groups = levels[0].length / 6;
  const stackLevel: number[] = [];
  const stackNode: number[] = [];
  for (let g = 0; g < groups; g++) {
    const gEnd = Math.min(n, (g + 1) * LEAF);
    stackLevel.push(levels.length - 1);
    stackNode.push(0);
    while (stackLevel.length) {
      const lv = stackLevel.pop() as number;
      const node = stackNode.pop() as number;
      if (!touch(levels[0], g * 6, levels[lv], node * 6)) continue;
      if (lv > 0) {
        const end = Math.min(levels[lv - 1].length / 6, (node + 1) * LEAF);
        for (let i = node * LEAF; i < end; i++) {
          // Each pair of groups is compared once, from the group with the lower number.
          if ((i + 1) * LEAF ** (lv - 1) > g) {
            stackLevel.push(lv - 1);
            stackNode.push(i);
          }
        }
        continue;
      }
      const end = Math.min(n, (node + 1) * LEAF);
      for (let i = g * LEAF; i < gEnd; i++) {
        const a = order[i];
        if (!touch(boxes, a * 6, levels[0], node * 6)) continue;
        for (let j = node === g ? i + 1 : node * LEAF; j < end; j++) {
          const b = order[j];
          if (touch(boxes, a * 6, boxes, b * 6)) visit(a, b);
        }
      }
    }
  }
  return boxes;
}
