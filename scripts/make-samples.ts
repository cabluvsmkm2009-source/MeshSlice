// Generates sample STL files in samples/ using the Manifold kernel.
import Module from 'manifold-3d';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setKernel } from '../src/core/kernel';
import { manifoldsToBinarySTL } from '../src/core/stl';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wasm = await Module({ locateFile: () => path.join(root, 'node_modules/manifold-3d/manifold.wasm') });
wasm.setup();
setKernel(wasm);
const { Manifold } = wasm;

await fs.mkdir(path.join(root, 'samples'), { recursive: true });

// 1. Plate with a hole and a boss: a small "bracket" test part.
const plate = Manifold.cube([60, 40, 6], true).translate([0, 0, 3]);
const hole = Manifold.cylinder(20, 6, 6, 48, true).translate([-18, 0, 3]);
const hole2 = Manifold.cylinder(20, 6, 6, 48, true).translate([18, 0, 3]);
const boss = Manifold.cylinder(14, 9, 9, 48, true).translate([0, 0, 10]);
const rounded = Manifold.cube([60, 40, 6], true)
  .translate([0, 0, 3])
  .minkowskiSum(Manifold.cylinder(1.5, 3, 3, 24, true))
  .translate([0, 0, 0]);
const bracket = rounded.subtract(hole).subtract(hole2).add(boss);
await fs.writeFile(path.join(root, 'samples/bracket.stl'), manifoldsToBinarySTL([bracket]));

// 2. Low-poly sphere to test Smooth.
const ball = Manifold.sphere(18, 20).translate([0, 0, 18]);
await fs.writeFile(path.join(root, 'samples/lowpoly-ball.stl'), manifoldsToBinarySTL([ball]));

// 3. Gear-like star (concentric infill shows well).
const star = Manifold.cube([40, 40, 8], true)
  .translate([0, 0, 4])
  .subtract(Manifold.cylinder(30, 14, 14, 48, true).translate([0, 0, 4]));
await fs.writeFile(path.join(root, 'samples/frame.stl'), manifoldsToBinarySTL([star]));

// 4. Pillar with a wide cap: the cap overhangs and needs supports.
const pillar = Manifold.cube([12, 12, 20], true).translate([0, 0, 10]);
const cap = Manifold.cube([46, 12, 8], true).translate([0, 0, 24]);
await fs.writeFile(path.join(root, 'samples/overhang.stl'), manifoldsToBinarySTL([pillar.add(cap)]));

// 5. Thin plate: shows gap fill lines between walls.
const thin = Manifold.cube([24, 2, 8], true).translate([0, 0, 4]);
await fs.writeFile(path.join(root, 'samples/thin-plate.stl'), manifoldsToBinarySTL([thin]));

console.log('Samples written to samples/');
