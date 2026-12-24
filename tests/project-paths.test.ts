import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isKnownProject, isProjectPath, readKnownProjects, rememberProject } from '../electron/project-paths';

let dir = '';
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ms-project-paths-'));
});
afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('known project paths', () => {
  test('only project file names are accepted', () => {
    expect(isProjectPath('/home/me/part.meshslice')).toBe(true);
    expect(isProjectPath('/home/me/part.JSON')).toBe(true);
    expect(isProjectPath('/etc/passwd')).toBe(false);
    expect(isProjectPath('/home/me/notes.txt')).toBe(false);
    expect(isProjectPath('')).toBe(false);
  });

  test('a project is known only after the user picked it in a dialog', async () => {
    const part = path.join(dir, 'part.meshslice');
    expect(await isKnownProject(dir, part)).toBe(false);
    await rememberProject(dir, part);
    expect(await isKnownProject(dir, part)).toBe(true);
    expect(await isKnownProject(dir, path.join(dir, 'other.meshslice'))).toBe(false);
    expect(await readKnownProjects(dir)).toEqual([path.resolve(part)]);
  });

  test('a path without a project extension is never remembered', async () => {
    const secret = path.join(dir, 'secret.txt');
    await rememberProject(dir, secret);
    expect(await isKnownProject(dir, secret)).toBe(false);
    expect(await readKnownProjects(dir)).toEqual([path.resolve(dir, 'part.meshslice')]);
  });
});
