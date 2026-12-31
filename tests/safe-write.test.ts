import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { writeErrorText, writeFileSafe } from '../electron/safe-write';

describe('writing a file a person picked', () => {
  let dir = '';
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-safe-write-'));
  });
  afterAll(() => fs.rm(dir, { recursive: true, force: true }));

  test('makes a new file and replaces an old one, with nothing left behind', async () => {
    const file = path.join(dir, 'a.meshslice');
    await writeFileSafe(file, 'one');
    await writeFileSafe(file, new Uint8Array([116, 119, 111]));
    expect(await fs.readFile(file, 'utf8')).toBe('two');
    expect(await fs.readdir(dir)).toEqual(['a.meshslice']);
  });

  test('a full disk leaves the earlier file whole and says so in plain words', async () => {
    const file = path.join(dir, 'full.meshslice');
    await fs.writeFile(file, 'the earlier project');
    const open = fs.open;
    const spy = spyOn(fs, 'open').mockImplementation((async (...args: Parameters<typeof open>) => {
      const handle = await open(...args);
      handle.writeFile = async () => {
        await handle.write('half');
        throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
      };
      return handle;
    }) as typeof open);
    try {
      await expect(writeFileSafe(file, 'the new project')).rejects.toThrow('The disk is full');
    } finally {
      spy.mockRestore();
    }
    expect(await fs.readFile(file, 'utf8')).toBe('the earlier project');
    expect((await fs.readdir(dir)).filter((n) => n.includes('.part'))).toEqual([]);
  });

  test.skipIf(process.platform === 'win32')('keeps a link and the access rights', async () => {
    const file = path.join(dir, 'real.gcode');
    const link = path.join(dir, 'link.gcode');
    await fs.writeFile(file, 'old', { mode: 0o600 });
    await fs.symlink(file, link);
    await writeFileSafe(link, 'new');
    expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
    expect(await fs.readFile(file, 'utf8')).toBe('new');
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
  });

  test('a folder that allows edits but not new files keeps the old file and explains why', async () => {
    const file = path.join(dir, 'locked.meshslice');
    await fs.writeFile(file, 'the earlier project');
    const spy = spyOn(fs, 'open').mockRejectedValue(Object.assign(new Error('EACCES: permission denied, open'), { code: 'EACCES' }));
    try {
      await expect(writeFileSafe(file, 'new project')).rejects.toThrow(
        'You do not have permission to change files in this folder. Pick another folder.',
      );
    } finally {
      spy.mockRestore();
    }
    expect(await fs.readFile(file, 'utf8')).toBe('the earlier project');
    expect((await fs.readdir(dir)).filter((n) => n.includes('.part'))).toEqual([]);
  });

  test('permission errors use plain words', () => {
    expect(writeErrorText(Object.assign(new Error('EACCES'), { code: 'EACCES' }))).toContain('do not have permission');
  });

  test('other errors keep their text', () => {
    expect(writeErrorText(new Error('no such folder'))).toBe('no such folder');
  });
});
