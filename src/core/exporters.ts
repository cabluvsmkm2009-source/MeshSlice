// Export helpers: OBJ text and safe file names for model export.
import type { Manifold } from 'manifold-3d';
import { manifoldPositions } from './stl';

export interface ObjModel {
  name: string;
  manifold: Manifold;
  /** When set to 'box', write box-projected texture coordinates (vt) for each face corner. */
  uv?: 'box';
}

const fmt = (v: number) => {
  const r = Math.round(v * 10000) / 10000;
  return Object.is(r, -0) ? '0' : String(r);
};

/** Make a file name that is safe on Windows, macOS and Linux (without extension). */
export function safeExportBaseName(name: string): string {
  const cleaned = String(name ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 80)
    .trim();
  return cleaned || 'model';
}

/** Write one or more solids as Wavefront OBJ text in millimeters (Z up). */
export function manifoldsToObj(models: ObjModel[]): string {
  const lines: string[] = ['# MeshSlice OBJ export', '# units: millimeters, Z up'];
  let offset = 1;
  let uvOffset = 1;
  for (const model of models) {
    const { positions, indices } = manifoldPositions(model.manifold);
    lines.push(`o ${(model.name || 'model').replace(/\s+/g, '_')}`);
    const count = positions.length / 3;
    for (let i = 0; i < count; i++) {
      lines.push(`v ${fmt(positions[i * 3])} ${fmt(positions[i * 3 + 1])} ${fmt(positions[i * 3 + 2])}`);
    }
    if (model.uv !== 'box') {
      for (let i = 0; i + 2 < indices.length; i += 3) {
        lines.push(`f ${indices[i] + offset} ${indices[i + 1] + offset} ${indices[i + 2] + offset}`);
      }
    } else {
      // Box projection: pick the face axis with the largest normal part, then map the other two axes to 0..1.
      let minX = Infinity,
        minY = Infinity,
        minZ = Infinity,
        maxX = -Infinity,
        maxY = -Infinity,
        maxZ = -Infinity;
      for (let i = 0; i < count; i++) {
        minX = Math.min(minX, positions[i * 3]);
        maxX = Math.max(maxX, positions[i * 3]);
        minY = Math.min(minY, positions[i * 3 + 1]);
        maxY = Math.max(maxY, positions[i * 3 + 1]);
        minZ = Math.min(minZ, positions[i * 3 + 2]);
        maxZ = Math.max(maxZ, positions[i * 3 + 2]);
      }
      const sx = Math.max(1e-6, maxX - minX),
        sy = Math.max(1e-6, maxY - minY),
        sz = Math.max(1e-6, maxZ - minZ);
      const uvOf = (vi: number, axis: number): [number, number] => {
        const x = positions[vi * 3],
          y = positions[vi * 3 + 1],
          z = positions[vi * 3 + 2];
        if (axis === 2) return [(x - minX) / sx, (y - minY) / sy];
        if (axis === 1) return [(x - minX) / sx, (z - minZ) / sz];
        return [(y - minY) / sy, (z - minZ) / sz];
      };
      for (let i = 0; i + 2 < indices.length; i += 3) {
        const a = indices[i],
          b = indices[i + 1],
          c = indices[i + 2];
        const ax = positions[b * 3] - positions[a * 3],
          ay = positions[b * 3 + 1] - positions[a * 3 + 1],
          az = positions[b * 3 + 2] - positions[a * 3 + 2];
        const bx = positions[c * 3] - positions[a * 3],
          by = positions[c * 3 + 1] - positions[a * 3 + 1],
          bz = positions[c * 3 + 2] - positions[a * 3 + 2];
        const nx = Math.abs(ay * bz - az * by),
          ny = Math.abs(az * bx - ax * bz),
          nz = Math.abs(ax * by - ay * bx);
        const axis = nz >= nx && nz >= ny ? 2 : ny >= nx ? 1 : 0;
        const uv = [uvOf(a, axis), uvOf(b, axis), uvOf(c, axis)];
        for (const [u, v] of uv) lines.push(`vt ${fmt(u)} ${fmt(v)}`);
        lines.push(`f ${a + offset}/${uvOffset} ${b + offset}/${uvOffset + 1} ${c + offset}/${uvOffset + 2}`);
        uvOffset += 3;
      }
    }
    offset += count;
  }
  return `${lines.join('\n')}\n`;
}
