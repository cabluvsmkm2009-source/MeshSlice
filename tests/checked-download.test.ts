import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkedDownload, ChecksumError } from '../scripts/checked-download';

const GOOD = 'the real file';
const SHA = crypto.createHash('sha256').update(GOOD).digest('hex');
let dir = '';
let dest = '';
let calls = 0;
const serve = (text: string) => async (_url: string, to: string) => {
  calls++;
  await fs.writeFile(to, text);
};

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-dl-'));
  dest = path.join(dir, 'cache', 'tool.zip');
  calls = 0;
});
afterEach(async () => fs.rm(dir, { recursive: true, force: true }));

describe('checked downloads', () => {
  test('keeps a file that matches and uses it again', async () => {
    expect(await checkedDownload('https://x/tool.zip', dest, SHA, serve(GOOD))).toBe(dest);
    expect(await checkedDownload('https://x/tool.zip', dest, SHA, serve(GOOD))).toBe(dest);
    expect(calls).toBe(1);
  });

  test('refuses and deletes a file that does not match', async () => {
    await expect(checkedDownload('https://x/tool.zip', dest, SHA, serve('changed'))).rejects.toBeInstanceOf(ChecksumError);
    expect(existsSync(dest)).toBe(false);
    expect(existsSync(`${dest}.part`)).toBe(false);
  });

  test('replaces a saved copy that does not match', async () => {
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, 'old copy');
    await checkedDownload('https://x/tool.zip', dest, SHA, serve(GOOD));
    expect(await fs.readFile(dest, 'utf8')).toBe(GOOD);
  });

  test('downloads nothing without a known checksum', async () => {
    await expect(checkedDownload('https://x/tool.zip', dest, undefined, serve(GOOD))).rejects.toBeInstanceOf(ChecksumError);
    expect(calls).toBe(0);
  });

  test('the installed Electron package lists every archive the package script needs', async () => {
    const root = path.join(import.meta.dir, '..', 'node_modules', 'electron');
    const { version } = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')) as { version: string };
    const sums = JSON.parse(await fs.readFile(path.join(root, 'checksums.json'), 'utf8')) as Record<string, string>;
    for (const id of ['win32-x64', 'linux-x64', 'darwin-arm64', 'darwin-x64']) {
      expect(sums[`electron-v${version}-${id}.zip`]).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});
