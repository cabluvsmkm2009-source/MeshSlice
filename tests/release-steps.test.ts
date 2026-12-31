import { describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { feedIsSigned } from '../electron/feed-signature';
import { readUpdateTurn, turnFor } from '../electron/update-turn';
import type { ReleaseManifest } from '../scripts/release-manifest';
import { releaseProblems, signSteps, STEPS } from '../scripts/release-steps';
import { makeKey } from '../scripts/update-key-file';

describe('the turn of a copy', () => {
  test('stays the same for a version, and is kept on this computer', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ms-turn-'));
    try {
      const first = await readUpdateTurn(dir);
      const again = await readUpdateTurn(dir);
      for (const v of ['1.0.0', '1.0.1', '1.1.0']) expect(again(v)).toBe(first(v));
      await fs.writeFile(path.join(dir, 'update-turn.json'), 'damaged');
      const fresh = await readUpdateTurn(dir);
      expect((await readUpdateTurn(dir))('1.0.0')).toBe(fresh('1.0.0'));
      // A folder that cannot be written: last in the line.
      expect((await readUpdateTurn(path.join(dir, 'update-turn.json')))('1.0.0')).toBe(99);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('is spread evenly, and other copies go first for another version', () => {
    const ids = Array.from({ length: 5000 }, (_, i) => `copy-${i}`);
    const first = ids.filter((id) => turnFor(id, '1.0.0') < 10);
    expect(first.length).toBeGreaterThan(400);
    expect(first.length).toBeLessThan(600);
    expect(ids.every((id) => turnFor(id, '1.0.0') >= 0 && turnFor(id, '1.0.0') < 100)).toBe(true);
    expect(first.filter((id) => turnFor(id, '1.0.1') < 10).length).toBeLessThan(first.length / 2);
  });
});

describe('signing a release', () => {
  const systems = ['win-x64', 'linux-x64', 'mac-arm64', 'mac-x64'];
  const feed: ReleaseManifest = {
    version: '1.0.0',
    notes: 'New.',
    publishedAt: '2026-12-31T00:00:00.000Z',
    assets: Object.fromEntries(systems.map((s, i) => [s, { url: `./app-${s}`, sha256: `${i}`.repeat(64), size: 10 + i }])),
  };
  const files = systems.map((s, i) => ({ name: `app-${s}`, size: 10 + i, digest: `sha256:${`${i}`.repeat(64)}` }));

  test('needs the same files as GitHub built, for every system', () => {
    expect(releaseProblems(feed, '1.0.0', files)).toEqual([]);
    expect(releaseProblems(feed, '1.0.1', files)).toEqual(['The build is version 1.0.0, not 1.0.1.']);
    expect(releaseProblems(feed, '1.0.0', files.slice(1))).toEqual(['app-win-x64 is not in the release.']);
    const other = files.map((f, i) => (i === 2 ? { ...f, digest: `sha256:${'f'.repeat(64)}` } : f));
    expect(releaseProblems(feed, '1.0.0', other)).toEqual(['app-mac-arm64 in the release is not the file that was built.']);
    const { 'mac-x64': _, ...assets } = feed.assets;
    expect(releaseProblems({ ...feed, assets }, '1.0.0', files)).toEqual(['The build has nothing for mac-x64.']);
  });

  test('makes one signed feed for each step', () => {
    const key = makeKey();
    const steps = signSteps(feed, key.privateKey, [key.publicKey]) ?? [];
    expect(steps.map((s) => s.share)).toEqual(STEPS);
    for (const s of steps) {
      expect(JSON.parse(s.text)).toEqual({ ...feed, share: s.share });
      expect(feedIsSigned(s.text, s.signature, [key.publicKey])).toBe(true);
    }
    expect(signSteps(feed, key.privateKey, [makeKey().publicKey])).toBeNull();
  });
});
