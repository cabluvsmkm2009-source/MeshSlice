import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { textReachesDisk } from '../electron/page-storage';

describe('settings that must reach the disk', () => {
  const dirs: string[] = [];
  const storage = async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-storage-'));
    dirs.push(dir);
    await fs.mkdir(path.join(dir, 'leveldb'));
    await fs.writeFile(path.join(dir, 'leveldb', '000003.log'), 'older settings');
    return dir;
  };
  afterEach(async () => {
    for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
  });

  for (const encoding of ['latin1', 'utf16le'] as const) {
    test(`a text that is written after the flush is found (${encoding})`, async () => {
      const dir = await storage();
      const flush = () => void fs.appendFile(path.join(dir, 'leveldb', '000003.log'), Buffer.from('check1234', encoding));
      expect(await textReachesDisk(dir, 'check1234', flush, 2000)).toBe(true);
    });
  }
  test('a text that stays in memory is reported', async () => {
    expect(await textReachesDisk(await storage(), 'check1234', () => {}, 300)).toBe(false);
  });
  test('a folder that cannot be read says nothing', async () => {
    expect(await textReachesDisk(path.join(await storage(), 'missing'), 'check1234', () => {}, 300)).toBe(true);
  });
});
