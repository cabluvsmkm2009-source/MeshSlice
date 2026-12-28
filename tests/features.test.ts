import { beforeAll, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { setKernel, getKernel } from '../src/core/kernel';
import { slice } from '../src/core/slicer';
import { parseGcode } from '../src/core/parseGcode';
import { deserializeProject, sanitizeSettings, serializeProject } from '../src/core/project';
import { expandTemplate, mergeStartTemplate, planEndTemplateUpdate } from '../src/core/gcode';
import { evaluateExpression, renderTemplate } from '../src/core/templateExpr';
import { buildConfigIni, buildOrcaProfiles } from '../electron/external-slicer';
import { DEFAULT_SETTINGS, FEATURE_COLORS, FLAVOR_END_GCODE, FLAVOR_START_GCODE, type Feature, type PrintSettings } from '../src/core/types';
import {
  MATERIAL_PRESETS,
  MAX_RECENT_PRINTERS,
  PRINTER_PRESETS,
  addRecentPrinter,
  flavorTemplates,
  hasPrinterEndGcode,
  hasPrinterStartGcode,
  isStockEndGcode,
  isStockStartGcode,
  printerChoices,
  printerMatches,
  stockEndGcode,
  stockStartGcode,
} from '../src/core/presets';
import { BRAND_START_GCODE } from '../src/core/brandTemplates';
import { PRUSA_END_GCODE, PRUSA_START_GCODE } from '../src/core/prusaTemplates';

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

function cube(size: [number, number, number], at: [number, number, number]) {
  return getKernel().Manifold.cube(size, true).translate(at);
}

const S: PrintSettings = { ...DEFAULT_SETTINGS };
const obj = (m: ReturnType<typeof cube>) => [{ id: 'a', name: 'part', manifold: m }];

/** X/Y bounds of extruding moves, optionally only inside one ";TYPE:" block name. */
function boundsOf(gcode: string, typeFilter?: string): { minX: number; maxX: number; minZ: number; maxZ: number } {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  let x = 0, y = 0, z = 0;
  let type = '';
  for (const line of gcode.split('\n')) {
    if (line.startsWith(';TYPE:')) type = line.slice(6).trim();
    if (!/^G[01] /.test(line)) continue;
    let e = 0;
    for (const p of line.split(' ')) {
      const v = parseFloat(p.slice(1));
      if (p[0] === 'X') x = v;
      else if (p[0] === 'Y') y = v;
      else if (p[0] === 'Z') z = v;
      else if (p[0] === 'E') e = v;
    }
    if (!line.startsWith('G1 ') || e <= 0) continue;
    if (typeFilter && type !== typeFilter) continue;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  return { minX, maxX, minZ, maxZ };
}

describe('brim and adhesion', () => {
  test('brim prints loops around the part on the first layer only', () => {
    const part = cube([20, 20, 4], [110, 110, 2]);
    const res = slice(obj(part), { ...S, adhesion: 'brim', brimWidth: 4, layerHeight: 0.2, firstLayerHeight: 0.2 });
    expect(res.gcode).toContain(';TYPE:Brim');
    expect(res.gcode).not.toContain(';TYPE:Skirt');
    const b = boundsOf(res.gcode, 'Brim');
    // 20 mm cube plus a 4 mm brim: edges reach about 10 + 4 = 14 mm from the centre.
    expect(b.minX).toBeLessThanOrEqual(110 - 13.5);
    expect(b.maxX).toBeGreaterThanOrEqual(110 + 13.5);
    expect(b.maxZ).toBeCloseTo(0.2, 5);
  });

  test('adhesion none prints no skirt and no brim', () => {
    const part = cube([20, 20, 4], [110, 110, 2]);
    const res = slice(obj(part), { ...S, adhesion: 'none' });
    expect(res.gcode).not.toContain(';TYPE:Skirt');
    expect(res.gcode).not.toContain(';TYPE:Brim');
  });

  test('brim width is rounded to the nearest line, not up past the set value', () => {
    const part = cube([20, 20, 4], [110, 110, 2]);
    const res = slice(obj(part), { ...S, adhesion: 'brim', brimWidth: 1, layerHeight: 0.2, firstLayerHeight: 0.2 });
    const brim = extrusionMoves(res.gcode).filter((m) => m.type === 'Brim');
    expect(brim.length).toBeGreaterThan(0);
    // Distance of the outer brim loop centreline from the 10 mm half-width wall.
    const reach = Math.max(...brim.map((m) => Math.max(Math.abs(m.x - 110), Math.abs(m.y - 110)) - 10));
    expect(reach).toBeGreaterThan(0.4);
    expect(reach).toBeLessThanOrEqual(1.0 + 1e-6);
  });

  test('brim does not overlap a second object', () => {
    const a = cube([20, 20, 4], [100, 110, 2]); // x 90..110
    const b = cube([20, 20, 4], [121, 110, 2]); // x 111..131: a 1 mm gap, so the 3 mm brims meet
    const res = slice(
      [
        { id: 'a', name: 'a', manifold: a },
        { id: 'b', name: 'b', manifold: b },
      ],
      { ...S, adhesion: 'brim', brimWidth: 3 },
    );
    expect(res.gcode).toContain(';TYPE:Brim');
    expect(res.gcode.includes('NaN')).toBe(false);
    const brim = extrusionMoves(res.gcode).filter((m) => m.type === 'Brim');
    expect(brim.length).toBeGreaterThan(0);
    const inA = (m: ExtrusionMove) => m.x > 90.2 && m.x < 109.8 && m.y > 100.2 && m.y < 119.8;
    const inB = (m: ExtrusionMove) => m.x > 111.2 && m.x < 130.8 && m.y > 100.2 && m.y < 119.8;
    // Each object's brim is clipped at the other object: no brim move ends inside either part.
    expect(brim.some((m) => inA(m) || inB(m))).toBe(false);
  });

  test('overlapping parts share one brim with no brim inside the model', () => {
    const a = cube([20, 20, 4], [100, 110, 2]); // x 90..110
    const b = cube([20, 20, 4], [110, 110, 2]); // x 100..120: 10 mm overlap
    const res = slice(
      [
        { id: 'a', name: 'a', manifold: a },
        { id: 'b', name: 'b', manifold: b },
      ],
      { ...S, adhesion: 'brim', brimWidth: 3 },
    );
    expect(res.gcode).not.toContain('NaN');
    const brim = extrusionMoves(res.gcode).filter((m) => m.type === 'Brim');
    expect(brim.length).toBeGreaterThan(0);
    // Footprint is x 90..120, y 100..120. No brim move is inside it.
    const inside = (m: ExtrusionMove) => m.x > 90.2 && m.x < 119.8 && m.y > 100.2 && m.y < 119.8;
    expect(brim.some(inside)).toBe(false);
    // Brim reaches the outside of the merged footprint (3 mm wide, width rounded to lines).
    expect(Math.min(...brim.map((m) => m.x))).toBeLessThanOrEqual(90 - 3 + 0.5);
    expect(Math.max(...brim.map((m) => m.x))).toBeGreaterThanOrEqual(120 + 3 - 0.5);
  });
});

describe('supports', () => {
  // A pillar with a wide cap: the cap overhangs on both sides.
  const part = () => cube([12, 12, 20], [110, 110, 10]).add(cube([46, 12, 8], [110, 110, 24]));

  test('overhang gets support columns from the bed up to the overhang', () => {
    const res = slice(obj(part()), {
      ...S,
      support: true,
      supportOverhangAngle: 50,
      supportDensity: 20,
      supportInterfaceLayers: 3,
      layerHeight: 0.2,
      firstLayerHeight: 0.2,
      skirtLoops: 0,
    });
    expect(res.gcode).toContain(';TYPE:Support');
    const b = boundsOf(res.gcode, 'Support');
    // Support sits under the cap, well outside the 12 mm pillar.
    expect(b.minX).toBeLessThan(110 - 20);
    expect(b.maxX).toBeGreaterThan(110 + 20);
    // It stops below the cap (top of the cap is 28 mm; support stays below 20 mm).
    expect(b.maxZ).toBeGreaterThan(18);
    expect(b.maxZ).toBeLessThanOrEqual(20.0);
    expect(b.minZ).toBeCloseTo(0.2, 5);
    expect(res.gcode.includes('NaN')).toBe(false);
  });

  test('no supports when the option is off', () => {
    const res = slice(obj(part()), { ...S, support: false });
    expect(res.gcode).not.toContain(';TYPE:Support');
  });

  test('steep walls below the overhang angle need no support', () => {
    // A box has vertical walls; nothing should be supported.
    const res = slice(obj(cube([20, 20, 10], [110, 110, 5])), { ...S, support: true });
    expect(res.gcode).not.toContain(';TYPE:Support');
  });

  test('support keeps the gap to the model walls', () => {
    const res = slice(obj(part()), {
      ...S,
      support: true,
      supportOverhangAngle: 50,
      supportInterfaceLayers: 2,
      skirtLoops: 0,
      layerHeight: 0.2,
      firstLayerHeight: 0.2,
    });
    const b = boundsOf(res.gcode, 'Support');
    const capMin = 110 - 23;
    const pillarMax = 110 + 6;
    // Support starts outside the pillar plus the 0.8 mm gap.
    expect(b.minX).toBeLessThan(capMin + 2);
    expect(b.maxX).toBeGreaterThan(110 + 6 + 0.8);
    expect(pillarMax).toBeLessThan(b.maxX);
  });

  const treeS = (): PrintSettings => ({
    ...S,
    support: true,
    supportStyle: 'tree',
    supportOverhangAngle: 50,
    supportInterfaceLayers: 3,
    layerHeight: 0.2,
    firstLayerHeight: 0.2,
    skirtLoops: 0,
  });

  test('tree support prints branches from the bed to the overhang', () => {
    const res = slice(obj(part()), treeS());
    expect(res.gcode).toContain(';TYPE:Support');
    expect(res.gcode).toContain(';support_style=tree');
    expect(res.gcode.includes('NaN')).toBe(false);
    const b = boundsOf(res.gcode, 'Support');
    // Branches stand on the bed and stop below the cap.
    expect(b.minZ).toBeCloseTo(0.2, 5);
    expect(b.maxZ).toBeGreaterThan(18);
    expect(b.maxZ).toBeLessThanOrEqual(20);
    // Branches grow beside the 12 mm pillar (x 104..116), not through it.
    expect(b.minX).toBeGreaterThan(116);
    expect(b.maxX).toBeLessThan(125);
  });

  test('tree branches merge into a thicker trunk at the bottom', () => {
    const moves = extrusionMoves(slice(obj(part()), treeS()).gcode).filter((m) => m.type === 'Support');
    const zs = [...new Set(moves.map((m) => +m.z.toFixed(3)))].sort((a, b) => a - b);
    const widthAt = (z: number) => {
      const xs = moves.filter((m) => Math.abs(m.z - z) < 1e-3).flatMap((m) => [m.x0, m.x]);
      return Math.max(...xs) - Math.min(...xs);
    };
    expect(moves.length).toBeGreaterThan(0);
    expect(widthAt(zs[0])).toBeGreaterThan(widthAt(zs[zs.length - 1]) + 0.5);
  });

  test('grid is the default support style and has no tree header', () => {
    const res = slice(obj(part()), { ...S, support: true, layerHeight: 0.2, firstLayerHeight: 0.2, skirtLoops: 0 });
    expect(res.gcode).toContain(';TYPE:Support');
    expect(res.gcode).not.toContain('support_style');
    // A saved project keeps the tree style; a bad value falls back to grid.
    expect(DEFAULT_SETTINGS.supportStyle).toBe('grid');
    expect(sanitizeSettings({ ...S, supportStyle: 'tree' }).supportStyle).toBe('tree');
    expect(sanitizeSettings({ ...S, supportStyle: 'bogus' as PrintSettings['supportStyle'] }).supportStyle).toBe('grid');
  });

  test('preview parser knows the Support feature', () => {
    const res = slice(obj(part()), { ...S, support: true, layerHeight: 0.2, firstLayerHeight: 0.2 });
    const p = parseGcode(res.gcode);
    // Find a vertex colour that matches the support colour.
    const hex = FEATURE_COLORS.Support;
    const target = [
      parseInt(hex.slice(1, 3), 16) / 255,
      parseInt(hex.slice(3, 5), 16) / 255,
      parseInt(hex.slice(5, 7), 16) / 255,
    ];
    let found = false;
    for (let i = 0; i < p.colors.length; i += 3) {
      if (
        Math.abs(p.colors[i] - target[0]) < 1e-3 &&
        Math.abs(p.colors[i + 1] - target[1]) < 1e-3 &&
        Math.abs(p.colors[i + 2] - target[2]) < 1e-3
      ) {
        found = true;
        break;
      }
    }
    expect(found).toBe(true);
  });
});

interface ExtrusionMove {
  layer: number;
  type: string;
  z: number;
  /** Start and end of the move. */
  x0: number;
  y0: number;
  x: number;
  y: number;
}

/** Every extruding move with its layer, Z height and the active ";TYPE:" feature. */
function extrusionMoves(gcode: string): ExtrusionMove[] {
  const out: ExtrusionMove[] = [];
  let layer = -1;
  let type = '';
  let z = 0;
  let x = 0;
  let y = 0;
  for (const line of gcode.split('\n')) {
    if (line.startsWith(';TYPE:')) type = line.slice(6).trim();
    else if (line.startsWith(';LAYER:')) layer = parseInt(line.slice(7), 10);
    else if (line.startsWith(';Z:')) z = parseFloat(line.slice(3));
    else if (/^G[01] /.test(line)) {
      let e = 0;
      let nx = x;
      let ny = y;
      for (const p of line.split(' ')) {
        const v = parseFloat(p.slice(1));
        if (p[0] === 'X') nx = v;
        else if (p[0] === 'Y') ny = v;
        else if (p[0] === 'E') e = v;
      }
      if (line.startsWith('G1 X') && e > 0) out.push({ layer, type, z, x0: x, y0: y, x: nx, y: ny });
      x = nx;
      y = ny;
    }
  }
  return out;
}

describe('objects of different heights', () => {
  test('a short object keeps its own top layer and solid top beside a tall object', () => {
    const tall = cube([20, 20, 20], [50, 110, 10]);
    const short = cube([8, 8, 4], [150, 110, 2]);
    const res = slice(
      [
        { id: 'tall', name: 'tall', manifold: tall },
        { id: 'short', name: 'short', manifold: short },
      ],
      { ...S, skirtLoops: 0, layerHeight: 0.2, firstLayerHeight: 0.3, perimeters: 2, topLayers: 5, bottomLayers: 4, infillDensity: 20 },
    );
    expect(res.gcode.includes('NaN')).toBe(false);
    const moves = extrusionMoves(res.gcode);
    const shortMoves = moves.filter((m) => m.x > 140);
    const tallMoves = moves.filter((m) => m.x < 70);

    // The short object prints all 20 of its layers up to 4.1 mm; the tall one to 20.1 mm.
    const shortZ = new Set(shortMoves.map((m) => Number(m.z.toFixed(3))));
    expect(shortZ.size).toBe(20);
    expect(Math.max(...shortMoves.map((m) => m.z))).toBeCloseTo(4.1, 3);
    expect(Math.max(...tallMoves.map((m) => m.z))).toBeCloseTo(20.1, 3);

    // The top 5 layers of the short object (from 3.3 mm up) are solid, not infill.
    const shortTop = shortMoves.filter((m) => m.z > 3.15);
    expect(shortTop.length).toBeGreaterThan(0);
    expect(shortTop.some((m) => m.type === 'Solid')).toBe(true);
    expect(shortTop.every((m) => m.type !== 'Infill')).toBe(true);
    // The short object still uses infill in its middle layers.
    expect(shortMoves.filter((m) => m.z > 1.5 && m.z < 3.1).some((m) => m.type === 'Infill')).toBe(true);

    // The tall object keeps its own top: solid from 19.3 mm up, infill below.
    const tallTop = tallMoves.filter((m) => m.z > 19.25);
    expect(tallTop.length).toBeGreaterThan(0);
    expect(tallTop.some((m) => m.type === 'Solid')).toBe(true);
    expect(tallTop.every((m) => m.type !== 'Infill')).toBe(true);
    expect(tallMoves.some((m) => m.type === 'Infill')).toBe(true);
  });
});

describe('wall paths: gap fill, wall order, seam', () => {
  test('thin walls get dense gap-fill paths and no second fill', () => {
    // 2.0 mm wall with 2 x 0.45 mm perimeters leaves a 0.2 mm strip inside.
    const thin = cube([20, 2.0, 10], [110, 110, 5]);
    const res = slice(obj(thin), { ...S, perimeters: 2, gapFill: true, infillDensity: 20 });
    expect(res.gcode).toContain(';TYPE:Gap-Fill');
    // The whole inner region is thin, so no solid or infill line may fill it again.
    expect(res.gcode).not.toContain(';TYPE:Solid');
    expect(res.gcode).not.toContain(';TYPE:Infill');
    const off = slice(obj(thin), { ...S, perimeters: 2, gapFill: false, infillDensity: 20 });
    expect(off.gcode).not.toContain(';TYPE:Gap-Fill');
    expect(off.gcode).toContain(';TYPE:Solid');
    // Both variants put about the same plastic in the part: gap fill prints the real thin-wall
    // width, so it fits the strip instead of overfilling it.
    expect(Math.abs(res.stats.filamentMm - off.stats.filamentMm) / off.stats.filamentMm).toBeLessThan(0.25);
  });

  test('thick parts do not use gap fill', () => {
    const res = slice(obj(cube([20, 20, 10], [110, 110, 5])), { ...S, gapFill: true });
    expect(res.gcode).not.toContain(';TYPE:Gap-Fill');
  });

  test('thin wall attached to a thick body gets gap fill', () => {
    // 20 mm block (x 90..110) with a 2 mm wide leg (x 78..92) joining it.
    const part = cube([20, 20, 10], [100, 110, 5]).add(cube([14, 2, 10], [85, 110, 5]));
    const on = slice(obj(part), { ...S, perimeters: 2, gapFill: true, infillDensity: 20 });
    const gap = extrusionMoves(on.gcode).filter((m) => m.type === 'Gap-Fill');
    expect(gap.length).toBeGreaterThan(0);
    // Gap fill reaches into the thin leg, left of the block walls.
    expect(gap.some((m) => m.x < 89)).toBe(true);
    // The thick block still gets normal solid and infill lines.
    expect(on.gcode).toContain(';TYPE:Infill');
    expect(on.gcode).toContain(';TYPE:Solid');
    expect(on.gcode.includes('NaN')).toBe(false);
    const off = slice(obj(part), { ...S, perimeters: 2, gapFill: false, infillDensity: 20 });
    expect(off.gcode).not.toContain(';TYPE:Gap-Fill');
  });

  test('wall order changes which wall prints first', () => {
    const part = cube([20, 20, 4], [110, 110, 2]);
    const innerFirst = slice(obj(part), { ...S, wallOrder: 'inner-first' }).gcode;
    const outerFirst = slice(obj(part), { ...S, wallOrder: 'outer-first' }).gcode;
    expect(innerFirst.indexOf(';TYPE:Wall-Inner')).toBeGreaterThan(-1);
    expect(innerFirst.indexOf(';TYPE:Wall-Inner')).toBeLessThan(innerFirst.indexOf(';TYPE:Wall-Outer'));
    expect(outerFirst.indexOf(';TYPE:Wall-Outer')).toBeLessThan(outerFirst.indexOf(';TYPE:Wall-Inner'));
  });

  test('aligned seam starts at one point on every layer; random seam moves', () => {
    const part = cube([20, 20, 4], [110, 110, 2]);
    const outerSeamPoints = (seamPosition: 'aligned' | 'nearest' | 'random'): Set<string> => {
      const res = slice(obj(part), { ...S, seamPosition, layerHeight: 0.2, firstLayerHeight: 0.2 });
      const first = new Map<number, string>();
      for (const m of extrusionMoves(res.gcode)) {
        if (m.type !== 'Wall-Outer' || first.has(m.layer)) continue;
        // Where the first outer-wall move starts is the seam of this layer.
        first.set(m.layer, `${m.x0.toFixed(2)},${m.y0.toFixed(2)}`);
      }
      return new Set(first.values());
    };
    expect(outerSeamPoints('aligned').size).toBe(1);
    expect(outerSeamPoints('random').size).toBeGreaterThan(1);
    for (const seamPosition of ['aligned', 'nearest', 'random'] as const) {
      const res = slice(obj(part), { ...S, seamPosition });
      expect(res.gcode).toContain(';TYPE:Wall-Outer');
      expect(res.gcode.includes('NaN')).toBe(false);
    }
  });
});

describe('time estimate', () => {
  test('higher acceleration gives a shorter estimate', () => {
    const part = cube([30, 30, 10], [110, 110, 5]);
    const slow = slice(obj(part), { ...S, acceleration: 500 });
    const fast = slice(obj(part), { ...S, acceleration: 5000 });
    expect(fast.stats.timeSec).toBeLessThan(slow.stats.timeSec);
    expect(fast.stats.timeSec).toBeGreaterThan(1);
  });

  test('faster print speeds give a shorter estimate', () => {
    const part = cube([30, 30, 10], [110, 110, 5]);
    const slow = slice(obj(part), { ...S, wallSpeed: 30, infillSpeed: 40, solidSpeed: 40 });
    const fast = slice(obj(part), { ...S, wallSpeed: 90, infillSpeed: 150, solidSpeed: 120 });
    expect(fast.stats.timeSec).toBeLessThan(slow.stats.timeSec);
  });

  test('acceleration changes the estimate on the same G-code paths', () => {
    const part = cube([20, 20, 10], [110, 110, 5]);
    const a = slice(obj(part), { ...S, acceleration: 1000 });
    const b = slice(obj(part), { ...S, acceleration: 4000 });
    expect(a.stats.extrudedMm).toBeCloseTo(b.stats.extrudedMm, 6);
    expect(a.stats.timeSec).toBeGreaterThan(b.stats.timeSec);
  });
});

describe('start and end G-code templates', () => {
  test('placeholders expand from settings', () => {
    const lines = expandTemplate('M104 S{nozzle_temp}\nM140 S{bed_temp}\n; {unknown}', { ...S, nozzleTemp: 230, bedTemp: 70 });
    expect(lines[0]).toBe('M104 S230');
    expect(lines[1]).toBe('M140 S70');
    expect(lines[2]).toBe('; {unknown}');
  });

  test('template expressions: math, conditions and profile values', () => {
    // Math with a profile value: the first layer temperature is nozzleTemp.
    expect(expandTemplate('M104 S{first_layer_temperature[0] - 10} ; probe temp', S)).toEqual(['M104 S205 ; probe temp']);
    expect(expandTemplate('G1 X{10 + 2 * 5} Y{(10 - 2) / 4} Z{max(1, min(3, 5))}', S)).toEqual(['G1 X20 Y2 Z3']);

    // Inline if/else/endif, as in the MK3S+ flow line.
    const flow = 'M221 S{if layer_height<0.075}100{else}95{endif} ; set flow';
    expect(expandTemplate(flow, { ...S, layerHeight: 0.2 })).toEqual(['M221 S95 ; set flow']);
    expect(expandTemplate(flow, { ...S, layerHeight: 0.05 })).toEqual(['M221 S100 ; set flow']);

    // Multi-line if block with comparisons, and/or/not.
    const block = [
      '{if first_layer_bed_temperature[0] > 60 and not initial_tool}',
      'G0 Z70 F480 ; high bed',
      '{else}',
      'G0 Z40 F480 ; normal bed',
      '{endif}',
    ].join('\n');
    expect(expandTemplate(block, { ...S, bedTemp: 80 })).toEqual(['G0 Z70 F480 ; high bed']);
    expect(expandTemplate(block, { ...S, bedTemp: 60 })).toEqual(['G0 Z40 F480 ; normal bed']);
    // Nested conditions work, and an empty branch removes the line.
    expect(renderTemplate('{if true}A{if false}B{else}C{endif}D{endif}', {})).toBe('ACD');
    expect(expandTemplate('G1 X1\n{if false}G1 X2{endif}\nG1 X3', S)).toEqual(['G1 X1', 'G1 X3']);

    // Profile values in brackets, scalar and indexed.
    const profile = expandTemplate(
      'M862.1 P[nozzle_diameter] ; nozzle\nM104 S[first_layer_temperature]\nM555 X{print_bed_min[0]} Y{print_bed_min[1]} W{print_bed_max[0]} H{print_bed_max[1]}\nT{initial_tool}',
      { ...S, nozzle: 0.6, nozzleTemp: 230, bedX: 300, bedY: 250 },
    );
    expect(profile).toEqual(['M862.1 P0.6 ; nozzle', 'M104 S230', 'M555 X0 Y0 W300 H250', 'T0']);
  });

  test('template expressions: ternary, strings and unknown values', () => {
    const values = { filament_type: ['PETG'], filament_abrasive: [0], nozzle_high_flow: [1] };
    expect(renderTemplate('M104 S{filament_type[0] == "PETG" ? 240 : 215}', values)).toBe('M104 S240');
    expect(
      renderTemplate('M862.1 P0.4 A{(filament_abrasive[0] ? 1 : 0)} F{(nozzle_high_flow[0] ? 1 : 0)}', values),
    ).toBe('M862.1 P0.4 A0 F1');
    expect(renderTemplate('G1 E{-(filament_type[0] == "FLEX" ? 4 : 2)} F2400', values)).toBe('G1 E-2 F2400');
    expect(evaluateExpression('10 / 4', {})).toBe(2.5);
    expect(evaluateExpression('not (1 > 2)', {})).toBe(true);
    expect(evaluateExpression('min(2, 5, 1)', {})).toBe(1);

    // Unknown values and bad expressions stay as written; a bad condition takes the else branch.
    expect(renderTemplate('M104 S{unknown_temp}\nM104 S[unknown_setting]\n{1 +}', {})).toBe(
      'M104 S{unknown_temp}\nM104 S[unknown_setting]\n{1 +}',
    );
    expect(renderTemplate('{if unknown_setting > 1}YES{else}NO{endif}', {})).toBe('NO');
    // The layer-change placeholders are still resolved later by the post-processor.
    expect(expandTemplate('; layer {layer} z {layer_z}', S)).toEqual(['; layer {layer} z {layer_z}']);
  });

  test('custom start and end G-code land in the right place', () => {
    const part = cube([10, 10, 2], [110, 110, 1]);
    const res = slice(obj(part), {
      ...S,
      startGcode: 'M104 S{nozzle_temp} ; custom-start\nG28 ; custom-home',
      endGcode: 'M104 S0 ; custom-end\nM84 ; custom-off',
    });
    const g = res.gcode;
    expect(g).toContain('M104 S215 ; custom-start');
    expect(g).toContain('G28 ; custom-home');
    expect(g).toContain('M104 S0 ; custom-end');
    // Start code comes before the first layer, end code after the last layer.
    expect(g.indexOf('custom-start')).toBeLessThan(g.indexOf(';LAYER:0'));
    expect(g.indexOf('custom-end')).toBeGreaterThan(g.indexOf(';LAYER:'));
    // The default homing of the default template is gone.
    expect(g).not.toContain('wait for nozzle');
    // End code is the tail of the file.
    expect(g.trim().split('\n').slice(-1)[0]).toContain('custom-off');
  });

  test('default start G-codes prime the nozzle on the front edge', () => {
    for (const flavor of ['marlin', 'klipper', 'reprap'] as const) {
      const res = slice(obj(cube([10, 10, 2], [110, 110, 1])), {
        ...S,
        flavor,
        startGcode: FLAVOR_START_GCODE[flavor],
      });
      const g = res.gcode;
      const prime = 'G1 X110 Y3 Z0.3 F1500 E6 ; prime line';
      expect(g).toContain(prime);
      // Prime runs after homing and before the first layer.
      expect(g.indexOf(prime)).toBeGreaterThan(g.indexOf('G28 ; home all axes'));
      expect(g.indexOf(prime)).toBeLessThan(g.indexOf(';LAYER:0'));
      // Wait for the nozzle comes after homing, so the nozzle is not hot while homing.
      expect(g.indexOf('M109 S215')).toBeGreaterThan(g.indexOf('G28 ; home all axes'));
      // Extruder is reset after priming, so the first layer extrusion is not offset.
      expect(g.lastIndexOf('G92 E0 ; reset extruder')).toBeGreaterThan(g.indexOf(prime));
      // The start code has no probe or mesh command: a printer without a probe is safe.
      const start = g.slice(0, g.indexOf(';LAYER:0'));
      expect(start).not.toContain('G29');
      expect(start).not.toContain('M420');
      expect(start).not.toContain('BED_MESH');
    }
  });

  test('bed mesh option adds the right command to the start G-code', () => {
    const part = obj(cube([10, 10, 2], [110, 110, 1]));
    const startOf = (g: string) => g.slice(0, g.indexOf(';LAYER:0'));
    const meshLines = (g: string) =>
      startOf(g).split('\n').filter((l) => /^(M420|G29|BED_MESH)/.test(l));

    // Off (the default): no mesh command in any flavor.
    for (const flavor of ['marlin', 'klipper', 'reprap'] as const) {
      const g = slice(part, { ...S, flavor, startGcode: FLAVOR_START_GCODE[flavor] }).gcode;
      expect(meshLines(g)).toEqual([]);
    }

    // Marlin: M420 S1 loads the saved mesh, G29 probes each print.
    const mLoad = slice(part, { ...S, bedMesh: 'load' }).gcode;
    expect(meshLines(mLoad)).toEqual(['M420 S1 ; load saved bed mesh']);
    const start = startOf(mLoad);
    const at = start.indexOf('M420 S1');
    // After homing and the bed wait, before the nozzle wait and the prime line.
    expect(at).toBeGreaterThan(start.indexOf('G28 ; home all axes'));
    expect(at).toBeGreaterThan(start.indexOf('M190 S60 ; wait for bed'));
    expect(at).toBeLessThan(start.indexOf('M109 S215 ; wait for nozzle'));
    expect(at).toBeLessThan(start.indexOf('prime line'));
    const mProbe = slice(part, { ...S, bedMesh: 'probe' }).gcode;
    expect(meshLines(mProbe)).toEqual(['G29 ; probe the bed mesh']);
    expect(mProbe.indexOf('G29 ; probe the bed mesh')).toBeGreaterThan(mProbe.indexOf('M190 S60 ; wait for bed'));
    expect(mProbe.indexOf('G29 ; probe the bed mesh')).toBeLessThan(mProbe.indexOf('M109 S215 ; wait for nozzle'));

    // Klipper: BED_MESH_PROFILE LOAD=default loads, BED_MESH_CALIBRATE probes; no Marlin mesh commands.
    const kLoad = slice(part, { ...S, flavor: 'klipper', startGcode: FLAVOR_START_GCODE.klipper, bedMesh: 'load' }).gcode;
    expect(meshLines(kLoad)).toEqual(['BED_MESH_PROFILE LOAD=default ; load saved bed mesh']);
    expect(kLoad.indexOf('BED_MESH_PROFILE LOAD=default')).toBeGreaterThan(kLoad.indexOf('TEMPERATURE_WAIT SENSOR=heater_bed MINIMUM=60 ; wait for bed'));
    expect(kLoad.indexOf('BED_MESH_PROFILE LOAD=default')).toBeLessThan(kLoad.indexOf('M109 S215 ; wait for nozzle'));
    const kProbe = slice(part, { ...S, flavor: 'klipper', startGcode: FLAVOR_START_GCODE.klipper, bedMesh: 'probe' }).gcode;
    expect(meshLines(kProbe)).toEqual(['BED_MESH_CALIBRATE ; probe the bed mesh']);
    expect(kProbe).not.toContain('M420');
    expect(kProbe).not.toContain('G29');

    // RepRap: no load command; probe uses G29.
    const rLoad = slice(part, { ...S, flavor: 'reprap', startGcode: FLAVOR_START_GCODE.reprap, bedMesh: 'load' }).gcode;
    expect(meshLines(rLoad)).toEqual([]);
    expect(rLoad).not.toContain('M420');
    const rProbe = slice(part, { ...S, flavor: 'reprap', startGcode: FLAVOR_START_GCODE.reprap, bedMesh: 'probe' }).gcode;
    expect(meshLines(rProbe)).toEqual(['G29 ; probe the bed mesh']);

    // A custom start template: after G28 when there is no bed wait, else at the end.
    const custom = slice(part, { ...S, startGcode: 'G28 ; my-home\nM104 S200', bedMesh: 'load' }).gcode;
    const lines = startOf(custom).split('\n');
    expect(lines[lines.indexOf('G28 ; my-home') + 1]).toBe('M420 S1 ; load saved bed mesh');
    const noHome = slice(part, { ...S, startGcode: 'M104 S200 ; only-heat', bedMesh: 'load' }).gcode;
    const noHomeStart = startOf(noHome);
    expect(noHomeStart.indexOf('M420 S1 ; load saved bed mesh')).toBeGreaterThan(noHomeStart.indexOf('M104 S200 ; only-heat'));
    expect(noHomeStart.indexOf('M420 S1 ; load saved bed mesh')).toBeLessThan(noHomeStart.indexOf('G21 ; millimeters'));

    // A pre-sliced external profile gets the same start G-code, and saved projects keep the value.
    const ini = buildConfigIni('prusaslicer', { ...S, bedMesh: 'load' });
    expect(ini).toContain('M420 S1 ; load saved bed mesh');
    expect(sanitizeSettings({ ...S, bedMesh: 'probe' }).bedMesh).toBe('probe');
    expect(sanitizeSettings({ ...S, bedMesh: 'bogus' }).bedMesh).toBe('off');
  });

  test('update start template replaces stock lines and keeps custom lines', () => {
    const stock = FLAVOR_START_GCODE.marlin;
    // Text saved by an older version: the stock lines without the prime line and lift.
    const oldStock = stock
      .split('\n')
      .filter((l) => !/prime line|lift before printing/.test(l))
      .join('\n');
    expect(oldStock).not.toContain('prime line');
    const plain = mergeStartTemplate(oldStock, stock);
    expect(plain.matched).toBeGreaterThan(0);
    expect(plain.kept).toBe(0);
    expect(plain.gcode).toBe(stock);

    // Custom lines added by the user stay, after the new stock lines.
    const withCustom = oldStock + '\nM420 S1 ; my-mesh\nM109 S200 ; my-wait';
    const merged = mergeStartTemplate(withCustom, stock);
    expect(merged.kept).toBe(2);
    expect(merged.gcode).toBe(stock + '\nM420 S1 ; my-mesh\nM109 S200 ; my-wait');
    expect(merged.gcode).toContain('G1 X110 Y3 Z0.3 F1500 E6 ; prime line');

    // A line edited by the user is kept as a custom line and is not replaced.
    const edited = oldStock.replace('M104 S{nozzle_temp} ; set nozzle temp', 'M104 S{nozzle_temp} ; my nozzle') + '\nM109 S180 ; custom';
    const editedMerge = mergeStartTemplate(edited, stock);
    expect(editedMerge.gcode).toBe(stock + '\nM104 S{nozzle_temp} ; my nozzle\nM109 S180 ; custom');

    // A template with no stock line is left alone, so a fully custom start code is safe.
    const customOnly = 'M104 S200 ; custom-start\nG28 ; custom-home';
    expect(mergeStartTemplate(customOnly, stock)).toEqual({ gcode: customOnly, matched: 0, kept: 0 });

    // Merged text slices with the prime line and the bed mesh command.
    const g = slice(obj(cube([10, 10, 2], [110, 110, 1])), { ...S, startGcode: merged.gcode, bedMesh: 'load' }).gcode;
    const start = g.slice(0, g.indexOf(';LAYER:0'));
    expect(start).toContain('G1 X110 Y3 Z0.3 F1500 E6 ; prime line');
    expect(start).toContain('M420 S1 ; load saved bed mesh');
    expect(start).toContain('M420 S1 ; my-mesh');
  });

  test('old stock end G-code can be updated to the per-model Prusa end template', () => {
    const stock = stockEndGcode('marlin', 'prusa-mk4');
    const old = FLAVOR_END_GCODE.marlin;
    // A saved flavor end on a Prusa preset is still stock, but not the current per-model stock.
    expect(isStockEndGcode(old)).toBe(true);
    expect(hasPrinterEndGcode('marlin', 'prusa-mk4')).toBe(true);
    const plan = planEndTemplateUpdate(old, stock, isStockEndGcode(old));
    expect(plan.oldStock).toBe(true);
    expect(plan.canUpdate).toBe(true);
    expect(plan.gcode).toBe(stock);
    // Current stock needs no update. Brand presets without their own end use the flavor end.
    expect(planEndTemplateUpdate(stock, stock, true).canUpdate).toBe(false);
    expect(hasPrinterEndGcode('klipper', 'voron-350')).toBe(false);
    expect(stockEndGcode('klipper', 'voron-350')).toBe(FLAVOR_END_GCODE.klipper);
    // Custom text with old stock lines has no current stock lines, so Restore defaults is the way out.
    const customOld = old + '\nM117 done';
    const noMerge = planEndTemplateUpdate(customOld, stock, isStockEndGcode(customOld));
    expect(noMerge.oldStock).toBe(false);
    expect(noMerge.canUpdate).toBe(false);
    // Custom end text that contains current stock lines merges and keeps the custom line after them.
    const edited = 'M117 done\n' + stock;
    const merged = planEndTemplateUpdate(edited, stock, isStockEndGcode(edited));
    expect(merged.oldStock).toBe(false);
    expect(merged.canUpdate).toBe(true);
    expect(merged.gcode).toBe(stock + '\nM117 done');
  });

  test('Prusa presets use their own start G-code from the PrusaSlicer profiles', () => {
    const models: Record<string, string> = {
      'prusa-mk4': 'MK4',
      'prusa-mk4s': 'MK4S',
      'prusa-mk3s': 'MK3S',
      'prusa-mini': 'MINI',
      'prusa-xl': 'XL',
      'prusa-core-one': 'COREONE',
      'prusa-core-one-l': 'COREONEL',
      'prusa-core-one-indx': 'COREONEINDX',
    };
    const endMarkers: Record<string, string> = {
      'prusa-mk4': 'M593 X T2 F0 ; disable input shaping',
      'prusa-mk4s': 'M593 X T2 F0 ; disable input shaping',
      'prusa-mk3s': 'M221 S100 ; reset flow',
      'prusa-mini': 'M569 S1 X Y ; reset to stealthchop for X Y',
      'prusa-xl': 'M142 S36 ; reset heatbreak target temp',
      'prusa-core-one': 'G1 X242 Y211 F10200 ; park',
      'prusa-core-one-l': 'M107 P3 ; turn off bed fan',
      'prusa-core-one-indx': 'M77 ; stop print timer',
    };
    for (const [id, model] of Object.entries(models)) {
      const p = PRINTER_PRESETS.find((x) => x.id === id)!;
      expect(p.patch.flavor).toBe('marlin');
      expect(p.patch.startGcode).toBe(PRUSA_START_GCODE[id]);
      expect(p.patch.endGcode).toBe(PRUSA_END_GCODE[id]);
      const t = p.patch.startGcode!;
      expect(t).toContain(`M862.3 P "${model}" ; printer model check`);
      if (id === 'prusa-core-one-indx') expect(t).toContain('M862.1 T0 P{nozzle_diameter[0]} ; nozzle check');
      else expect(t).toContain('M862.1 P[nozzle_diameter]');
      // MK3S+ firmware uses the older checks and has no M862.5 line.
      if (id !== 'prusa-mk3s') expect(t).toContain('M862.5 P2');
      // The templates use only simple expressions; values MeshSlice has no data for stay out.
      for (const bad of ['first_layer_print', 'filament_type', 'machine_max_acceleration', 'idle_temperature']) {
        expect(t).not.toContain(bad);
      }
      // Slice a small cube in the middle of the bed: the start G-code lands before layer 0,
      // and every placeholder in it is replaced.
      const part = obj(cube([10, 10, 2], [p.patch.bedX! / 2, p.patch.bedY! / 2, 1]));
      const g = slice(part, { ...S, ...p.patch }).gcode;
      const start = g.slice(0, g.indexOf(';LAYER:0'));
      expect(start).toContain(`M862.3 P "${model}"`);
      // MK3S+ and MINI+ profiles have no print area command; the other presets use the full bed.
      if (!['prusa-mk3s', 'prusa-mini'].includes(id)) {
        expect(start).toContain(`M555 X0 Y0 W${p.patch.bedX} H${p.patch.bedY}`);
      }
      if (id === 'prusa-mk4') expect(start).toContain('G29 A ; activate mbl');
      if (id === 'prusa-mk3s') expect(start).toContain('G28 W ; home all without mesh bed level');
      if (id === 'prusa-mini') expect(start).toContain('G29 ; mesh bed leveling');
      if (id === 'prusa-core-one') expect(start).toContain('G29 P9 X208 Y-2.5 W32 H4');
      // Every expression and profile value is resolved in the sliced start G-code.
      expect(start).not.toMatch(/\{[^}]*\}/);
      expect(start).not.toMatch(/\[[A-Za-z_][A-Za-z0-9_]*\]/);
      expect(start).toContain(id === 'prusa-core-one-indx' ? 'M862.1 T0 P0.4' : 'M862.1 P0.4');
      expect(start).toContain('M140 S60');
      expect(start).toMatch(/M104( T0)? S215/);
      // The Marlin flavor still writes its mode lines once.
      expect(g.split('G21 ; millimeters').length - 1).toBe(1);
      // The per-model end G-code is at the end of the file and uses the model's park and reset lines.
      const end = g.slice(g.lastIndexOf(';end of print'));
      expect(end).toContain(endMarkers[id]);
      expect(end).toContain('M104');
      expect(end).not.toMatch(/\{[^}]*\}/);
      expect(end).not.toMatch(/\[[A-Za-z_][A-Za-z0-9_]*\]/);
    }
    // The CORE One L and INDX start templates carry their exact model checks and firmware versions.
    const coreL = PRUSA_START_GCODE['prusa-core-one-l'];
    expect(coreL).toContain('M862.3 P "COREONEL"');
    expect(coreL).toContain('M115 U6.5.7+12836');
    expect(coreL).not.toContain('"COREONE"');
    const indx = PRUSA_START_GCODE['prusa-core-one-indx'];
    expect(indx).toContain('M862.3 P "COREONEINDX"');
    expect(indx).toContain('M862.6 P"INDX lock"');
    expect(indx).toContain('M115 U6.6.1+15545');
    expect(PRINTER_PRESETS.find((x) => x.id === 'prusa-core-one-indx')!.note).toContain('COREONEINDX');
    // CORE One runs with chamber heating off, idle at 100 C and the low-bed-temp fan line.
    const core = PRUSA_START_GCODE['prusa-core-one'];
    expect(core).toContain('M141 S0 ; set nominal chamber temp (chamber heating off)');
    expect(core).toContain('M104 T0 S100 ; set idle temp');
    expect(core).toContain('{if first_layer_bed_temperature[initial_tool] <= 60}M106 S70{endif}');
    expect(core).not.toContain('M106 P5');
    // CORE One L uses its own sequence: bed fans, Z20 lift, chamber fan and bed fan off.
    expect(coreL).toContain('M106 P5 R A125 B10');
    expect(coreL).toContain('G1 Z20 F720');
    expect(coreL).toContain('M106 P3 N76 G3');
    expect(coreL).toContain('M107 P5');
    expect(coreL).toContain('M141 S0');
    expect(coreL).not.toContain('G28 ; home all without mesh bed level\nG0 Z40');
    // INDX picks tool 0 before Z homing and does not home all axes with a bare G28.
    expect(indx).toContain('G28 XY ; home XY');
    expect(indx).toContain('T0 S1 L2 D0 ; pick tool 0 for Z homing');
    expect(indx).toContain('M104 S120 ; set nozzle temp for Z homing');
    expect(indx).toContain('G28 Z ; home Z');
    expect(indx).not.toContain('G28 ; home all');
    expect(indx).toContain('M591 S0 ; disable stuck detection');
    expect(indx).not.toContain('M591 R');
    expect(indx).not.toContain('M17');
    expect(indx).not.toContain('G29 P9');
    expect(indx).not.toContain('G29 P1 X150');
    expect(indx).not.toContain('M862.1 P[nozzle_diameter]');
    expect(indx).toContain('M862.1 T7 P{nozzle_diameter[7]} ; nozzle check');
    expect(indx).toContain('G0 Z1 ; add Z clearance');
    // Official INDX order: the second Z lift and idle temp come before the second bed wait and M107.
    expect(indx.indexOf('M104 T0 S100 ; set idle temp')).toBeLessThan(indx.indexOf('M107 ; turn off fan'));
    // MK4 and MK4S run the nozzle cooling fan after cleanup only when the bed is at 60 C or less.
    const mk4Patch = PRINTER_PRESETS.find((x) => x.id === 'prusa-mk4')!.patch;
    const mk4Cool = slice(obj(cube([10, 10, 2], [125, 105, 1])), { ...S, ...mk4Patch, bedTemp: 50 }).gcode;
    expect(mk4Cool.slice(0, mk4Cool.indexOf(';LAYER:0'))).toContain('M106 S100');
    const mk4Warm = slice(obj(cube([10, 10, 2], [125, 105, 1])), { ...S, ...mk4Patch, bedTemp: 70 }).gcode;
    expect(mk4Warm.slice(0, mk4Warm.indexOf(';LAYER:0'))).not.toContain('M106 S100');
    // MK3S+ flow follows the PrusaSlicer profile: 100% below 0.075 mm layers, else 95%.
    const mk3s = PRINTER_PRESETS.find((x) => x.id === 'prusa-mk3s')!;
    const normal = slice(obj(cube([10, 10, 2], [125, 105, 1])), { ...S, ...mk3s.patch }).gcode;
    expect(normal).toContain('M221 S95 ; set flow');
    const thin = slice(obj(cube([10, 10, 2], [125, 105, 1])), { ...S, ...mk3s.patch, layerHeight: 0.05 }).gcode;
    expect(thin).toContain('M221 S100 ; set flow');
    // The stock helpers know the Prusa templates.
    expect(hasPrinterStartGcode('marlin', 'prusa-mk4')).toBe(true);
    expect(hasPrinterStartGcode('klipper', 'prusa-mk4')).toBe(false);
    expect(stockStartGcode('marlin', 'prusa-mk4')).toBe(PRUSA_START_GCODE['prusa-mk4']);
    expect(stockStartGcode('klipper', 'prusa-mk4')).toBe(FLAVOR_START_GCODE.klipper);
    expect(stockStartGcode('marlin', 'generic-220')).toBe(FLAVOR_START_GCODE.marlin);
    expect(isStockStartGcode(PRUSA_START_GCODE['prusa-mini'])).toBe(true);
    expect(isStockEndGcode(PRUSA_END_GCODE['prusa-mini'])).toBe(true);
    expect(stockEndGcode('marlin', 'prusa-mk4')).toBe(PRUSA_END_GCODE['prusa-mk4']);
    expect(stockEndGcode('klipper', 'prusa-mk4')).toBe(FLAVOR_END_GCODE.klipper);
    expect(stockEndGcode('marlin', 'generic-220')).toBe(FLAVOR_END_GCODE.marlin);
    expect(flavorTemplates('marlin', 'prusa-mk4').startGcode).toBe(PRUSA_START_GCODE['prusa-mk4']);
    expect(flavorTemplates('marlin', 'prusa-mk4').endGcode).toBe(PRUSA_END_GCODE['prusa-mk4']);
    // The XL preset carries a note about the single-tool and multi-tool start G-code.
    expect(PRINTER_PRESETS.find((x) => x.id === 'prusa-xl')!.note).toContain('single-tool');
  });

  test('Prusa XL uses its multi-tool start and end G-code on a multi-color plate', () => {
    const xl = PRINTER_PRESETS.find((x) => x.id === 'prusa-xl')!;
    const twoColors = [
      { id: 'a', name: 'part-a', manifold: cube([10, 10, 2], [100, 100, 1]), color: '#6ea8fe' },
      { id: 'b', name: 'part-b', manifold: cube([10, 10, 2], [140, 100, 1]), color: '#e5484d' },
    ];
    const g = slice(twoColors, { ...S, ...xl.patch }).gcode;
    const start = g.slice(0, g.indexOf(';LAYER:0'));
    expect(start).toContain('M862.1 T0 P0.4 ; nozzle check');
    expect(start).toContain('M862.1 T1 P0.4 ; nozzle check');
    expect(start).not.toMatch(/\bT2\b/);
    expect(start).toContain('T0 S1 L0 D0 ; select tool 0 for homing and mesh bed leveling');
    expect(start).toContain('T1 S1 L0 D0 ; pick tool 1');
    expect(start).toContain('M104 T1 S215 ; set extruder temp');
    expect(start).toContain('G29 P1 X30 Y0 W130 H20 C ; probe near purge place');
    expect(start).toContain('T1 S1 L0 D0 ; pick the tool');
    expect(start).toContain('G0 X150 Y-7 Z10 F9000 ; move close to the sheet edge');
    expect(start).toContain('M104 S70 T1 ; set idle temp');
    expect(start).toContain('P0 S1 L2 D0 ; park the tool');
    expect(start).not.toContain('; Single-tool print');
    expect(start).toContain('G0 Z5 F480 ; move away in Z');
    expect(start).toContain('G1 E-1.2 F2400 ; retract (XL multi-tool profile value)');
    expect(start).toContain('M591 S0 ; disable stuck detection');
    // The XL multi-tool travel moves follow Travel speed and the z-hop follows Z-hop when above 2 mm.
    const slow = slice(twoColors, { ...S, ...xl.patch, zHop: 2.6, travelSpeed: 100 }).gcode;
    const slowStart = slow.slice(0, slow.indexOf(';LAYER:0'));
    expect(slowStart).toContain('M217 Z2.6');
    expect(slowStart).toContain('G0 X150 Y-7 Z10 F6000');
    expect(slowStart).not.toContain('F9000');
    // The end G-code turns off the heater of each used tool and parks the tool.
    const end = g.slice(g.lastIndexOf(';end of print'));
    expect(end).toContain('M104 T0 S0');
    expect(end).toContain('M104 T1 S0');
    expect(end).not.toContain('M104 T2 S0');
    expect(end).toContain('P0 S1 ; park tool');
    expect(end).toContain('M77 ; stop print timer');
    expect(end).not.toContain('M142 S36');

    // With 3 tools the mesh probe area grows to 300 and tool 2 is purged too.
    const three = [
      ...twoColors,
      { id: 'c', name: 'part-c', manifold: cube([10, 10, 2], [180, 100, 1]), color: '#22c55e' },
    ];
    const g3 = slice(three, { ...S, ...xl.patch }).gcode;
    expect(g3).toContain('G29 P1 X30 Y0 W300 H20 C');
    expect(g3).toContain('; purge tool 2');
    expect(g3).toContain('G0 X210 Y-7 Z10 F9000');
    const end3 = g3.slice(g3.lastIndexOf(';end of print'));
    expect(end3).toContain('M104 T2 S0');

    // A single-color plate keeps the single-tool start and end G-code.
    const one = slice(obj(cube([10, 10, 2], [180, 180, 1])), { ...S, ...xl.patch }).gcode;
    const oneStart = one.slice(0, one.indexOf(';LAYER:0'));
    expect(oneStart).toContain('; Single-tool print');
    expect(oneStart).toContain('M862.1 P0.4 ; inform about nozzle diameter');
    expect(oneStart).not.toMatch(/\bT1\b/);
    expect(oneStart).toContain('M106 S100 ; cool off the nozzle');
    expect(oneStart).toContain('M591 S0 ; disable stuck detection');
    // A bed above 60 C moves the nozzle further up and to the back before probing.
    const hotBed = slice(obj(cube([10, 10, 2], [180, 180, 1])), { ...S, ...xl.patch, bedTemp: 70 }).gcode;
    const hotStart = hotBed.slice(0, hotBed.indexOf(';LAYER:0'));
    expect(hotStart).toContain('G0 Z70 F480 ; move away (a bit more) in Z');
    expect(hotStart).toContain('G0 X30 Y0 F6000 ; move away in X/Y for higher bed temperatures');
    const oneEnd = one.slice(one.lastIndexOf(';end of print'));
    expect(oneEnd).toContain('M142 S36 ; reset heatbreak target temp');
    expect(oneEnd).not.toContain('M77');
  });

  test('CORE One INDX heats each tool used on a multi-color plate and turns its heater off at the end', () => {
    const indx = PRINTER_PRESETS.find((x) => x.id === 'prusa-core-one-indx')!;
    const twoColors = [
      { id: 'a', name: 'part-a', manifold: cube([10, 10, 2], [100, 100, 1]), color: '#6ea8fe' },
      { id: 'b', name: 'part-b', manifold: cube([10, 10, 2], [140, 100, 1]), color: '#e5484d' },
    ];
    const g = slice(twoColors, { ...S, ...indx.patch }).gcode;
    const start = g.slice(0, g.indexOf(';LAYER:0'));
    expect(start).toContain('M862.3 P "COREONEINDX"');
    expect(start).toContain('M104 T0 S215 ; set nozzle temp');
    expect(start).toContain('M104 T1 S215 ; set nozzle temp');
    expect(start).toContain('M109 T0 S215 ; wait for nozzle');
    expect(start).not.toMatch(/\bT2\b/);
    expect(start).not.toMatch(/\{[^}]*\}/);
    const end = g.slice(g.lastIndexOf(';end of print'));
    expect(end).toContain('M104 T0 S0');
    expect(end).toContain('M104 T1 S0');
    expect(end).not.toContain('M104 T2 S0');
    expect(end).not.toMatch(/\{[^}]*\}/);
  });

  test('brand presets use start G-code adapted from the OrcaSlicer profiles', () => {
    // Each template belongs to a preset of the same flavor and every placeholder resolves.
    for (const id of Object.keys(BRAND_START_GCODE)) {
      const p = PRINTER_PRESETS.find((x) => x.id === id);
      expect(p).toBeDefined();
      expect(p!.patch.startGcode).toBe(BRAND_START_GCODE[id]);
      expect(hasPrinterStartGcode(p!.patch.flavor!, id)).toBe(true);
      expect(hasPrinterStartGcode(p!.patch.flavor === 'klipper' ? 'marlin' : 'klipper', id)).toBe(false);
      // Brand presets keep the flavor end G-code.
      expect(p!.patch.endGcode).toBe(FLAVOR_END_GCODE[p!.patch.flavor!]);
      const g = slice(obj(cube([10, 10, 2], [p!.patch.bedX! / 2, p!.patch.bedY! / 2, 1])), { ...S, ...p!.patch }).gcode;
      const start = g.slice(0, g.indexOf(';LAYER:0'));
      expect(start).not.toMatch(/\{[^}]*\}/);
      expect(start).not.toMatch(/\[[A-Za-z_][A-Za-z0-9_]*\]/);
      // The preset flavor's stock end template is still at the end of the file.
      expect(g.trimEnd().endsWith(FLAVOR_END_GCODE[p!.patch.flavor!])).toBe(true);
    }
    const voron = BRAND_START_GCODE['voron-350'];
    expect(voron).toContain('PRINT_START EXTRUDER={nozzle_temp} BED={bed_temp}');
    expect(BRAND_START_GCODE['creality-k1c']).toContain('START_PRINT EXTRUDER_TEMP={nozzle_temp} BED_TEMP={bed_temp}');
    expect(BRAND_START_GCODE['creality-k2-pro']).toContain('START_PRINT EXTRUDER_TEMP={nozzle_temp} BED_TEMP={bed_temp}');
    expect(BRAND_START_GCODE['creality-ender-3-v3-ke']).toContain('BED_MESH_CALIBRATE PROBE_COUNT=5,5');
    expect(BRAND_START_GCODE['elegoo-neptune-4-pro']).toContain('X{print_bed_max[0] / 2 - 50} Y0.5');
    expect(BRAND_START_GCODE['sovol-sv08']).toContain('START_PRINT');
    expect(BRAND_START_GCODE['voxelab-aquila-x2']).toContain('G1 Y140 E10 F1500');
    // The sliced start G-code carries the mapped temperatures for each brand family.
    const sliceStart = (id: string) => {
      const p = PRINTER_PRESETS.find((x) => x.id === id)!;
      const g = slice(obj(cube([10, 10, 2], [p.patch.bedX! / 2, p.patch.bedY! / 2, 1])), { ...S, ...p.patch }).gcode;
      return g.slice(0, g.indexOf(';LAYER:0'));
    };
    expect(sliceStart('voron-350')).toContain('PRINT_START EXTRUDER=215 BED=60');
    expect(sliceStart('creality-k1-max')).toContain('START_PRINT EXTRUDER_TEMP=215 BED_TEMP=60');
    expect(sliceStart('creality-k2-plus')).toContain('START_PRINT EXTRUDER_TEMP=215 BED_TEMP=60');
    expect(sliceStart('creality-k2-plus')).toContain('M140 S0 ; bed off');
    expect(sliceStart('creality-ender-3-v3-ke')).toContain('M140 S60 ; set bed temp');
    expect(sliceStart('sovol-sv08')).toContain('M190 S60 ; wait for bed temp');
    expect(sliceStart('voxelab-aquila-x2')).toContain('M104 S215 ; set final nozzle temp');
    // Presets whose OrcaSlicer start needs data MeshSlice does not have keep the flavor template.
    const dropped: [string, 'klipper' | 'marlin'][] = [
      ['creality-hi', 'klipper'],
      ['sovol-sv08-max', 'klipper'],
      ['voxelab-aquila', 'marlin'],
    ];
    for (const [id, flavor] of dropped) {
      const p = PRINTER_PRESETS.find((x) => x.id === id)!;
      expect(BRAND_START_GCODE[id]).toBeUndefined();
      expect(hasPrinterStartGcode(flavor, id)).toBe(false);
      expect(p.patch.startGcode).toBe(FLAVOR_START_GCODE[flavor]);
    }
    // The Elegoo purge line is centered on the configured bed width.
    const startElegoo = sliceStart('elegoo-neptune-4');
    expect(startElegoo).toContain('G1 X62.5 Y0.5 F6000');
    expect(startElegoo).toContain('G1 X162.5 E30 F400');
    // Stock helpers know the brand templates.
    expect(stockStartGcode('klipper', 'voron-350')).toBe(BRAND_START_GCODE['voron-350']);
    expect(stockStartGcode('marlin', 'voron-350')).toBe(FLAVOR_START_GCODE.marlin);
    expect(isStockStartGcode(BRAND_START_GCODE['voron-350'])).toBe(true);
    expect(flavorTemplates('klipper', 'voron-350').startGcode).toBe(BRAND_START_GCODE['voron-350']);
    expect(flavorTemplates('klipper', 'voron-350').endGcode).toBe(FLAVOR_END_GCODE.klipper);
  });

  test('Voxelab Aquila X2 has its own preset', () => {
    const p = PRINTER_PRESETS.find((x) => x.id === 'voxelab-aquila-x2');
    expect(p).toBeDefined();
    expect(p!.label).toBe('Voxelab Aquila X2 220 × 220 × 250');
    expect(p!.brand).toBe('Voxelab');
    expect(p!.group).toBe('Filament');
    expect(p!.patch).toMatchObject({ bedX: 220, bedY: 220, bedZ: 250, nozzle: 0.4, flavor: 'marlin' });
    expect(p!.patch.startGcode).toBe(BRAND_START_GCODE['voxelab-aquila-x2']);
    // Only the Aquila X2 has an OrcaSlicer profile; the original Aquila keeps the Marlin template.
    expect(BRAND_START_GCODE['voxelab-aquila']).toBeUndefined();
    expect(PRINTER_PRESETS.find((x) => x.id === 'voxelab-aquila')!.patch.startGcode).toBe(FLAVOR_START_GCODE.marlin);
    // The preset shows up under "voxelab" in the printer search.
    const all = PRINTER_PRESETS.map((x) => ({ id: x.id, label: x.label, group: x.group, brand: x.brand }));
    expect(printerChoices(all, '', [], 'voxelab').options.map((o) => o.id)).toContain('voxelab-aquila-x2');
  });

  test('default templates keep the Marlin flavor', () => {
    const res = slice(obj(cube([10, 10, 2], [110, 110, 1])), S);
    expect(res.gcode).toContain('M83 ; relative extrusion');
    expect(res.gcode).toContain('M109 S215');
    expect(res.gcode.trim().split('\n').slice(-1)[0]).toContain('M84');
    // The engine writes the mode lines once, not the template as well.
    expect(res.gcode.split('M83 ; relative extrusion').length - 1).toBe(1);
    expect(res.gcode.split('G90 ; absolute coordinates').length - 1).toBe(1);
    expect(res.gcode.split('G21 ; millimeters').length - 1).toBe(1);
  });

  test('pressure advance is emitted for Klipper and Marlin, and is off by default', () => {
    const part = obj(cube([10, 10, 2], [110, 110, 1]));
    const off = slice(part, S).gcode;
    expect(off).not.toContain('SET_PRESSURE_ADVANCE');
    expect(off).not.toContain('M900');
    const klipper = slice(part, { ...S, flavor: 'klipper', pressureAdvance: 0.04 }).gcode;
    expect(klipper).toContain('SET_PRESSURE_ADVANCE ADVANCE=0.04000');
    expect(klipper).not.toContain('M900');
    // The command comes after the start G-code and before the first layer.
    expect(klipper.indexOf('SET_PRESSURE_ADVANCE')).toBeLessThan(klipper.indexOf(';LAYER:0'));
    const marlin = slice(part, { ...S, pressureAdvance: 0.5 }).gcode;
    expect(marlin).toContain('M900 K0.50000');
    expect(marlin).not.toContain('SET_PRESSURE_ADVANCE');
    const reprap = slice(part, { ...S, flavor: 'reprap', pressureAdvance: 0.5 }).gcode;
    expect(reprap).not.toContain('M900');
    expect(reprap).not.toContain('SET_PRESSURE_ADVANCE');
    expect(sanitizeSettings({ pressureAdvance: 0.04 }).pressureAdvance).toBe(0.04);
  });

  test('wipe on retract moves back along the last line while it retracts', () => {
    const part = obj(cube([10, 10, 4], [110, 110, 1]));
    const off = slice(part, S).gcode;
    // No wipe move: the retract line has only an E word.
    expect(off.split('\n').some((l) => /^G1 E-0\.80000 F2100$/.test(l))).toBe(true);
    const wipe = slice(part, { ...S, wipeOnRetract: true, wipeDistance: 2 }).gcode;
    const lines = wipe.split('\n');
    const moves = lines.filter((l) => /^G1 X.* Y.* E-0\.80000 F2100$/.test(l));
    expect(moves.length).toBeGreaterThan(0);
    // Each wipe line stays within 2 mm of the line end before it.
    const i = lines.findIndex((l) => /^G1 X.* Y.* E-0\.80000 F2100$/.test(l));
    const prev = lines.slice(0, i).reverse().find((l) => /^G1 X.* E/.test(l));
    const xy = (l: string) => (/X(-?[\d.]+) Y(-?[\d.]+)/.exec(l) ?? []).slice(1).map(Number);
    const [px, py] = xy(prev ?? '');
    const [wx, wy] = xy(lines[i]);
    const d = Math.hypot(wx - px, wy - py);
    expect(d).toBeGreaterThan(0.1);
    expect(d).toBeLessThanOrEqual(2.001);
    // With wipe on, each retract is followed by a move along the path, not a bare E line.
    const bare = lines.filter((l) => /^G1 E-0\.80000 F2100$/.test(l));
    expect(bare.length).toBeLessThan(off.split('\n').filter((l) => /^G1 E-0\.80000 F2100$/.test(l)).length);
    // Wipe is off by default and its settings round-trip through sanitize.
    const kept = sanitizeSettings({ wipeOnRetract: true, wipeDistance: 1.5 });
    expect(kept.wipeOnRetract).toBe(true);
    expect(kept.wipeDistance).toBe(1.5);
    expect(sanitizeSettings({}).wipeOnRetract).toBe(false);
  });

  test('wipe before travel adds a wipe move before a travel, even with retraction off', () => {
    const part = obj(cube([10, 10, 4], [110, 110, 1]));
    const lines = (g: string) => g.split('\n');
    const wipeLine = /^G1 X(-?[\d.]+) Y(-?[\d.]+) F\d+$/;
    const off = lines(slice(part, { ...S, retract: false }).gcode);
    // With retraction off and wipe off, there are no E-less G1 XY moves.
    expect(off.some((l) => wipeLine.test(l))).toBe(false);
    const on = lines(slice(part, { ...S, retract: false, wipeBeforeTravel: true, wipeDistance: 1 }).gcode);
    const i = on.findIndex((l) => wipeLine.test(l));
    expect(i).toBeGreaterThan(0);
    const wipe = on[i];
    // The wipe comes right after the last extrusion and right before a travel move.
    const ext = on.slice(0, i).reverse().find((l) => /^G1 X.* E/.test(l)) ?? '';
    expect(ext).toContain(' E');
    const after = on.slice(i + 1).find((l) => !l.startsWith(';')) ?? '';
    expect(after.startsWith('G0 X') && !after.includes(' Z')).toBe(true);
    const xy = (l: string) => (/X(-?[\d.]+) Y(-?[\d.]+)/.exec(l) ?? []).slice(1).map(Number);
    const [ex, ey] = xy(ext);
    const [wx, wy] = xy(wipe);
    const d = Math.hypot(wx - ex, wy - ey);
    expect(d).toBeGreaterThan(0.1);
    expect(d).toBeLessThanOrEqual(1.001);
    // With wipe on retract as well, the retract move does the wipe and goes straight to the travel.
    const both = lines(slice(part, { ...S, wipeOnRetract: true, wipeBeforeTravel: true, wipeDistance: 1, zHop: 0 }).gcode);
    const j = both.findIndex((l) => /^G1 X.* Y.* E-0\.80000 F2100$/.test(l));
    expect(j).toBeGreaterThan(-1);
    const afterBoth = both.slice(j + 1).find((l) => !l.startsWith(';')) ?? '';
    expect(afterBoth.startsWith('G0 X') && !afterBoth.includes(' Z')).toBe(true);
    const kept = sanitizeSettings({ wipeBeforeTravel: true });
    expect(kept.wipeBeforeTravel).toBe(true);
    expect(sanitizeSettings({}).wipeBeforeTravel).toBe(false);
  });

  test('ironing prints low-flow slow lines on the topmost layer only', () => {
    const part = obj(cube([10, 10, 4], [110, 110, 1]));
    const off = slice(part, S);
    expect(off.gcode).not.toContain(';TYPE:Ironing');
    const res = slice(part, { ...S, ironing: true, ironingFlow: 10, ironingSpeed: 30, ironingSpacing: 0.2 });
    const g = res.gcode;
    expect(g).toContain(';TYPE:Ironing');
    // Ironing comes after the top solid lines in a layer.
    const firstIron = g.indexOf(';TYPE:Ironing');
    expect(firstIron).toBeGreaterThan(g.lastIndexOf(';TYPE:Solid', firstIron));
    expect(g.indexOf(';TYPE:Solid')).toBeLessThan(firstIron);
    // Only the last (top) layer has ironing; the other top-shell layers below it do not.
    const layerStart = g.lastIndexOf(';LAYER:');
    expect(g.slice(layerStart)).toContain(';TYPE:Ironing');
    expect(g.slice(0, layerStart)).not.toContain(';TYPE:Ironing');
    // The layer below the top still has solid top fill without ironing.
    const prevStart = g.lastIndexOf(';LAYER:', layerStart - 1);
    const prevFrame = g.slice(prevStart, layerStart);
    expect(prevFrame).toContain(';TYPE:Solid');
    expect(prevFrame).not.toContain(';TYPE:Ironing');
    // Ironing moves run at the ironing speed with much less extrusion than a normal solid line.
    const nextType = g.indexOf(';TYPE:', firstIron + 1);
    const block = g.slice(firstIron, nextType > firstIron ? nextType : undefined);
    const ePerMm = (txt: string) => {
      const ls = txt.split('\n');
      const i = ls.findIndex((l) => l.startsWith('G1 X') && l.includes(' E'));
      const start = ls.slice(0, i).reverse().find((l) => /^G0 X.* Y/.test(l)) ?? '';
      const xy = (l: string) => (/X(-?[\d.]+) Y(-?[\d.]+)/.exec(l) ?? []).slice(1).map(Number);
      const [sx, sy] = xy(start);
      const [ex, ey] = xy(ls[i]);
      const e = Number(/ E(-?[\d.]+)/.exec(ls[i])?.[1]);
      return { e, len: Math.hypot(ex - sx, ey - sy), line: ls[i] };
    };
    const iron = ePerMm(block);
    expect(iron.line).toContain(' F1800');
    const solidStart = g.indexOf(';TYPE:Solid');
    const solidBlock = g.slice(solidStart, g.indexOf(';TYPE:', solidStart + 1));
    const solid = ePerMm(solidBlock);
    expect(iron.e).toBeGreaterThan(0);
    expect(iron.len).toBeGreaterThan(0);
    expect(solid.len).toBeGreaterThan(0);
    // Low flow: about 10% of the solid extrusion per mm.
    expect(iron.e / iron.len).toBeLessThan((solid.e / solid.len) * 0.2);
  });

  test('monotonic top surface prints top solid lines in one direction and scan order', () => {
    const part = obj(cube([10, 10, 4], [110, 110, 1]));
    const solidDirs = (gcode: string) => {
      const last = gcode.lastIndexOf(';LAYER:');
      const frame = gcode.slice(last);
      const start = frame.indexOf(';TYPE:Solid');
      const end = frame.indexOf(';TYPE:', start + 1);
      const block = frame.slice(start, end > start ? end : undefined);
      const ls = block.split('\n');
      const dirs: number[] = [];
      let lx = 0;
      let ly = 0;
      const xy = (l: string) => (/X(-?[\d.]+) Y(-?[\d.]+)/.exec(l) ?? []).slice(1).map(Number);
      for (const l of ls) {
        if (/^G0 X.* Y/.test(l)) {
          [lx, ly] = xy(l);
        } else if (/^G1 X.* Y.* E/.test(l) && !l.includes(' E-')) {
          const [x, y] = xy(l);
          dirs.push(x - lx);
          lx = x;
          ly = y;
        }
      }
      return dirs;
    };
    expect(sanitizeSettings({}).monotonicTop).toBe(false);
    const off = solidDirs(slice(part, S).gcode);
    const on = solidDirs(slice(part, { ...S, monotonicTop: true }).gcode);
    expect(on.length).toBeGreaterThan(2);
    // Off: the nearest-neighbour order reverses lines, so the X direction changes sign.
    expect(off.some((d) => d > 0) && off.some((d) => d < 0)).toBe(true);
    // On: all top solid lines go the same way in X.
    expect(on.every((d) => d > 0) || on.every((d) => d < 0)).toBe(true);
    expect(sanitizeSettings({ monotonicTop: true }).monotonicTop).toBe(true);
  });

  test('per-feature speeds set the feed rate for each feature', () => {
    const feedsByType = (gcode: string) => {
      const out = new Map<string, Set<number>>();
      let type = '';
      for (const l of gcode.split('\n')) {
        if (l.startsWith(';TYPE:')) type = l.slice(6).trim();
        else if (/^G1 X.* E/.test(l) && !l.includes(' E-')) {
          const f = / F(\d+)/.exec(l);
          if (!f) continue;
          if (!out.has(type)) out.set(type, new Set());
          out.get(type)?.add(Number(f[1]));
        }
      }
      return out;
    };
    const block = cube([20, 20, 4], [110, 110, 2]);
    const skirt = feedsByType(slice(obj(block), { ...S, skirtLoops: 1, firstLayerSpeed: 25, skirtSpeed: 15 }).gcode);
    expect(skirt.get('Skirt')?.has(15 * 60)).toBe(true);
    const brim = feedsByType(
      slice(obj(block), { ...S, adhesion: 'brim', brimWidth: 2, firstLayerSpeed: 25, brimSpeed: 10 }).gcode,
    );
    expect(brim.get('Brim')?.has(10 * 60)).toBe(true);
    const thin = cube([20, 2.0, 10], [110, 110, 5]);
    const gap = feedsByType(slice(obj(thin), { ...S, gapFill: true, gapFillSpeed: 35 }).gcode);
    expect(gap.get('Gap-Fill')?.has(35 * 60)).toBe(true);
    const part = cube([12, 12, 20], [110, 110, 10]).add(cube([46, 12, 8], [110, 110, 24]));
    const sup = feedsByType(
      slice(obj(part), { ...S, support: true, supportSpeed: 80, supportInterfaceSpeed: 45, skirtLoops: 0 }).gcode,
    );
    expect(sup.get('Support')?.has(80 * 60)).toBe(true);
    expect(sup.get('Support')?.has(45 * 60)).toBe(true);
    const over = feedsByType(slice(obj(part), { ...S, wallSpeed: 60, overhangSpeed: 25, skirtLoops: 0 }).gcode);
    expect(over.get('Wall-Outer')?.has(60 * 60)).toBe(true);
    expect(over.get('Wall-Outer')?.has(25 * 60)).toBe(true);
    expect(sanitizeSettings({}).gapFillSpeed).toBe(DEFAULT_SETTINGS.gapFillSpeed);
  });

  test('engine mode lines come after a custom start template', () => {
    const res = slice(obj(cube([10, 10, 2], [110, 110, 1])), {
      ...S,
      startGcode: 'M104 S200 ; my-start\nG28 ; my-home',
    });
    const g = res.gcode;
    const home = g.indexOf('my-home');
    const firstExtrude = g.indexOf('G1 X');
    expect(home).toBeGreaterThan(-1);
    expect(firstExtrude).toBeGreaterThan(home);
    // G21, G90 and M83 are written by the engine after the start G-code, before any extrusion.
    for (const mode of ['G21 ; millimeters', 'G90 ; absolute coordinates', 'M83 ; relative extrusion']) {
      const i = g.indexOf(mode);
      expect(i).toBeGreaterThan(home);
      expect(i).toBeLessThan(firstExtrude);
    }
  });
});

describe('external slicer profiles', () => {
  test('PrusaSlicer ini keeps start and end G-code unquoted with escaped newlines', () => {
    const ini = buildConfigIni('prusaslicer', { ...S, startGcode: 'M104 S{nozzle_temp} ; custom\nG28 ; home' });
    expect(ini).toContain('start_gcode = M104 S215 ; custom\\nG28 ; home\n');
    expect(ini).toContain('end_gcode = M107 ; fan off\\n');
    // No surrounding quotes: PrusaSlicer writes quote marks into the G-code.
    expect(ini).not.toContain('start_gcode = "');
    expect(ini).not.toContain('end_gcode = "');
  });

  test('PrusaSlicer ini uses PrusaSlicer option names and maps the profile fields', () => {
    const ini = buildConfigIni('prusaslicer', {
      ...S,
      infillPattern: 'lines',
      wallOrder: 'outer-first',
      seamPosition: 'random',
      gapFill: false,
      flow: 95,
      zHop: 0.4,
      fanFromLayer: 3,
      acceleration: 2500,
      adhesion: 'none',
      support: true,
      supportGap: 1.2,
      supportSpeed: 70,
    });
    expect(ini).toContain('fill_pattern = line\n');
    expect(ini).toContain('bed_shape = 0x0,220x0,220x220,0x220\n');
    expect(ini).toContain('perimeter_generator = classic\n');
    expect(ini).toContain('external_perimeters_first = 1\n');
    expect(ini).toContain('seam_position = random\n');
    expect(ini).toContain('gap_fill_enabled = 0\n');
    expect(ini).toContain('extrusion_multiplier = 0.95\n');
    expect(ini).toContain('retract_length = 0.8\n');
    expect(ini).toContain('retract_speed = 35\n');
    expect(ini).toContain('retract_lift = 0.4\n');
    expect(ini).toContain('disable_fan_first_layers = 3\n');
    expect(ini).toContain('perimeter_acceleration = 2500\n');
    expect(ini).toContain('support_material_xy_spacing = 1.2\n');
    expect(ini).toContain('support_material_speed = 70\n');
    expect(ini).toContain('arc_fitting = disabled\n');
    // No OrcaSlicer-only names in a PrusaSlicer ini.
    expect(ini).not.toContain('retraction_length');
    expect(ini).not.toContain('skirt_loops');
    expect(ini).not.toContain('wall_infill_order');
    // Adhesion none: no skirt and no brim.
    expect(ini).toContain('skirts = 0\n');
    expect(ini).toContain('brim_width = 0\n');
    const skirt = buildConfigIni('prusaslicer', { ...S, adhesion: 'skirt', skirtLoops: 2, brimWidth: 4 });
    expect(skirt).toContain('skirts = 2\n');
    expect(skirt).toContain('brim_width = 0\n');
    const brim = buildConfigIni('prusaslicer', { ...S, adhesion: 'brim', skirtLoops: 2, brimWidth: 4 });
    expect(brim).toContain('skirts = 0\n');
    expect(brim).toContain('brim_width = 4\n');
  });

  test('OrcaSlicer profiles carry the settings as JSON fields', () => {
    const p = buildOrcaProfiles({ ...S, support: true, adhesion: 'brim', brimWidth: 3, layerHeight: 0.3 });
    expect(p.process.layer_height).toBe('0.3');
    expect(p.process.sparse_infill_density).toBe('20%');
    expect(p.process.enable_support).toBe('1');
    expect(p.process.brim_type).toBe('outer_only');
    expect(p.process.brim_width).toBe('3');
    expect(p.process.wall_infill_order).toBe('inner wall/outer wall/infill');
    expect(p.process.gap_fill_target).toBe('everywhere');
    expect(p.process.gap_infill_speed).toBe('80');
    expect(p.process.close_fan_the_first_x_layers).toBe('2');
    expect(p.process.support_speed).toBe('80');
    expect(p.process.default_acceleration).toBe('3000');
    // Brim only: no skirt loops.
    expect(p.process.skirt_loops).toBe('0');
    // Uniform layer height, no independent support layers.
    expect(p.process.independent_support_layer_height).toBe('0');
    expect(p.machine.machine_start_gcode).toContain('\nG28 ; home all axes');
    expect((p.filament.nozzle_temperature as string[])[0]).toBe('215');
    const skirt = buildOrcaProfiles({ ...S, adhesion: 'skirt', skirtLoops: 2, wallOrder: 'outer-first', gapFill: false });
    expect(skirt.process.skirt_loops).toBe('2');
    expect(skirt.process.brim_width).toBe('0');
    expect(skirt.process.wall_infill_order).toBe('outer wall/inner wall/infill');
    expect(skirt.process.gap_fill_target).toBe('nowhere');
    const none = buildOrcaProfiles({ ...S, adhesion: 'none', skirtLoops: 2, brimWidth: 4 });
    expect(none.process.skirt_loops).toBe('0');
    expect(none.process.brim_type).toBe('no_brim');
    expect(none.process.brim_width).toBe('0');
  });
});

describe('project save and load', () => {
  test('round trip keeps objects, transforms and settings', () => {
    // A pillar with a wide cap so the loaded solid also shows support and brim.
    const m = cube([12, 12, 20], [110, 110, 10]).add(cube([46, 12, 8], [110, 110, 24]));
    const objects = [
      {
        id: 'obj_1',
        name: 'part',
        color: '#f4a261',
        position: [110, 110, 0] as [number, number, number],
        rotation: [0, 0, 15] as [number, number, number],
        scale: [1, 1.25, 1] as [number, number, number],
        visible: true,
        manifold: m,
      },
    ];
    const settings: PrintSettings = { ...S, layerHeight: 0.28, support: true, adhesion: 'brim', brimWidth: 7, infillPattern: 'concentric' };
    const text = serializeProject(objects, settings);
    expect(typeof text).toBe('string');
    expect(text).toContain('meshslice-project');
    const back = deserializeProject(text);
    expect(back.objects.length).toBe(1);
    const o = back.objects[0];
    expect(o.id).toBe('obj_1');
    expect(o.name).toBe('part');
    expect(o.color).toBe('#f4a261');
    expect(o.position).toEqual([110, 110, 0]);
    expect(o.rotation).toEqual([0, 0, 15]);
    expect(o.scale[1]).toBeCloseTo(1.25, 6);
    expect(o.visible).toBe(true);
    expect(o.manifold.volume()).toBeCloseTo(12 * 12 * 20 + 46 * 12 * 8, 1);
    expect(back.settings.layerHeight).toBe(0.28);
    expect(back.settings.support).toBe(true);
    expect(back.settings.adhesion).toBe('brim');
    expect(back.settings.brimWidth).toBe(7);
    expect(back.settings.infillPattern).toBe('concentric');
    // The loaded solid slices again.
    const res = slice([{ id: o.id, name: o.name, manifold: o.manifold }], back.settings);
    expect(res.gcode).toContain(';TYPE:Brim');
    expect(res.gcode).toContain(';TYPE:Support');
  });

  test('old projects fill in missing settings with defaults', () => {
    const text = serializeProject([], { ...S } as PrintSettings);
    const parsed = JSON.parse(text);
    delete parsed.settings.support;
    delete parsed.settings.adhesion;
    delete parsed.settings.startGcode;
    const back = deserializeProject(JSON.stringify(parsed));
    expect(back.objects.length).toBe(0);
    expect(back.settings.support).toBe(DEFAULT_SETTINGS.support);
    expect(back.settings.adhesion).toBe(DEFAULT_SETTINGS.adhesion);
    expect(back.settings.startGcode).toBe(DEFAULT_SETTINGS.startGcode);
  });

  test('bad files give clear errors', () => {
    expect(() => deserializeProject('not json')).toThrow(/JSON/);
    expect(() => deserializeProject('{"format":"other"}')).toThrow(/not a MeshSlice Studio project/);
  });

  test('bad setting values and unknown keys are dropped on load', () => {
    const parsed = JSON.parse(serializeProject([], { ...S }));
    parsed.settings.adhesion = 'never-heard';
    parsed.settings.wallOrder = 'sideways';
    parsed.settings.engine = 'other';
    parsed.settings.layerHeight = 'thick';
    parsed.settings.flow = null;
    parsed.settings.support = 'yes';
    parsed.settings.maxSpeed = 999;
    const back = deserializeProject(JSON.stringify(parsed));
    expect(back.settings.adhesion).toBe(DEFAULT_SETTINGS.adhesion);
    expect(back.settings.wallOrder).toBe(DEFAULT_SETTINGS.wallOrder);
    expect(back.settings.engine).toBe(DEFAULT_SETTINGS.engine);
    expect(back.settings.layerHeight).toBe(DEFAULT_SETTINGS.layerHeight);
    expect(back.settings.flow).toBe(DEFAULT_SETTINGS.flow);
    expect(back.settings.support).toBe(DEFAULT_SETTINGS.support);
    expect('maxSpeed' in back.settings).toBe(false);
    // Good values are kept.
    const good = deserializeProject(serializeProject([], { ...S, adhesion: 'brim', seamPosition: 'random', layerHeight: 0.28 }));
    expect(good.settings.adhesion).toBe('brim');
    expect(good.settings.seamPosition).toBe('random');
    expect(good.settings.layerHeight).toBe(0.28);
  });

  test('bad object ids and transforms fall back to safe values', () => {
    const m = cube([10, 10, 10], [110, 110, 5]);
    const parsed = JSON.parse(
      serializeProject(
        [{ id: 'obj_1', name: 'part', color: '#6ea8fe', position: [110, 110, 0], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true, manifold: m }],
        { ...S },
      ),
    );
    parsed.objects[0].id = '';
    parsed.objects[0].position = [110, 'x', 0];
    parsed.objects[0].rotation = null;
    parsed.objects[0].scale = [1, 1];
    const back = deserializeProject(JSON.stringify(parsed));
    // A missing id gets a unique fallback, and bad vectors use the default values.
    expect(back.objects[0].id.length).toBeGreaterThan(0);
    expect(back.objects[0].position).toEqual([0, 0, 0]);
    expect(back.objects[0].rotation).toEqual([0, 0, 0]);
    expect(back.objects[0].scale).toEqual([1, 1, 1]);
  });
});

describe('printer and material presets', () => {
  test('every preset only sets known settings with sensible values', () => {
    for (const p of [...PRINTER_PRESETS, ...MATERIAL_PRESETS]) {
      expect(Object.keys(p.patch).length).toBeGreaterThan(0);
      for (const [k, v] of Object.entries(p.patch)) {
        expect(k in DEFAULT_SETTINGS).toBe(true);
        const def = (DEFAULT_SETTINGS as unknown as Record<string, unknown>)[k];
        expect(typeof v).toBe(typeof def);
      }
    }
    for (const p of PRINTER_PRESETS) {
      // Small FDM beds (Voron 0: 120 mm) and resin printers (72 mm on the short side) go below 180 mm.
      expect(p.patch.bedX!).toBeGreaterThanOrEqual(70);
      expect(p.patch.bedY!).toBeGreaterThanOrEqual(70);
      expect(p.patch.bedZ!).toBeGreaterThanOrEqual(70);
      expect(p.patch.bedX!).toBeLessThanOrEqual(1100);
      expect(p.patch.bedY!).toBeLessThanOrEqual(1100);
      expect(p.patch.bedZ!).toBeLessThanOrEqual(1100);
      expect(p.label.endsWith(`${p.patch.bedX} × ${p.patch.bedY} × ${p.patch.bedZ}`)).toBe(true);
      expect(p.group).toBeTruthy();
      expect(p.label.includes('(resin, bed layout only)')).toBe(Boolean(p.resin));
    }
    for (const p of MATERIAL_PRESETS) {
      expect(p.patch.nozzleTemp!).toBeGreaterThanOrEqual(180);
      expect(p.patch.nozzleTemp!).toBeLessThanOrEqual(320);
      expect(p.patch.bedTemp!).toBeGreaterThanOrEqual(0);
      expect(p.patch.bedTemp!).toBeLessThanOrEqual(130);
      expect(p.patch.fanPercent!).toBeGreaterThanOrEqual(0);
      expect(p.patch.fanPercent!).toBeLessThanOrEqual(100);
    }
    const ids = [...PRINTER_PRESETS, ...MATERIAL_PRESETS].map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('the printer list covers the plate list and marks resin printers', () => {
    const byId = new Map(PRINTER_PRESETS.map((p) => [p.id, p]));
    expect(PRINTER_PRESETS[0].id).toBe('generic-220');
    expect(PRINTER_PRESETS[0].label).toBe('Generic 220 × 220 × 250');
    expect(byId.get('prusa-mk3s')?.label).toBe('Prusa MK3S+ 250 × 210 × 210');
    expect(byId.get('bambu-x1')?.label).toBe('Bambu Lab X1 / P1 256 × 256 × 256');
    expect(byId.get('ender-3')?.label).toBe('Creality Ender-3 (RepRap) 220 × 220 × 250');
    expect(byId.get('bambu-h3c')?.patch).toMatchObject({ bedX: 330, bedY: 320, bedZ: 325 });
    expect(byId.get('prusa-xl')?.patch).toMatchObject({ bedX: 360, bedY: 360, bedZ: 360 });
    expect(byId.get('creality-k2-plus')?.patch).toMatchObject({ bedX: 350, bedY: 350, bedZ: 350 });
    expect(byId.get('elegoo-orangestorm-giga')?.patch).toMatchObject({ bedX: 800, bedY: 800, bedZ: 1000 });
    expect(byId.get('voron-0')?.patch).toMatchObject({ bedX: 120, bedY: 120, bedZ: 120, flavor: 'klipper' });
    // Stock Klipper printers use the Klipper flavor and start template.
    for (const id of ['creality-k1', 'creality-k2-plus', 'creality-ender-3-v3-ke', 'elegoo-neptune-4', 'qidi-q1-pro', 'sovol-sv08', 'flsun-v400-round-bed', 'flashforge-ad5x', 'artillery-sidewinder-x4-plus']) {
      expect(byId.get(id)?.patch.flavor).toBe('klipper');
      expect(byId.get(id)?.patch.startGcode).toBe(BRAND_START_GCODE[id] ?? FLAVOR_START_GCODE.klipper);
    }
    // Older Marlin printers stay Marlin.
    for (const id of ['ender-3', 'creality-ender-3-v2', 'elegoo-neptune-3-pro', 'sovol-sv06', 'anycubic-kobra-2', 'voxelab-aquila']) {
      expect(byId.get(id)?.patch.flavor).not.toBe('klipper');
    }
    // Brands that need their own slicer and job files say so.
    expect(byId.get('bambu-x1-carbon')?.note).toContain('Bambu Studio');
    expect(byId.get('makerbot-method')?.note).toContain('.makerbot');
    expect(byId.get('ultimaker-s5')?.note).toContain('.ufp');
    expect(byId.get('ender-3')?.note).toBeUndefined();
    // Every built-in start template puts the prime line inside the smallest presets' beds.
    for (const p of PRINTER_PRESETS.filter((x) => !x.resin)) {
      expect(p.patch.bedX!).toBeGreaterThanOrEqual(120);
      expect(p.patch.bedY!).toBeGreaterThan(10);
    }
    expect(byId.get('flsun-v400-round-bed')?.label).toBe('FLSun V400 (Klipper, round bed) 300 × 300 × 410');
    expect(byId.get('elegoo-mars-5-ultra')?.patch).toMatchObject({ bedX: 153, bedY: 78, bedZ: 165 });
    expect(byId.get('elegoo-mars-5-ultra')?.label).toBe('Elegoo Mars 5 Ultra (resin, bed layout only) 153 × 78 × 165');
    expect(byId.get('elegoo-mars-5-ultra')?.resin).toBe(true);
    expect(byId.get('prusa-sl1s')?.label).toBe('Prusa SL1S (resin, bed layout only) 127 × 80 × 150');
    expect(PRINTER_PRESETS.filter((p) => p.resin).length).toBe(11);
    expect(PRINTER_PRESETS.filter((p) => !p.resin).length).toBe(130);
    expect(byId.get('creality-k2-plus')?.resin).toBeUndefined();
    expect(new Set(PRINTER_PRESETS.map((p) => p.id)).size).toBe(PRINTER_PRESETS.length);
    // Two groups only: all filament printers, then all resin printers.
    expect([...new Set(PRINTER_PRESETS.map((p) => p.group))]).toEqual(['Filament', 'Resin (bed layout only)']);
    expect(PRINTER_PRESETS.filter((p) => p.resin).every((p) => p.group === 'Resin (bed layout only)')).toBe(true);
    expect(PRINTER_PRESETS.filter((p) => !p.resin).every((p) => p.group === 'Filament')).toBe(true);
    // One block per group: Filament first, then Resin.
    const groups = PRINTER_PRESETS.map((p) => p.group);
    const resinAt = groups.indexOf('Resin (bed layout only)');
    expect(resinAt).toBeGreaterThan(0);
    expect(groups.slice(resinAt).every((g) => g === 'Resin (bed layout only)')).toBe(true);
    expect(groups.slice(0, resinAt).every((g) => g === 'Filament')).toBe(true);
    // Inside each group, printers are sorted by brand A to Z and each brand is one block.
    // Same-brand rows keep their list order.
    for (const group of ['Filament', 'Resin (bed layout only)']) {
      const inGroup = PRINTER_PRESETS.filter((p) => p.group === group);
      const brands = inGroup.map((p) => p.brand ?? '');
      expect(brands.every((b) => b !== '')).toBe(true);
      // The first entry of each brand block (after the Generic bed in Filament) sorts A to Z.
      const blocks = brands.filter((b, i) => i === 0 || b !== brands[i - 1]);
      const sorted = [...blocks].filter((b) => b !== 'Generic').sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
      expect(blocks.filter((b) => b !== 'Generic')).toEqual(sorted);
      // Each brand is one block, not split in two.
      expect(new Set(blocks).size).toBe(blocks.length);
    }
    // The Generic bed stays first in Filament; Voron keeps its (DIY) brand text for search.
    const filamentIds = PRINTER_PRESETS.filter((p) => !p.resin).map((p) => p.id);
    expect(filamentIds[0]).toBe('generic-220');
    expect(filamentIds[1]).toBe('ankermake-m5');
    expect(PRINTER_PRESETS.find((p) => p.id === 'voron-0')?.brand).toBe('Voron (DIY)');
    expect(PRINTER_PRESETS.filter((p) => p.resin).map((p) => p.id)).toEqual([
      'anycubic-photon-mono-m7-max', 'anycubic-photon-m3-max',
      'elegoo-mars-5-ultra', 'elegoo-mars-3', 'elegoo-saturn-2', 'elegoo-saturn-3-ultra',
      'formlabs-form-3', 'formlabs-form-4',
      'phrozen-sonic-mighty-8k', 'phrozen-sonic-mini-8k',
      'prusa-sl1s',
    ]);
  });

  test('printer search matches names and brands, and recent printers sit at the top', () => {
    const all = PRINTER_PRESETS.map((p) => ({ id: p.id, label: p.label, group: p.group, brand: p.brand }));
    // No search text and no history: Custom first, then every preset in its brand group.
    const full = printerChoices(all, 'generic-220', [], '');
    expect(full.options[0]).toEqual({ id: '', label: 'Custom' });
    expect(full.options.length).toBe(PRINTER_PRESETS.length + 1);
    expect(full.matched).toBe(PRINTER_PRESETS.length);
    expect(full.options.some((p) => p.group === 'Recent')).toBe(false);
    // The drop-down has the Filament group, then the Resin group, each in one block.
    const resinCount = PRINTER_PRESETS.filter((p) => p.resin).length;
    expect(full.options.slice(-resinCount).every((p) => p.group === 'Resin (bed layout only)')).toBe(true);
    const earlier = full.options.slice(0, -resinCount).filter((p) => p.id !== '');
    expect(earlier.length).toBe(PRINTER_PRESETS.length - resinCount);
    expect(earlier.every((p) => p.group === 'Filament')).toBe(true);
    // A brand search lists resin hits in the Resin group, apart from the filament hits (Elegoo: 9 filament, 4 resin).
    const elegoo = printerChoices(all, '', [], 'elegoo');
    expect(elegoo.options.filter((p) => p.group === 'Filament').length).toBe(9);
    expect(elegoo.options.filter((p) => p.group === 'Resin (bed layout only)').map((p) => p.id)).toEqual([
      'elegoo-mars-5-ultra', 'elegoo-mars-3', 'elegoo-saturn-2', 'elegoo-saturn-3-ultra',
    ]);
    // Recent printers come next, newest first, once each; ids that no longer exist (a deleted user preset) are skipped.
    const withRecent = printerChoices(all, 'generic-220', ['voron-0', 'gone-id', 'voron-0', 'prusa-mk4'], '');
    expect(withRecent.options.slice(1, 3)).toEqual([
      { id: 'voron-0', label: 'Voron 0 (Klipper) 120 × 120 × 120', group: 'Recent' },
      { id: 'prusa-mk4', label: 'Prusa MK4 250 × 210 × 220', group: 'Recent' },
    ]);
    // Search by name or brand, with words in any order; Custom is hidden while searching.
    const prusa = printerChoices(all, 'prusa-mk4', [], 'prusa');
    // Search finds the printer by name, so the Prusa resin printer matches too and keeps its Resin group.
    expect(prusa.matched).toBe(PRINTER_PRESETS.filter((p) => /prusa/i.test(p.label)).length);
    expect(prusa.options.length).toBe(prusa.matched);
    expect(prusa.options.every((p) => p.id !== '' && printerMatches('prusa', p))).toBe(true);
    expect(prusa.options.some((p) => p.id === 'prusa-xl')).toBe(true);
    expect(prusa.options.find((p) => p.id === 'prusa-sl1s')?.group).toBe('Resin (bed layout only)');
    expect(printerChoices(all, 'generic-220', [], '  XL   prusa ').options.map((p) => p.id)).toContain('prusa-xl');
    // Brand text still matches (Voron (DIY) is not in the label), and the group name matches too.
    expect(printerChoices(all, '', [], 'diy').options.map((p) => p.id).filter((id) => id !== '').sort()).toEqual(
      PRINTER_PRESETS.filter((p) => p.brand === 'Voron (DIY)').map((p) => p.id).sort(),
    );
    expect(printerChoices(all, '', [], 'resin').matched).toBe(PRINTER_PRESETS.filter((p) => p.resin).length);
    expect(printerChoices(all, 'voron-0', [], 'klipper').options.map((p) => p.id).sort()).toEqual(
      PRINTER_PRESETS.filter((p) => p.patch.flavor === 'klipper').map((p) => p.id).sort(),
    );
    // A number must be a whole number: "ender 3" finds the Ender 3 models, not the Ender 5 or Ender 2.
    const ender3 = printerChoices(all, 'voron-350', [], 'ender 3').options.map((p) => p.id);
    expect(ender3).toContain('ender-3');
    expect(ender3).toContain('creality-ender-3-v3-plus');
    expect(ender3.some((id) => id.includes('ender-5') || id.includes('ender-2'))).toBe(false);
    expect(printerMatches('ender 3', { label: 'Creality Ender-3 220 × 220 × 250', group: 'Creality' })).toBe(true);
    expect(printerMatches('ender 3', { label: 'Creality Ender-5 220 × 220 × 300', group: 'Creality' })).toBe(false);
    const bed350 = printerChoices(all, 'voron-350', [], '350').options.map((p) => p.id);
    expect(bed350).toContain('creality-k2-plus');
    const presetById = new Map(PRINTER_PRESETS.map((p) => [p.id, p]));
    expect(
      bed350.every((id) => {
        const p = presetById.get(id)!;
        return p.patch.bedX === 350 || p.patch.bedY === 350 || p.patch.bedZ === 350;
      }),
    ).toBe(true);
    // The current preset stays in the list when it does not match, so the closed drop-down keeps its name.
    expect(printerChoices(all, 'prusa-mk4', [], 'bambu h3c').options.map((p) => p.id)).toEqual(['bambu-h3c', 'prusa-mk4']);
    // No match: only the current preset (Custom when the printer is Custom) and the hint count is zero.
    const none = printerChoices(all, '', [], 'zzz');
    expect(none.options.map((p) => p.id)).toEqual(['']);
    expect(none.matched).toBe(0);
    expect(printerChoices(all, 'voron-0', [], 'zzz').options.map((p) => p.id)).toEqual(['voron-0']);
    // Recent list helper: newest first, no duplicates, at most five.
    let recent: string[] = [];
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) recent = addRecentPrinter(recent, id);
    expect(recent).toEqual(['f', 'e', 'd', 'c', 'b']);
    expect(recent.length).toBe(MAX_RECENT_PRINTERS);
    expect(addRecentPrinter(recent, 'c')).toEqual(['c', 'f', 'e', 'd', 'b']);
    expect(addRecentPrinter(recent, '')).toEqual(recent);
  });

  test('a preset patch keeps other settings as they are', () => {
    const merged = { ...DEFAULT_SETTINGS, layerHeight: 0.28, ...MATERIAL_PRESETS.find((m) => m.id === 'petg')!.patch };
    expect(merged.layerHeight).toBe(0.28);
    expect(merged.nozzleTemp).toBe(240);
    expect(merged.bedTemp).toBe(80);
  });
});

describe('per-object settings', () => {
  const plate: PrintSettings = {
    ...S,
    perimeters: 3,
    topLayers: 4,
    bottomLayers: 4,
    infillDensity: 20,
    infillPattern: 'grid',
    adhesion: 'none',
    skirtLoops: 0,
  };

  test('object overrides change walls, solid layers and infill', () => {
    const part = cube([20, 20, 10], [110, 110, 5]);
    const normal = slice(obj(part), plate);
    expect(normal.gcode).toContain(';TYPE:Infill');
    expect(normal.gcode).toContain(';TYPE:Solid');
    const custom = slice(
      [
        {
          id: 'a',
          name: 'part',
          manifold: part,
          settings: { perimeters: 1, topLayers: 0, bottomLayers: 0, infillDensity: 0, infillPattern: 'lines' },
        },
      ],
      plate,
    );
    expect(custom.gcode).not.toContain(';TYPE:Infill');
    expect(custom.gcode).not.toContain(';TYPE:Solid');
    expect(custom.gcode).toContain(';TYPE:Wall-Outer');
    expect(custom.stats.extrudedMm).toBeLessThan(normal.stats.extrudedMm * 0.8);
  });

  test('overrides apply only to their own object on a shared plate', () => {
    const a = cube([20, 20, 10], [60, 110, 5]);
    const b = cube([20, 20, 10], [160, 110, 5]);
    const res = slice(
      [
        {
          id: 'a',
          name: 'a',
          manifold: a,
          settings: { perimeters: 2, topLayers: 3, bottomLayers: 3, infillDensity: 0, infillPattern: 'grid' },
        },
        { id: 'b', name: 'b', manifold: b },
      ],
      { ...plate, topLayers: 3, bottomLayers: 3 },
    );
    const moves = extrusionMoves(res.gcode);
    expect(moves.some((m) => m.type === 'Infill' && m.x < 100)).toBe(false);
    expect(moves.some((m) => m.type === 'Infill' && m.x > 120)).toBe(true);
  });

  test('project files keep object settings and fix bad values', () => {
    const part = cube([10, 10, 10], [110, 110, 5]);
    const settings = { perimeters: 1, topLayers: 2, bottomLayers: 2, infillDensity: 35, infillPattern: 'concentric' as const };
    const text = serializeProject(
      [
        {
          id: 'o1',
          name: 'part',
          color: '#6ea8fe',
          position: [110, 110, 0],
          rotation: [0, 0, 0],
          scale: [1, 1, 1],
          visible: true,
          manifold: part,
          settings,
        },
      ],
      S,
    );
    const back = deserializeProject(text);
    expect(back.objects[0].settings).toEqual(settings);
    const bad = JSON.parse(text);
    // New patterns survive a project save and load.
    expect(deserializeProject(serializeProject([], { ...S, infillPattern: 'gyroid' })).settings.infillPattern).toBe('gyroid');
    expect(sanitizeSettings({ infillPattern: 'adaptivecubic' }).infillPattern).toBe('adaptivecubic');
    expect(sanitizeSettings({ infillPattern: 'trihexagon' }).infillPattern).toBe('trihexagon');
    expect(sanitizeSettings({ infillPattern: 'lightning' }).infillPattern).toBe('lightning');
    bad.objects[0].settings.infillPattern = 'zigzag';
    bad.objects[0].settings.perimeters = 'many';
    const back2 = deserializeProject(JSON.stringify(bad));
    expect(back2.objects[0].settings!.infillPattern).toBe(DEFAULT_SETTINGS.infillPattern);
    expect(back2.objects[0].settings!.perimeters).toBe(DEFAULT_SETTINGS.perimeters);
    expect(back2.objects[0].settings!.infillDensity).toBe(35);
  });
});

describe('support blocker', () => {
  const pillar = () => cube([12, 12, 20], [110, 110, 10]).add(cube([46, 12, 8], [110, 110, 24]));
  const support: PrintSettings = {
    ...S,
    support: true,
    supportOverhangAngle: 50,
    supportDensity: 20,
    supportInterfaceLayers: 2,
    layerHeight: 0.2,
    firstLayerHeight: 0.2,
    skirtLoops: 0,
    adhesion: 'none',
  };

  test('a blocker box removes all support inside it', () => {
    const open = slice(obj(pillar()), support);
    expect(open.gcode).toContain(';TYPE:Support');
    const blocker = cube([60, 30, 19], [110, 110, 9.5]);
    const blocked = slice(obj(pillar()), support, [blocker]);
    expect(blocked.gcode).not.toContain(';TYPE:Support');
    expect(blocked.stats.extrudedMm).toBeLessThan(open.stats.extrudedMm);
  });

  test('a small blocker removes support only where it sits', () => {
    const open = slice(obj(pillar()), support);
    const blocker = cube([30, 30, 19], [85, 110, 9.5]);
    const blocked = slice(obj(pillar()), support, [blocker]);
    expect(blocked.gcode).toContain(';TYPE:Support');
    const openSupport = extrusionMoves(open.gcode).filter((m) => m.type === 'Support');
    const blockedSupport = extrusionMoves(blocked.gcode).filter((m) => m.type === 'Support');
    expect(blockedSupport.length).toBeGreaterThan(0);
    expect(blockedSupport.length).toBeLessThan(openSupport.length);
    expect(blockedSupport.some((m) => m.x < 100)).toBe(false);
  });

  test('project files keep the blocker flag', () => {
    const b = cube([10, 10, 10], [110, 110, 5]);
    const text = serializeProject(
      [
        {
          id: 'blk',
          name: 'Support blocker',
          color: '#94a3b8',
          position: [110, 110, 5],
          rotation: [0, 0, 0],
          scale: [1, 1, 1],
          visible: true,
          manifold: b,
          blocker: true,
        },
      ],
      S,
    );
    const back = deserializeProject(text);
    expect(back.objects[0].blocker).toBe(true);
    expect(back.objects[0].settings).toBeUndefined();
  });
});
