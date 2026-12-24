import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { normalizeUpdateFeedUrl, readUpdateFeedUrl, saveUpdateFeedUrl } from '../electron/update-feed';

let dir = '';
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ms-update-feed-'));
});
afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('main-owned update feed address', () => {
  test('nothing is saved at first', async () => {
    expect(await readUpdateFeedUrl(dir)).toBe('');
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

  test('a damaged file read gives an empty address', async () => {
    const bad = path.join(dir, 'bad');
    await fs.mkdir(bad, { recursive: true });
    await fs.writeFile(path.join(bad, 'update-feed.json'), JSON.stringify({ url: 'http://evil.example/latest.json' }));
    expect(await readUpdateFeedUrl(bad)).toBe('');
    expect(normalizeUpdateFeedUrl(42)).toBe('');
    expect(normalizeUpdateFeedUrl('  https://a.example/x  ')).toBe('https://a.example/x');
  });
});
