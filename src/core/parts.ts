// Built-in part library: small useful shapes made from primitives with the Manifold kernel.
import type { Manifold } from 'manifold-3d';
import { getKernel } from './kernel';

export interface PartDef {
  id: string;
  label: string;
  description: string;
  build: () => Manifold;
}

/** A box from its minimum corner and its size. */
function boxAt(minX: number, minY: number, minZ: number, w: number, d: number, h: number): Manifold {
  const { Manifold } = getKernel();
  return Manifold.cube([w, d, h], true).translate([minX + w / 2, minY + d / 2, minZ + h / 2]);
}

function calibrationCube(): Manifold {
  return boxAt(-10, -10, 0, 20, 20, 20);
}

function openBox(): Manifold {
  const outer = boxAt(-45, -30, 0, 90, 60, 40);
  const inner = boxAt(-42.6, -27.6, 2.4, 85.2, 55.2, 45);
  return outer.subtract(inner);
}

function phoneStand(): Manifold {
  const { Manifold } = getKernel();
  const base = boxAt(-40, -48, 0, 80, 96, 5);
  const lip = boxAt(-40, -48, 0, 80, 6, 16);
  // Back rest leans back 16 degrees and sinks 2.4 mm into the base so the union is one solid.
  const rest = Manifold.cube([80, 6, 72], true).rotate([-16, 0, 0]).translate([0, 26, 38]);
  return base.add(lip).add(rest);
}

function penCup(): Manifold {
  const { Manifold } = getKernel();
  const outer = Manifold.cylinder(95, 37.5, 37.5, 64, true).translate([0, 0, 47.5]);
  const inner = Manifold.cylinder(100, 35.1, 35.1, 64, true).translate([0, 0, 2.4 + 50]);
  return outer.subtract(inner);
}

function cableClip(): Manifold {
  const { Manifold } = getKernel();
  const outer = Manifold.cylinder(10, 11, 11, 48, true);
  const inner = Manifold.cylinder(14, 5, 5, 32, true);
  const slot = boxAt(6.5, -3.25, -1, 10, 6.5, 12);
  return outer.subtract(inner).subtract(slot).translate([0, 0, 5]);
}

function wallHook(): Manifold {
  const { Manifold } = getKernel();
  const base = Manifold.cylinder(6, 22, 22, 48, true).translate([0, 0, 3]);
  const post = boxAt(-6, -6, 0, 12, 12, 58);
  const arm = boxAt(-6, -6, 52, 12, 46, 10);
  const tip = boxAt(-6, 30, 52, 12, 12, 20);
  return base.add(post).add(arm).add(tip);
}

function keychainTag(): Manifold {
  const { Manifold } = getKernel();
  const middle = boxAt(-12, -12, 0, 24, 24, 4);
  const left = Manifold.cylinder(4, 12, 12, 48, true).translate([-12, 0, 2]);
  const right = Manifold.cylinder(4, 12, 12, 48, true).translate([12, 0, 2]);
  const hole = Manifold.cylinder(10, 2.6, 2.6, 32, true).translate([-16, 0, 2]);
  return middle.add(left).add(right).subtract(hole);
}

export const PART_LIBRARY: PartDef[] = [
  { id: 'calibration-cube', label: 'Calibration cube', description: 'A 20 mm cube for flow and size checks.', build: calibrationCube },
  { id: 'open-box', label: 'Open box', description: 'A 90 × 60 × 40 mm tray with 2.4 mm walls.', build: openBox },
  { id: 'phone-stand', label: 'Phone stand', description: 'A desk stand for one phone, 80 mm wide.', build: phoneStand },
  { id: 'pen-cup', label: 'Pen cup', description: 'A round cup, 75 mm wide and 95 mm tall.', build: penCup },
  { id: 'cable-clip', label: 'Cable clip', description: 'A clip for one cable up to 10 mm thick.', build: cableClip },
  { id: 'wall-hook', label: 'Hook', description: 'A hook with a round base plate and a 40 mm arm.', build: wallHook },
  { id: 'keychain-tag', label: 'Keychain tag', description: 'A 48 × 24 × 4 mm tag with a 5 mm hole.', build: keychainTag },
];

/** Find a part in the library by id. */
export function findPart(id: string): PartDef | undefined {
  return PART_LIBRARY.find((p) => p.id === id);
}

/** Build a part from the library. Unknown ids throw a clear error. */
export function buildPart(id: string): Manifold {
  const def = findPart(id);
  if (!def) throw new Error(`Unknown part "${id}".`);
  const part = def.build();
  if (!part || part.isEmpty()) throw new Error(`The part "${def.label}" could not be built.`);
  return part;
}
