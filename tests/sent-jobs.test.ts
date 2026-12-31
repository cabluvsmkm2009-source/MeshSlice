import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { forgetSentJob, rememberSentJob, sentJobs } from '../electron/sent-jobs';

describe('jobs that were sent to a printer', () => {
  const dirs: string[] = [];
  const folder = async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-sent-'));
    dirs.push(dir);
    return dir;
  };
  afterEach(async () => {
    for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
  });

  test('a job is on the disk as soon as it is noted, once, and only the last 50 stay', async () => {
    const dir = await folder();
    expect(await sentJobs(dir)).toEqual([]);
    await rememberSentJob(dir, 'a');
    await rememberSentJob(dir, 'b');
    await rememberSentJob(dir, 'a');
    expect(await sentJobs(dir)).toEqual(['b', 'a']);
    for (let i = 0; i < 60; i++) await rememberSentJob(dir, `job${i}`);
    const list = await sentJobs(dir);
    expect(list.length).toBe(50);
    expect(list.at(-1)).toBe('job59');
  });

  test('jobs that go to several printers at the same time are all noted', async () => {
    const dir = await folder();
    await rememberSentJob(dir, 'old');
    await Promise.all([rememberSentJob(dir, 'a'), forgetSentJob(dir, 'old'), rememberSentJob(dir, 'b'), rememberSentJob(dir, 'c')]);
    expect((await sentJobs(dir)).sort()).toEqual(['a', 'b', 'c']);
  });

  test('a job that was held back is taken off the list', async () => {
    const dir = await folder();
    await rememberSentJob(dir, 'a');
    await rememberSentJob(dir, 'b');
    await forgetSentJob(dir, 'a');
    await forgetSentJob(dir, 'unknown');
    expect(await sentJobs(dir)).toEqual(['b']);
  });

  test('a damaged list is ignored, and a job without an id is refused', async () => {
    const dir = await folder();
    await fs.writeFile(path.join(dir, 'sent-jobs.json'), '{broken');
    expect(await sentJobs(dir)).toEqual([]);
    await expect(rememberSentJob(dir, 7)).rejects.toThrow('no id');
  });

  test('a job that cannot be noted is reported, so that it is not sent', async () => {
    await expect(rememberSentJob(path.join(await folder(), 'missing'), 'a')).rejects.toThrow();
  });
});
