import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { normalizeUpdateFeedUrl, readUpdateFeedUrl, saveUpdateFeedUrl } from '../electron/update-feed';
import { DEFAULT_UPDATE_FEED_URL, cleanReleaseText, releaseNoteLines } from '../src/shared/update';

let dir = '';
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ms-update-feed-'));
});
afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('main-owned update feed address', () => {
  test('nothing is saved at first, so the GitHub feed is used', async () => {
    expect(await readUpdateFeedUrl(dir)).toBe(DEFAULT_UPDATE_FEED_URL);
    expect(DEFAULT_UPDATE_FEED_URL).toBe('https://github.com/cabluvsmkm2009-source/MeshSlice/releases/latest/download/latest.json');
  });

  test('an https or localhost http address is saved and read back', async () => {
    expect(await saveUpdateFeedUrl(dir, '  https://updates.example.com/latest.json  ')).toBe(true);
    expect(await readUpdateFeedUrl(dir)).toBe('https://updates.example.com/latest.json');
    expect(await saveUpdateFeedUrl(dir, 'http://127.0.0.1:8780/latest.json')).toBe(true);
    expect(await readUpdateFeedUrl(dir)).toBe('http://127.0.0.1:8780/latest.json');
  });

  test('other addresses are refused and the old address stays', async () => {
    expect(await saveUpdateFeedUrl(dir, 'http://example.com/latest.json')).toBe(false);
    expect(await saveUpdateFeedUrl(dir, 'file:///etc/passwd')).toBe(false);
    expect(await saveUpdateFeedUrl(dir, '')).toBe(false);
    expect(await saveUpdateFeedUrl(dir, `https://example.com/${'a'.repeat(2100)}`)).toBe(false);
    expect(await readUpdateFeedUrl(dir)).toBe('http://127.0.0.1:8780/latest.json');
  });

  test('a damaged file read falls back to the GitHub feed address', async () => {
    const bad = path.join(dir, 'bad');
    await fs.mkdir(bad, { recursive: true });
    await fs.writeFile(path.join(bad, 'update-feed.json'), JSON.stringify({ url: 'http://evil.example/latest.json' }));
    expect(await readUpdateFeedUrl(bad)).toBe(DEFAULT_UPDATE_FEED_URL);
    expect(normalizeUpdateFeedUrl(42)).toBe('');
    expect(normalizeUpdateFeedUrl('  https://a.example/x  ')).toBe('https://a.example/x');
  });
});

describe('release notes as clean text', () => {
  test('markdown markers are removed from the text', () => {
    expect(cleanReleaseText('**Fixed**')).toBe('Fixed');
    expect(cleanReleaseText('See `notes` and [the guide](https://example.test/x)')).toBe('See notes and the guide');
    expect(cleanReleaseText('a *small* and __big__ change')).toBe('a small and big change');
    expect(cleanReleaseText('2 * 3 = 6')).toBe('2 * 3 = 6');
  });

  test('headings, list items and paragraphs become lines, and blank lines go away', () => {
    const notes = 'MeshSlice Studio 0.9.0\n\n**Fixed**\n- A clean line\n* Second item with **bold** text\n\n## Changed\nPlain line\n';
    expect(releaseNoteLines(notes)).toEqual([
      { kind: 'text', text: 'MeshSlice Studio 0.9.0' },
      { kind: 'heading', text: 'Fixed' },
      { kind: 'item', text: 'A clean line' },
      { kind: 'item', text: 'Second item with bold text' },
      { kind: 'heading', text: 'Changed' },
      { kind: 'text', text: 'Plain line' },
    ]);
    expect(releaseNoteLines('')).toEqual([]);
    expect(releaseNoteLines('\n  \n')).toEqual([]);
    for (const line of releaseNoteLines(notes)) expect(line.text).not.toContain('**');
  });
});
