// Calibration prints: small test shapes that show how the printer and the settings perform.
// Each tool is one solid, ready to center on the plate.
import type { Manifold } from 'manifold-3d';
import { getKernel } from './kernel';
import type { PrintSettings } from './types';

export interface CalibrationDef {
  id: string;
  label: string;
  /** What the test is for and how to read the result. */
  description: string;
  /** Guided settings applied when the test is added (optional). */
  recommended?: Partial<PrintSettings>;
  build: () => Manifold;
}

/** A box from its minimum corner and its size. */
function boxAt(minX: number, minY: number, minZ: number, w: number, d: number, h: number): Manifold {
  const { Manifold } = getKernel();
  return Manifold.cube([w, d, h], true).translate([minX + w / 2, minY + d / 2, minZ + h / 2]);
}

/** 30 x 30 x 10 mm solid block for the weight-based flow check. */
function flowBlock(): Manifold {
  return boxAt(-15, -15, 0, 30, 30, 10);
}

/** Four posts with growing gaps: strings between them show how well retraction works. */
function retractionTest(): Manifold {
  const { Manifold } = getKernel();
  // Post edges: -42..-34, -26..-18, -2..6, 34..42 -> gaps of 8, 16 and 28 mm.
  let solid = boxAt(-44, -9, 0, 88, 18, 1);
  for (const x of [-38, -22, 2, 38]) {
    solid = solid.add(Manifold.cylinder(22, 4, 4, 32, true).translate([x, 0, 12]));
  }
  return solid;
}

/** Six prongs tilted 20 to 70 degrees from vertical on a post. */
function overhangTest(): Manifold {
  const { Manifold } = getKernel();
  let solid = boxAt(-18, -21, 0, 36, 42, 2);
  solid = solid.add(boxAt(-12, -19, 2, 10, 38, 20));
  const angles = [20, 30, 40, 50, 60, 70];
  angles.forEach((deg, i) => {
    const y = -15 + i * 6;
    const len = 22;
    // Local +X becomes (sin deg, 0, cos deg): the prong rises out from the post at deg from vertical.
    const arm = Manifold.cube([len, 5, 4], true)
      .translate([len / 2, 0, 0])
      .rotate([0, deg - 90, 0])
      .translate([-5, y, 12]);
    solid = solid.add(arm);
  });
  return solid;
}

/** Three pairs of towers with 10, 20 and 30 mm bridges at the top. */
function bridgeTest(): Manifold {
  const gaps = [10, 20, 30];
  const rows = [-22, 0, 22];
  const parts = gaps.map((g, i) => {
    const y = rows[i];
    const left = boxAt(-23, y - 4, 0, 8, 8, 12);
    const right = boxAt(-15 + g, y - 4, 0, 8, 8, 12);
    const beam = boxAt(-23, y - 4, 12, 16 + g, 8, 3);
    return left.add(right).add(beam);
  });
  return parts.reduce((a, b) => a.add(b));
}

/** Five thin pads at the corners and the center of a 90 mm square. */
function firstLayerPads(): Manifold {
  const centers: [number, number][] = [
    [0, 0],
    [-35, -35],
    [35, -35],
    [-35, 35],
    [35, 35],
  ];
  const pads = centers.map(([x, y]) => boxAt(x - 10, y - 10, 0, 20, 20, 0.2));
  return pads.reduce((a, b) => a.add(b));
}

/** Six 10 mm tower sections, from 20 mm wide at the base to 10 mm at the top. */
function temperatureTower(): Manifold {
  const widths = [20, 18, 16, 14, 12, 10];
  const parts = widths.map((w, i) => boxAt(-w / 2, -w / 2, i * 10, w, w, 10));
  return parts.reduce((a, b) => a.add(b));
}

/** Thin square frame (1 mm walls) to measure wall width for the flow ratio. */
function flowRatioFrame(): Manifold {
  const outer = boxAt(-20, -15, 0, 40, 30, 2);
  const inner = boxAt(-19, -14, -1, 38, 28, 4);
  return outer.subtract(inner);
}

/** Six sharp-cornered tower sections (alternating 0/45 degrees) for pressure advance. */
function pressureAdvanceTower(): Manifold {
  const { Manifold } = getKernel();
  const widths = [16, 15, 14, 13, 12, 11];
  const parts = widths.map((w, i) =>
    Manifold.cube([w, w, 10], true)
      .rotate([0, 0, i % 2 === 0 ? 0 : 45])
      .translate([0, 0, i * 10 + 5]),
  );
  return parts.reduce((a, b) => a.add(b));
}

/** Tall 10 x 10 x 50 mm tower for the maximum volumetric flow test. */
function maxFlowTower(): Manifold {
  return boxAt(-6, -6, 0, 12, 12, 50);
}

/** Five 4 mm pins with holes that grow by 0.1 mm clearance per pair. */
function toleranceGauge(): Manifold {
  const { Manifold } = getKernel();
  const clearances = [0.1, 0.2, 0.3, 0.4, 0.5];
  let solid: Manifold | null = null;
  clearances.forEach((c, i) => {
    const x = -44 + i * 22;
    const block = boxAt(x - 7, -16, 0, 14, 14, 6);
    const hole = Manifold.cylinder(8, 2 + c / 2, 2 + c / 2, 40, true).translate([x, -9, 3]);
    const pin = Manifold.cylinder(10, 2, 2, 40, true).translate([x, 9, 5]);
    const part = block.subtract(hole).add(pin);
    solid = solid ? solid.add(part) : part;
  });
  return solid!.translate([0, 2.5, 0]);
}

/** Stepped tower with sharp corners and ring ledges for the input shaping test. */
function inputShapingTower(): Manifold {
  const widths = [22, 21, 20, 19, 18, 17];
  const parts = widths.map((w, i) => {
    const ledge = boxAt(-w / 2, -w / 2, i * 10, w, w, 8);
    const neck = boxAt(-(w - 6) / 2, -(w - 6) / 2, i * 10 + 8, w - 6, w - 6, 2);
    return ledge.add(neck);
  });
  return parts.reduce((a, b) => a.add(b));
}

export const CALIBRATION_TOOLS: CalibrationDef[] = [
  {
    id: 'flow-block',
    label: 'Flow test block',
    description:
      'A 30 × 30 × 10 mm solid block. Print it with 100% infill (Grid or Lines). The Print dialog shows Filament grams (PLA; for other materials use volume × density). Flow % = (Filament grams ÷ real weight in grams) × 100.',
    build: flowBlock,
  },
  {
    id: 'retraction-test',
    label: 'Retraction test',
    description:
      'Four 8 mm posts with 8, 16 and 28 mm gaps on a base. Look for strings between the posts. More retraction or a lower nozzle temperature reduces stringing.',
    build: retractionTest,
  },
  {
    id: 'overhang-test',
    label: 'Overhang test',
    description:
      'Six prongs tilted 20° to 70° from vertical on a post. Print without support. The steepest angle that prints clean is your overhang limit.',
    build: overhangTest,
  },
  {
    id: 'bridge-test',
    label: 'Bridge test',
    description:
      'Three bridges with 10, 20 and 30 mm gaps. Print without support and check the underside of the top bars. Cool more or slow the bridge for wider gaps.',
    build: bridgeTest,
  },
  {
    id: 'temperature-tower',
    label: 'Temperature tower',
    description:
      'A tower with six 10 mm sections (20, 18, 16, 14, 12 and 10 mm wide). Set Nozzle temp (for example 225 °C), Temp step (for example -5 °C) and Temp step height (10 mm) in the settings. The engine changes the nozzle temperature by one step at the start of each 10 mm section. Find the section with the best surface and strength.',
    build: temperatureTower,
  },
  {
    id: 'first-layer-pads',
    label: 'First-layer pads',
    description:
      'Five thin pads (20 × 20 × 0.2 mm) at the corners and center of a 90 mm square. The first layer of the pads is limited to 0.2 mm, so the test prints as one thin layer with your normal settings. Check that each pad sticks and looks smooth. Adjust the bed level or the Z offset where a pad is thin or loose.',
    build: firstLayerPads,
  },
  {
    id: 'flow-ratio',
    label: 'Flow ratio (wall)',
    description:
      'A thin 40 × 30 mm frame with 1 mm walls. Print it and measure the wall thickness with calipers at four sides. Flow ratio % = (average measured wall width ÷ Line width) × 100. Enter that value in Flow and print again to check. The guided settings use two perimeters, solid layers and no infill so the walls are clean to measure.',
    recommended: {
      perimeters: 2,
      infillDensity: 100,
      infillPattern: 'grid',
      bottomLayers: 4,
      topLayers: 4,
      support: false,
      adhesion: 'none',
    },
    build: flowRatioFrame,
  },
  {
    id: 'pressure-advance',
    label: 'Pressure advance tower',
    description:
      'Six 10 mm tall sharp-cornered sections, alternate sections turned 45°, total height 60 mm. Print it with Pressure advance at 0 and look at the corners. Then raise Pressure advance in steps (for example 0.02 for direct drive, 0.4 for Bowden) and print again. Keep the value where corners are sharp without gaps at the seam. For Klipper use the tower with the built-in tower test: set Temp step 0, and add height ranges in a modifier if you want to test several values on one print.',
    recommended: { pressureAdvance: 0, support: false, adhesion: 'none', infillDensity: 15 },
    build: pressureAdvanceTower,
  },
  {
    id: 'max-flow',
    label: 'Maximum flow tower',
    description:
      'A tall 12 × 12 × 50 mm tower printed at 100% infill. The guided settings turn the Max flow limit off. Print it at your normal speed, then raise Infill speed in steps and print again. When the top surface shows gaps, under-extrusion or the extruder skips, you are past the maximum flow. Max volumetric flow (mm³/s) ≈ speed (mm/s) × Line width (mm) × Layer height (mm). Enter a value a little below that in Max flow.',
    recommended: {
      maxVolumetricSpeed: 0,
      infillDensity: 100,
      infillPattern: 'grid',
      bottomLayers: 6,
      topLayers: 0,
      support: false,
      adhesion: 'none',
    },
    build: maxFlowTower,
  },
  {
    id: 'tolerance-gauge',
    label: 'Tolerance gauge',
    description:
      'Five 4 mm pins next to blocks with holes that grow by 0.1, 0.2, 0.3, 0.4 and 0.5 mm clearance. Print it, then try each pin in its hole. The smallest clearance that fits freely is the tolerance of your printer. Use it to set hole and peg sizes in your own parts.',
    recommended: { support: false, adhesion: 'none', perimeters: 2, infillDensity: 20 },
    build: toleranceGauge,
  },
  {
    id: 'input-shaping',
    label: 'Input shaping tower',
    description:
      'A stepped tower with sharp corners and ring ledges (about 60 mm tall). Print it at the speed and acceleration you use, then look at the corners for ringing or ghosting lines. Lower Acceleration or add input shaping in the printer firmware. Print again to compare. MeshSlice does not run an accelerometer test automatically.',
    recommended: { support: false, adhesion: 'skirt', infillDensity: 15 },
    build: inputShapingTower,
  },
];

/** Find a calibration test by id. */
export function findCalibration(id: string): CalibrationDef | undefined {
  return CALIBRATION_TOOLS.find((c) => c.id === id);
}

/** Build a calibration test. Unknown ids throw a clear error. */
export function buildCalibration(id: string): Manifold {
  const def = findCalibration(id);
  if (!def) throw new Error(`Unknown calibration test "${id}".`);
  const solid = def.build();
  if (!solid || solid.isEmpty()) throw new Error(`The calibration test "${def.label}" could not be built.`);
  return solid;
}
