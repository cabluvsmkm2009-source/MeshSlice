// Triangles for the 3D view: smooth shading on round sides and hard edges where the surface bends.
import { joinEqualCorners } from './meshIndex';
import type { SolidMesh } from './lazySolid';

export interface ViewMesh {
  /** 9 numbers per triangle. */
  positions: Float32Array;
  /** Normal of each corner, same layout. */
  normals: Float32Array;
}

/** Sides that bend less than this look like one round surface. */
const CREASE = Math.PI / 5;

export function viewMesh({ positions, indices }: SolidMesh): ViewMesh {
  const corners = indices.length;
  const count = corners / 3;
  const out = new Float32Array(corners * 3);
  for (let i = 0; i < corners; i++) {
    const v = indices[i] * 3;
    out[i * 3] = positions[v];
    out[i * 3 + 1] = positions[v + 1];
    out[i * 3 + 2] = positions[v + 2];
  }
  const faces = new Float32Array(count * 3);
  for (let t = 0; t < count; t++) {
    const o = t * 9;
    const ux = out[o + 6] - out[o + 3],
      uy = out[o + 7] - out[o + 4],
      uz = out[o + 8] - out[o + 5];
    const vx = out[o] - out[o + 3],
      vy = out[o + 1] - out[o + 4],
      vz = out[o + 2] - out[o + 5];
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    faces[t * 3] = nx / len;
    faces[t * 3 + 1] = ny / len;
    faces[t * 3 + 2] = nz / len;
  }

  // Triangles around each corner. Corners at the same place count as one, also when the solid keeps them apart.
  const { ids, verts } = joinEqualCorners(positions);
  const start = new Uint32Array(verts.length / 3 + 1);
  for (let i = 0; i < corners; i++) start[ids[indices[i]] + 1]++;
  for (let v = 1; v < start.length; v++) start[v] += start[v - 1];
  const fill = start.slice();
  const around = new Uint32Array(corners);
  for (let i = 0; i < corners; i++) around[fill[ids[indices[i]]]++] = Math.floor(i / 3);

  const limit = Math.cos(CREASE);
  const normals = new Float32Array(corners * 3);
  for (let i = 0; i < corners; i++) {
    const own = Math.floor(i / 3) * 3;
    const fx = faces[own],
      fy = faces[own + 1],
      fz = faces[own + 2];
    const v = ids[indices[i]];
    let x = 0,
      y = 0,
      z = 0;
    for (let k = start[v]; k < start[v + 1]; k++) {
      const o = around[k] * 3;
      const nx = faces[o],
        ny = faces[o + 1],
        nz = faces[o + 2];
      if (nx * fx + ny * fy + nz * fz > limit) {
        x += nx;
        y += ny;
        z += nz;
      }
    }
    const len = Math.sqrt(x * x + y * y + z * z) || 1;
    normals[i * 3] = x / len;
    normals[i * 3 + 1] = y / len;
    normals[i * 3 + 2] = z / len;
  }
  return { positions: out, normals };
}
