import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { setKernel } from '../src/core/kernel';
import { svgToManifold } from '../src/core/svg';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { useStore } from '../src/renderer/store';

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

beforeEach(() => {
  useStore.setState({
    objects: [],
    selectedId: null,
    selectedIds: [] as string[],
    mode: 'model',
    settings: { ...DEFAULT_SETTINGS },
    tool: null,
    pending: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    gizmoMode: 'translate',
    preview: null,
    previewLayer: 0,
    gcode: null,
    sliceStats: null,
    sliceSource: null,
    busy: false,
    busyText: '',
    notice: null,
    past: [],
    future: [],
    dirty: false,
    recovery: null,
    recentProjects: [],
  });
});

const s = () => useStore.getState();
const encode = (text: string) => new TextEncoder().encode(text);
const square = (fillRule = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path ${fillRule} d="M10 10 H90 V90 H10 Z"/></svg>`;
const spans = (m: ReturnType<typeof svgToManifold>) => {
  const b = m.boundingBox();
  return [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
};

describe('SVG import and extrusion', () => {
  test('a square path becomes a solid with the set width and thickness', () => {
    const solid = svgToManifold(square(), { width: 50, depth: 3 });
    const b = solid.boundingBox();
    expect(spans(solid)[0]).toBeCloseTo(50, 3);
    expect(spans(solid)[1]).toBeCloseTo(50, 3);
    expect(spans(solid)[2]).toBeCloseTo(3, 3);
    expect(b.min[2]).toBeCloseTo(0, 5);
    expect(solid.volume()).toBeCloseTo(50 * 50 * 3, 1);
    expect(solid.genus()).toBe(0);
  });

  test('holes stay open with evenodd or with the nonzero winding rule', () => {
    // Same winding for outer and inner shape: evenodd makes the inner shape a hole.
    const evenodd = svgToManifold(
      `<svg><path fill-rule="evenodd" d="M0 0 H100 V100 H0 Z M25 25 H75 V75 H25 Z"/></svg>`,
      { width: 50, depth: 2 },
    );
    // (100^2 - 50^2) at half scale = 1875 mm2, times 2 mm.
    expect(evenodd.volume()).toBeCloseTo(1875 * 2, 1);
    expect(evenodd.genus()).toBe(1);

    // Opposite winding for the inner shape: nonzero makes it a hole too.
    const nonzero = svgToManifold(
      `<svg><path style="fill-rule:nonzero" d="M0 0 H100 V100 H0 Z M25 25 V75 H75 V25 Z"/></svg>`,
      { width: 50, depth: 2 },
    );
    expect(nonzero.volume()).toBeCloseTo(1875 * 2, 1);

    // Same winding with nonzero: the inner shape is filled, not a hole.
    const filled = svgToManifold(
      `<svg><path d="M0 0 H100 V100 H0 Z M25 25 H75 V75 H25 Z"/></svg>`,
      { width: 50, depth: 2 },
    );
    expect(filled.volume()).toBeCloseTo(2500 * 2, 1);
  });

  test('circle, rounded rect and polygon give the right areas', () => {
    const circle = svgToManifold(`<svg><circle cx="50" cy="50" r="30"/></svg>`, { width: 60, depth: 2 });
    expect(spans(circle)[0]).toBeCloseTo(60, 2);
    expect(spans(circle)[1]).toBeCloseTo(60, 2);
    expect(circle.volume()).toBeGreaterThan(Math.PI * 30 * 30 * 2 * 0.98);
    expect(circle.volume()).toBeLessThan(Math.PI * 30 * 30 * 2 * 1.001);

    const sharp = svgToManifold(`<svg><rect x="0" y="0" width="20" height="10"/></svg>`, { width: 40, depth: 2 });
    expect(sharp.volume()).toBeCloseTo(40 * 20 * 2, 1);
    const rounded = svgToManifold(`<svg><rect x="0" y="0" width="20" height="10" rx="3"/></svg>`, {
      width: 40,
      depth: 2,
    });
    // Corners are cut off, so the rounded rect is a little smaller.
    expect(rounded.volume()).toBeLessThan(sharp.volume());
    expect(rounded.volume()).toBeGreaterThan(sharp.volume() * 0.9);

    const tri = svgToManifold(`<svg><polygon points="0,0 20,0 0,20"/></svg>`, { width: 40, depth: 2 });
    expect(tri.volume()).toBeCloseTo(0.5 * 40 * 40 * 2, 1);
  });

  test('group transforms apply and the aspect ratio is kept', () => {
    const solid = svgToManifold(
      `<svg><g transform="translate(10 20)"><rect x="0" y="0" width="10" height="10"/><rect x="10" y="0" width="30" height="10"/></g></svg>`,
      { width: 40, depth: 2 },
    );
    expect(spans(solid)[0]).toBeCloseTo(40, 2);
    expect(spans(solid)[1]).toBeCloseTo(10, 2);
    expect(solid.volume()).toBeCloseTo(40 * 10 * 2, 1);

    // A square turned 45 degrees has a wider bounding box, so fitting it to the same width
    // makes the diamond smaller: its area is half of the square with that width.
    const turned = svgToManifold(`<svg><rect x="0" y="0" width="20" height="20" transform="rotate(45)"/></svg>`, {
      width: 20,
      depth: 1,
    });
    expect(spans(turned)[0]).toBeCloseTo(20, 1);
    expect(spans(turned)[1]).toBeCloseTo(20, 1);
    expect(turned.volume()).toBeCloseTo(0.5 * 20 * 20 * 1, 1);
  });

  test('curves and arcs flatten into a closed solid', () => {
    const solid = svgToManifold(
      `<svg><path d="M10 50 C 10 10, 50 10, 50 50 S 90 90, 90 50 A 20 20 0 0 1 50 70 Q 30 70 10 50 Z"/></svg>`,
      { width: 40, depth: 2 },
    );
    expect(solid.volume()).toBeGreaterThan(0);
    expect(solid.isEmpty()).toBe(false);
    expect(solid.genus()).toBe(0);
    expect(Number.isFinite(solid.volume())).toBe(true);
    expect(spans(solid)[2]).toBeCloseTo(2, 3);
  });

  test('stroke-only or empty files and bad sizes give clear errors', () => {
    expect(() => svgToManifold(`<svg><path d="M0 0 L10 10" fill="none" stroke="#000"/></svg>`, { width: 20, depth: 2 })).toThrow(
      /no filled shapes/,
    );
    expect(() => svgToManifold(`<html><body>not an svg</body></html>`, { width: 20, depth: 2 })).toThrow(/no filled shapes/);
    expect(() => svgToManifold(square(), { width: 0, depth: 2 })).toThrow(/width must be greater than zero/);
    expect(() => svgToManifold(square(), { width: 20, depth: 0 })).toThrow(/Thickness must be greater than zero/);
    // A hidden shape does not extrude.
    expect(() => svgToManifold(`<svg><g display="none"><rect x="0" y="0" width="10" height="10"/></g></svg>`, { width: 20, depth: 2 })).toThrow(
      /no filled shapes/,
    );
  });
});

describe('SVG import in the store', () => {
  test('importSvg adds one extruded solid and reports its size', async () => {
    await s().importSvg({ name: 'logo.svg', data: encode(square()) }, 40, 2);
    expect(s().objects.length).toBe(1);
    const obj = s().objects[0];
    expect(obj.name).toBe('logo');
    expect(obj.manifold.volume()).toBeCloseTo(40 * 40 * 2, 1);
    expect(s().notice?.kind).toBe('info');
    expect(s().notice?.text).toMatch(/Imported logo\.svg as a solid, 40 mm wide and 2 mm thick\./);
    s().undo();
    expect(s().objects.length).toBe(0);
  });

  test('bad SVG and oversized logos give an error and add nothing', async () => {
    s().addShape('box');
    await s().importSvg({ name: 'empty.svg', data: encode('<svg></svg>') }, 40, 2);
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toMatch(/no filled shapes/);
    expect(s().objects.length).toBe(1);
    await s().importSvg({ name: 'big.svg', data: encode(square()) }, 5000, 2);
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toMatch(/larger than the build volume/);
    expect(s().objects.length).toBe(1);
  });

  test('importFiles reads .svg with the default size', async () => {
    await s().importFiles([{ name: 'mark.svg', ext: 'svg', data: encode(square()) }]);
    expect(s().objects.length).toBe(1);
    expect(s().objects[0].name).toBe('mark');
    // Default: 50 mm wide, 3 mm thick.
    expect(s().objects[0].manifold.volume()).toBeCloseTo(50 * 50 * 3, 1);
  });
});
