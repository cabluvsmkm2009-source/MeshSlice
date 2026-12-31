import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assertOpenSize, MAX_OPEN_BYTES, readOpenedFiles } from '../electron/opened-files';

describe('opened files', () => {
  let dir = '';
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-open-'));
  });
  afterAll(() => fs.rm(dir, { recursive: true, force: true }));

  test('a small model is read with its name, extension, bytes and path', async () => {
    const p = path.join(dir, 'cube.STL');
    await fs.writeFile(p, 'solid cube');
    const [file] = await readOpenedFiles([p]);
    expect(file).toMatchObject({ name: 'cube.STL', ext: 'stl', path: p });
    expect(new TextDecoder().decode(file.data)).toBe('solid cube');
  });

  test('the limit is inclusive; one byte more throws before reading', () => {
    expect(() => assertOpenSize('big.stl', MAX_OPEN_BYTES)).not.toThrow();
    expect(() => assertOpenSize('big.stl', MAX_OPEN_BYTES + 1)).toThrow(
      'big.stl is larger than 1 GB. MeshSlice Studio cannot open a file this large.',
    );
  });
});
