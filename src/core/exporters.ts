// Export helpers: OBJ text and safe file names for model export.
import type { Manifold } from 'manifold-3d';
import { manifoldPositions } from './stl';

export interface ObjModel {
  name: string;
  manifold: Manifold;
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
  for (const model of models) {
    const { positions, indices } = manifoldPositions(model.manifold);
    lines.push(`o ${(model.name || 'model').replace(/\s+/g, '_')}`);
    const count = positions.length / 3;
    for (let i = 0; i < count; i++) {
      lines.push(`v ${fmt(positions[i * 3])} ${fmt(positions[i * 3 + 1])} ${fmt(positions[i * 3 + 2])}`);
    }
    for (let i = 0; i + 2 < indices.length; i += 3) {
      lines.push(`f ${indices[i] + offset} ${indices[i + 1] + offset} ${indices[i + 2] + offset}`);
    }
    offset += count;
  }
  return lines.join('\n') + '\n';
}
