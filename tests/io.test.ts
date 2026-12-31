import { describe, expect, test } from 'bun:test';
import { parseModelFile } from '../src/renderer/io';

function binaryStl(triangles: number[][]): Uint8Array {
  const buf = new ArrayBuffer(84 + triangles.length * 50);
  const dv = new DataView(buf);
  const header = 'MeshSlice test STL';
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i));
  dv.setUint32(80, triangles.length, true);
  let off = 84;
  for (const tri of triangles) {
    dv.setFloat32(off, 0, true);
    dv.setFloat32(off + 4, 0, true);
    dv.setFloat32(off + 8, 1, true);
    for (let i = 0; i < 9; i++) dv.setFloat32(off + 12 + i * 4, tri[i], true);
    dv.setUint16(off + 48, 0, true);
    off += 50;
  }
  return new Uint8Array(buf);
}

const file = (name: string, ext: string, data: Uint8Array | string) => ({
  name,
  ext,
  data: typeof data === 'string' ? new TextEncoder().encode(data) : data,
});

describe('model file reader', () => {
  test('reads a binary STL as nine position floats', () => {
    const data = binaryStl([[0, 0, 0, 10, 0, 0, 0, 10, 0]]);
    const positions = parseModelFile(file('cube.stl', 'stl', data));
    expect([...positions]).toEqual([0, 0, 0, 10, 0, 0, 0, 10, 0]);
  });

  test('reads an ASCII STL triangle', () => {
    const text = [
      'solid cube',
      'facet normal 0 0 1',
      'outer loop',
      'vertex 0 0 0',
      'vertex 1 0 0',
      'vertex 0 1 0',
      'endloop',
      'endfacet',
      'endsolid cube',
    ].join('\n');
    const positions = parseModelFile(file('cube.stl', 'stl', text));
    expect(positions.length).toBe(9);
    expect([...positions]).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  });

  test('reads an OBJ triangle', () => {
    const text = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
    const positions = parseModelFile(file('triangle.obj', 'obj', text));
    expect(positions.length).toBe(9);
  });

  test('refuses an unknown file type with a clear message', () => {
    expect(() => parseModelFile(file('notes.txt', 'txt', 'hello'))).toThrow('Unsupported file type ".txt"');
  });

  test('an empty binary STL has no triangles', () => {
    expect(() => parseModelFile(file('empty.stl', 'stl', binaryStl([])))).toThrow('The file contains no triangles.');
  });
});
