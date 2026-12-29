import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cachedElectron } from '../scripts/electron-path';

const dirs: string[] = [];

async function fakeApp(version: string | null): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-electron-path-'));
  dirs.push(dir);
  const contents = path.join(dir, 'Electron.app', 'Contents');
  await fs.mkdir(path.join(contents, 'MacOS'), { recursive: true });
  await fs.writeFile(path.join(contents, 'MacOS', 'Electron'), '');
  if (version) {
    await fs.writeFile(
      path.join(contents, 'Info.plist'),
      `<plist><dict><key>CFBundleVersion</key>\n\t<string>${version}</string></dict></plist>`,
    );
  }
  return path.join(dir, 'Electron.app');
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

describe('cached Electron copy', () => {
  test('is used only when its version is the installed package version', async () => {
    const app = await fakeApp('45.8.2');
    expect(cachedElectron(app, '45.8.2')).toBe(path.join(app, 'Contents', 'MacOS', 'Electron'));
    expect(cachedElectron(app, '46.0.0')).toBeNull();
  });

  test('is not used when it is missing or its version cannot be read', async () => {
    expect(cachedElectron(await fakeApp(null), '45.8.2')).toBeNull();
    expect(cachedElectron('/no/such/Electron.app', '45.8.2')).toBeNull();
  });
});
