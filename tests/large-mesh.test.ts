import { afterAll, beforeAll, expect, test } from 'bun:test';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { resolveElectron } from '../scripts/electron-path';

// Models with hundreds of thousands of triangles, on the JavaScript engine the app runs on. Bun allows far
// more arguments in one call than Electron does, so code that passes a whole mesh as arguments only fails there.

const root = path.resolve(import.meta.dir, '..');
let dir = '';

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-large-'));
});
afterAll(() => fs.rm(dir, { recursive: true, force: true }));

const BALL = `
/** A closed ball of 2 * n * (n - 1) triangles as triangle soup. */
function ball(n: number, r = 20): Float32Array {
  const at = (i: number, j: number) => {
    const a = (Math.PI * i) / n;
    const b = (2 * Math.PI * (j % n)) / n;
    const s = i === 0 || i === n ? 0 : Math.sin(a);
    return [r * s * Math.cos(b), r * s * Math.sin(b), r - r * Math.cos(a)];
  };
  const out: number[] = [];
  const add = (...p: number[][]) => { for (const q of p) out.push(q[0], q[1], q[2]); };
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    if (i < n - 1) add(at(i, j), at(i + 1, j + 1), at(i + 1, j));
    if (i > 0) add(at(i, j), at(i, j + 1), at(i + 1, j + 1));
  }
  return Float32Array.from(out);
}
const SIDE = 400;
const TRIANGLES = 2 * SIDE * (SIDE - 1);
`;

/** Run TypeScript in Electron's own Node mode and return what it prints. Imports start at the project root. */
async function inElectron(name: string, code: string): Promise<string> {
  const outfile = path.join(dir, `${name}.cjs`);
  await build({
    stdin: { contents: BALL + code, resolveDir: root, loader: 'ts' },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    logLevel: 'silent',
  });
  try {
    const { stdout } = await promisify(execFile)(await resolveElectron(), [outfile], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    return stdout.trim();
  } catch (err) {
    // The bundle is one long line of source, so report only the reason.
    throw new Error(/^\w*Error: .*$/m.exec((err as { stderr?: string }).stderr ?? '')?.[0] ?? String(err));
  }
}

for (const engine of ['orca', 'prusaslicer'] as const) {
  test(`a plate file for ${engine} holds every triangle of a very detailed model`, async () => {
    const out = await inElectron(
      engine,
      `
      import { inflateRawSync } from 'node:zlib';
      import { buildPlate3mf } from './electron/three-mf';
      import { DEFAULT_SETTINGS } from './src/core/types';
      const soup = ball(SIDE);
      const stl = Buffer.alloc(84 + (soup.length / 9) * 50);
      stl.writeUInt32LE(soup.length / 9, 80);
      for (let i = 0; i < soup.length; i++) stl.writeFloatLE(soup[i], 84 + Math.floor(i / 9) * 50 + 12 + (i % 9) * 4);
      const zip = buildPlate3mf({ engine: '${engine}', objects: [{ name: 'ball', stl: new Uint8Array(stl) }], blockers: [], settings: DEFAULT_SETTINGS });
      const name = zip.indexOf('3D/3dmodel.model');
      const head = name - 30;
      const start = name + zip.readUInt16LE(head + 26) + zip.readUInt16LE(head + 28);
      const raw = zip.subarray(start, start + zip.readUInt32LE(head + 18));
      const xml = (zip.readUInt16LE(head + 8) === 8 ? inflateRawSync(raw) : raw).toString('utf8');
      console.log(xml.split('<triangle ').length - 1 === TRIANGLES ? 'all there' : 'triangles are missing');
    `,
    );
    expect(out).toBe('all there');
  });
}

test('a very detailed model with an extra flap is repaired', async () => {
  const out = await inElectron(
    'repair',
    `
    import { analyzeMesh, meshProblemParts, repairTriangleSoup } from './src/core/repair';
    const soup = ball(SIDE);
    const mid = 9 * SIDE * SIDE;
    // A third triangle on an edge that already has two.
    const flap = [...soup.subarray(mid, mid + 6), 0, 0, 20];
    const open = new Float32Array(soup.length + 9);
    open.set(soup);
    open.set(flap, soup.length);
    const fixed = repairTriangleSoup(open);
    // The flap goes, and the hole it can leave is filled, so no part of the ball is lost.
    const whole = fixed && fixed.positions.length / 9 >= TRIANGLES && meshProblemParts(analyzeMesh(fixed.positions)).length === 0;
    console.log(whole && fixed.removedTriangles === 1 ? 'repaired' : JSON.stringify({ ...fixed, positions: 0 }));
  `,
  );
  expect(out).toBe('repaired');
});
