// The Linux installer script with a tiny stand-in for the app, in a home folder of its own.
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test.skipIf(process.platform === 'win32')('uninstalling removes the app and leaves the files of the person', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'meshslice-linux-setup-'));
  try {
    const stage = path.join(home, 'stage', 'MeshSlice');
    fs.mkdirSync(path.join(stage, 'resources', 'app'), { recursive: true });
    fs.writeFileSync(path.join(stage, 'meshslice'), '#!/bin/sh\n');
    fs.writeFileSync(path.join(stage, 'two words.txt'), '');
    fs.writeFileSync(path.join(stage, 'resources', 'app', 'main.js'), '');
    const tar = spawnSync('tar', ['-czf', '-', 'MeshSlice'], { cwd: path.dirname(stage) });
    const run = path.join(home, 'setup.run');
    fs.writeFileSync(run, Buffer.concat([fs.readFileSync('scripts/linux-installer.sh'), tar.stdout]));
    const setup = (folder: string, ...args: string[]) => {
      const res = spawnSync('sh', [run, ...args], { env: { ...process.env, HOME: home, MESHSLICE_INSTALL_DIR: folder }, encoding: 'utf8' });
      expect({ status: res.status, stderr: res.stderr }).toEqual({ status: 0, stderr: '' });
    };

    const shared = path.join(home, 'my models');
    fs.mkdirSync(shared);
    fs.writeFileSync(path.join(shared, 'mine.stl'), 'mine');
    setup(shared);
    expect(fs.existsSync(path.join(shared, 'resources', 'app', 'main.js'))).toBe(true);
    setup(shared, '--uninstall');
    expect(fs.readdirSync(shared)).toEqual(['mine.stl']);
    expect(fs.existsSync(path.join(home, '.local', 'bin', 'meshslice'))).toBe(false);

    // A folder with only the app goes completely, and a second uninstall is no error.
    const own = path.join(home, 'own');
    setup(own);
    setup(own, '--uninstall');
    expect(fs.existsSync(own)).toBe(false);
    setup(own, '--uninstall');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
