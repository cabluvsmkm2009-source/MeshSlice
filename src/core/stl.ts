import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import { getKernel } from './kernel';
import { joinEqualCorners } from './meshIndex';

/** Read triangle positions from a Manifold. */
export function manifoldPositions(m: Manifold): { positions: Float32Array; indices: Uint32Array } {
  const mesh = m.getMesh();
  const numProp = mesh.numProp;
  const count = mesh.vertProperties.length / numProp;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = mesh.vertProperties[i * numProp];
    positions[i * 3 + 1] = mesh.vertProperties[i * numProp + 1];
    positions[i * 3 + 2] = mesh.vertProperties[i * numProp + 2];
  }
  const indices = new Uint32Array(mesh.triVerts);
  return { positions, indices };
}

/**
 * Build a Manifold from an arbitrary triangle soup (e.g. STL/OBJ import).
 * Returns null if the mesh is not a closed solid.
 */
export function manifoldFromTriangles(positions: Float32Array | number[], indices?: Uint32Array): Manifold | null {
  const { Mesh } = getKernel();
  let vp: Float32Array;
  let tv: Uint32Array;
  if (indices) {
    // De-index to a triangle soup; Manifold merges identical positions.
    const pos = positions instanceof Float32Array ? positions : new Float32Array(positions);
    tv = new Uint32Array(indices.length);
    vp = new Float32Array(indices.length * 3);
    for (let i = 0; i < indices.length; i++) {
      const v = indices[i];
      vp[i * 3] = pos[v * 3];
      vp[i * 3 + 1] = pos[v * 3 + 1];
      vp[i * 3 + 2] = pos[v * 3 + 2];
      tv[i] = i;
    }
  } else {
    vp = positions instanceof Float32Array ? positions : new Float32Array(positions);
    tv = new Uint32Array(vp.length / 3);
    for (let i = 0; i < tv.length; i++) tv[i] = i;
  }
  if (tv.length < 3) return null;
  // Most files repeat each corner with exactly the same numbers. Joining those here is much faster than the
  // kernel's own search, which is only needed when corners almost meet.
  const { ids, verts } = joinEqualCorners(vp);
  return (
    closedManifold(new Mesh({ numProp: 3, vertProperties: verts, triVerts: ids })) ??
    closedManifold(new Mesh({ numProp: 3, vertProperties: vp, triVerts: tv }), true)
  );
}

function closedManifold(mesh: InstanceType<ManifoldToplevel['Mesh']>, merge = false): Manifold | null {
  const { Manifold } = getKernel();
  if (merge) mesh.merge();
  let m: Manifold;
  try {
    m = new Manifold(mesh);
  } catch {
    return null;
  }
  if (m.status() !== 'NoError' || m.isEmpty()) {
    m.delete();
    return null;
  }
  return m;
}

/** Binary STL of one or more manifolds (all in the same coordinate space). */
export function manifoldsToBinarySTL(manifolds: Manifold[]): Uint8Array {
  let triCount = 0;
  const meshes = manifolds.map((m) => {
    const g = m.getMesh();
    triCount += g.triVerts.length / 3;
    return g;
  });
  const buf = new ArrayBuffer(84 + triCount * 50);
  const dv = new DataView(buf);
  const header = 'MeshSlice binary STL';
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i));
  dv.setUint32(80, triCount, true);
  let off = 84;
  for (const g of meshes) {
    const np = g.numProp;
    const vp = g.vertProperties;
    const tv = g.triVerts;
    for (let t = 0; t < tv.length; t += 3) {
      const a = tv[t] * np;
      const b = tv[t + 1] * np;
      const c = tv[t + 2] * np;
      const ax = vp[a],
        ay = vp[a + 1],
        az = vp[a + 2];
      const bx = vp[b],
        by = vp[b + 1],
        bz = vp[b + 2];
      const cx = vp[c],
        cy = vp[c + 1],
        cz = vp[c + 2];
      const ux = bx - ax,
        uy = by - ay,
        uz = bz - az;
      const vx = cx - ax,
        vy = cy - ay,
        vz = cz - az;
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;
      dv.setFloat32(off, nx, true);
      dv.setFloat32(off + 4, ny, true);
      dv.setFloat32(off + 8, nz, true);
      dv.setFloat32(off + 12, ax, true);
      dv.setFloat32(off + 16, ay, true);
      dv.setFloat32(off + 20, az, true);
      dv.setFloat32(off + 24, bx, true);
      dv.setFloat32(off + 28, by, true);
      dv.setFloat32(off + 32, bz, true);
      dv.setFloat32(off + 36, cx, true);
      dv.setFloat32(off + 40, cy, true);
      dv.setFloat32(off + 44, cz, true);
      dv.setUint16(off + 48, 0, true);
      off += 50;
    }
  }
  return new Uint8Array(buf);
}

/** Binary STL of raw triangles (9 floats per triangle, no repair and no checks). */
export function trianglesToBinarySTL(positions: Float32Array): Uint8Array {
  const triCount = Math.floor(positions.length / 9);
  const buf = new ArrayBuffer(84 + triCount * 50);
  const dv = new DataView(buf);
  const header = 'MeshSlice binary STL';
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i));
  dv.setUint32(80, triCount, true);
  let off = 84;
  for (let t = 0; t < triCount; t++) {
    const o = t * 9;
    const ax = positions[o],
      ay = positions[o + 1],
      az = positions[o + 2];
    const bx = positions[o + 3],
      by = positions[o + 4],
      bz = positions[o + 5];
    const cx = positions[o + 6],
      cy = positions[o + 7],
      cz = positions[o + 8];
    const ux = bx - ax,
      uy = by - ay,
      uz = bz - az;
    const vx = cx - ax,
      vy = cy - ay,
      vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;
    dv.setFloat32(off, nx, true);
    dv.setFloat32(off + 4, ny, true);
    dv.setFloat32(off + 8, nz, true);
    dv.setFloat32(off + 12, ax, true);
    dv.setFloat32(off + 16, ay, true);
    dv.setFloat32(off + 20, az, true);
    dv.setFloat32(off + 24, bx, true);
    dv.setFloat32(off + 28, by, true);
    dv.setFloat32(off + 32, bz, true);
    dv.setFloat32(off + 36, cx, true);
    dv.setFloat32(off + 40, cy, true);
    dv.setFloat32(off + 44, cz, true);
    dv.setUint16(off + 48, 0, true);
    off += 50;
  }
  return new Uint8Array(buf);
}

/** True when the size matches the triangle count that a binary STL has in its header. */
export function isBinaryStl(data: Uint8Array): boolean {
  if (data.byteLength < 84) return false;
  return 84 + new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(80, true) * 50 === data.byteLength;
}

/** Read a binary or ASCII STL into triangle soup positions (3 floats per vertex). */
export function stlToPositions(data: Uint8Array): Float32Array {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (isBinaryStl(data)) {
    const n = dv.getUint32(80, true);
    const out = new Float32Array(n * 9);
    let off = 84;
    for (let i = 0; i < n; i++) {
      off += 12;
      for (let k = 0; k < 9; k++) {
        out[i * 9 + k] = dv.getFloat32(off, true);
        off += 4;
      }
      off += 2;
    }
    return out;
  }
  // ASCII STL
  const text = new TextDecoder().decode(data);
  const nums: number[] = [];
  const re = /vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    nums.push(parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]));
  }
  return new Float32Array(nums);
}
