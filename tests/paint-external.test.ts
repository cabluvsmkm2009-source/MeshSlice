import { beforeAll, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { unzipSync } from 'fflate';
import { getKernel, setKernel } from '../src/core/kernel';
import { decodePaintState, parse3mf } from '../src/core/threemf';
import { manifoldsToBinarySTL } from '../src/core/stl';
import { buildPlate3mf, encodePaintState, needsPlate3mf, plateColors, type MfObject } from '../electron/three-mf';
import { buildConfigIni, buildOrcaProfiles } from '../electron/external-slicer';
import { PRINTER_PRESETS } from '../src/core/presets';
import { DEFAULT_SETTINGS, type PrintSettings } from '../src/core/types';
import { useStore } from '../src/renderer/store';

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

const S: PrintSettings = { ...DEFAULT_SETTINGS };
const stl = () => manifoldsToBinarySTL([getKernel().Manifold.cube([10, 10, 10], true).translate([5, 5, 5])]);

/** First triangle corners of a binary STL as 9 floats. */
function firstTriangle(buf: Uint8Array): Float32Array {
  const dv = new DataView(buf.buffer, buf.byteOffset + 96, 36);
  const out = new Float32Array(9);
  for (let i = 0; i < 9; i++) out[i] = dv.getFloat32(i * 4, true);
  return out;
}

describe('external slicer paint', () => {
  test('paint state codes round-trip through the 3MF reader for states 1 to 40', () => {
    for (let s = 1; s <= 40; s++) expect(decodePaintState(encodePaintState(s))).toBe(s);
    expect(encodePaintState(1)).toBe('4');
    expect(encodePaintState(2)).toBe('8');
    expect(encodePaintState(3)).toBe('0c');
    expect(encodePaintState(4)).toBe('1c');
    expect(encodePaintState(17)).toBe('00ec');
  });

  test('each color on the plate makes one filament, with a tool index per color', () => {
    const st = stl();
    const blue: MfObject = { name: 'blue', stl: st, color: '#0000ff' };
    const green: MfObject = { name: 'green', stl: st, color: '#00ff00' };
    const same: MfObject = { name: 'same', stl: st, color: '#0000ff' };
    expect(plateColors([blue, green])).toEqual(['#0000ff', '#00ff00']);
    expect(needsPlate3mf([blue, green], [], S)).toBe(true);
    expect(needsPlate3mf([blue, same], [], S)).toBe(false);
    expect(needsPlate3mf([blue], [], S)).toBe(false);
    // Painted triangle: base color is filament 2 (code 8), paint is filament 3 (state 3, code 0c).
    const painted: MfObject = { name: 'painted', stl: st, color: '#00ff00', paint: [{ color: '#ff0000', positions: firstTriangle(st) }] };
    expect(plateColors([blue, painted])).toEqual(['#0000ff', '#00ff00', '#ff0000']);
    const zip = buildPlate3mf({ engine: 'orca', objects: [blue, painted], blockers: [], settings: S });
    const model = new TextDecoder().decode(unzipSync(zip)['3D/3dmodel.model']);
    expect(model.match(/paint_color="8"/g)?.length).toBe(11);
    expect(model.match(/paint_color="0c"/g)?.length).toBe(1);
    // The 3MF reader maps the codes back to the object base color and the redness.
    const res = parse3mf(zip, 'plate.3mf');
    expect(res.objects[1].color).toBe('#00ff00');
    expect(res.objects[1].paint.length).toBe(1);
    expect(res.objects[1].paint[0].color).toBe('#ff0000');
  });

  test('PrusaSlicer ini and OrcaSlicer profiles repeat filament values for each color', () => {
    const colors = ['#6ea8fe', '#22c55e'];
    const ini = buildConfigIni('prusaslicer', S, colors);
    expect(ini).toContain('filament_colour = #6ea8fe,#22c55e');
    expect(ini).toContain('single_extruder_multi_material = 1');
    expect(ini).toContain(`filament_diameter = ${S.filamentDiameter},${S.filamentDiameter}`);
    expect(ini).toContain(`temperature = ${Math.round(S.nozzleTemp)},${Math.round(S.nozzleTemp)}`);
    const single = buildConfigIni('prusaslicer', S, ['#6ea8fe']);
    expect(single).not.toContain('single_extruder_multi_material');
    expect(single).not.toContain('filament_colour');
    const orca = buildOrcaProfiles(S, colors);
    expect(orca.filaments.length).toBe(2);
    expect(orca.filaments[0].filament_colour).toEqual(['#6ea8fe']);
    expect(orca.filaments[1].filament_colour).toEqual(['#22c55e']);
    expect(orca.filaments[1].name).toBe('MeshSlice 2');
    expect(buildOrcaProfiles(S).filaments.length).toBe(1);
  });

  test('external slices expand multi-tool Prusa templates for each color on the plate', () => {
    const xl = PRINTER_PRESETS.find((p) => p.id === 'prusa-xl')!.patch;
    const indx = PRINTER_PRESETS.find((p) => p.id === 'prusa-core-one-indx')!.patch;
    const colors = ['#6ea8fe', '#22c55e'];
    // Original Prusa XL: two colors use the multi-tool start and end, not the single-tool fallback.
    const xlIni = buildConfigIni('prusaslicer', { ...S, ...xl }, colors);
    expect(xlIni).toContain('T1 S1 L0 D0 ; pick tool 1');
    expect(xlIni).toContain('; purge tool 1');
    expect(xlIni).toContain('M104 T1 S215 ; set extruder temp');
    expect(xlIni).toContain('M104 T1 S0');
    expect(xlIni).not.toContain('T2 S1 L0 D0');
    expect(xlIni).not.toContain('; Single-tool print');
    const xlOrca = buildOrcaProfiles({ ...S, ...xl }, colors);
    expect(String(xlOrca.machine.machine_start_gcode)).toContain('; purge tool 1');
    expect(String(xlOrca.machine.machine_start_gcode)).toContain('M862.1 T1 P0.4 ; nozzle check');
    expect(String(xlOrca.machine.machine_end_gcode)).toContain('M104 T1 S0');
    expect(String(xlOrca.machine.machine_end_gcode)).not.toContain('M104 T2 S0');
    // One color keeps the single-tool path.
    const xlOne = buildConfigIni('prusaslicer', { ...S, ...xl }, ['#6ea8fe']);
    expect(xlOne).toContain('; Single-tool print');
    expect(xlOne).not.toContain('T1 S1 L0 D0');
    // CORE One INDX heats each used tool and turns each used heater off at the end.
    const indxIni = buildConfigIni('prusaslicer', { ...S, ...indx }, colors);
    expect(indxIni).toContain('M104 T1 S215 ; set nozzle temp');
    expect(indxIni).toContain('M104 T1 S0');
    expect(indxIni).not.toContain('M104 T2 S0');
    const indxOrca = buildOrcaProfiles({ ...S, ...indx }, colors);
    expect(String(indxOrca.machine.machine_end_gcode)).toContain('M104 T1 S0');
    expect(String(indxOrca.machine.machine_end_gcode)).not.toContain('M104 T2 S0');
    const indxOne = buildConfigIni('prusaslicer', { ...S, ...indx }, ['#6ea8fe']);
    expect(indxOne).toContain('M104 T0 S0');
    expect(indxOne).not.toContain('M104 T1 S0');
  });

  test('an external slice sends the object colors and paint, and says paint goes as tool changes', async () => {
    useStore.setState({
      objects: [
        {
          id: 'box-1',
          name: 'Box',
          color: '#6ea8fe',
          manifold: getKernel().Manifold.cube([20, 20, 10], true).translate([110, 110, 5]),
          position: [0, 0, 0],
          rotation: [0, 0, 0],
          scale: [1, 1, 1],
          visible: true,
        },
      ],
      selectedId: 'box-1',
      selectedIds: ['box-1'],
      settings: { ...DEFAULT_SETTINGS },
      tool: null,
      notice: null,
      gcode: null,
      sliceStats: null,
      preview: null,
      mode: 'model',
    });
    const id = useStore.getState().objects[0].id;
    // Paint the face at local x = +10 (world x = 120) with its real world triangles.
    const obj = useStore.getState().objects[0];
    const { worldTrianglePositions } = await import('../src/renderer/store');
    const all = worldTrianglePositions(obj);
    let xFace = -1;
    for (let t = 0; t < all.length / 9; t++) {
      const o = t * 9;
      if (Math.abs(all[o] - 120) < 1e-4 && Math.abs(all[o + 3] - 120) < 1e-4 && Math.abs(all[o + 6] - 120) < 1e-4) {
        xFace = t;
        break;
      }
    }
    expect(xFace).toBeGreaterThanOrEqual(0);
    useStore.getState().paintTriangles(id, all.slice(xFace * 9, xFace * 9 + 18), '#22c55e', false);

    const calls: { objects: { name: string; color?: string; paint?: { color: string; positions: Float32Array }[] }[] }[] = [];
    Object.defineProperty(globalThis, 'window', {
      value: {
        api: {
          runSlicer: async (req: (typeof calls)[number]) => {
            calls.push(req);
            return { ok: true, gcode: 'G90\nM83\nG1 X10 Y10 E1 F1200\nG1 X20 Y10 E1\n' };
          },
        },
      },
      configurable: true,
      writable: true,
    });
    try {
      useStore.getState().setSettings({ engine: 'prusaslicer' });
      await useStore.getState().sliceNow();
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
    expect(calls.length).toBe(1);
    expect(calls[0].objects[0].color).toBe('#6ea8fe');
    expect(calls[0].objects[0].paint?.length).toBe(1);
    expect(calls[0].objects[0].paint![0].color).toBe('#22c55e');
    const note = useStore.getState().notice;
    expect(note?.kind).toBe('info');
    expect(note?.text).toContain('one filament per color');
    expect(note?.text).not.toContain('plain STL');
    expect(useStore.getState().gcode).not.toBeNull();
  });
  test('two object colors on an external slice also show the filament note', async () => {
    const M = getKernel().Manifold;
    const boxAt = (x: number) => M.cube([20, 20, 10], true).translate([x, 110, 5]);
    useStore.setState({
      objects: [
        {
          id: 'a',
          name: 'A',
          color: '#0000ff',
          manifold: boxAt(110),
          position: [0, 0, 0],
          rotation: [0, 0, 0],
          scale: [1, 1, 1],
          visible: true,
        },
        {
          id: 'b',
          name: 'B',
          color: '#00ff00',
          manifold: boxAt(160),
          position: [0, 0, 0],
          rotation: [0, 0, 0],
          scale: [1, 1, 1],
          visible: true,
        },
      ],
      selectedId: null,
      selectedIds: [],
      settings: { ...DEFAULT_SETTINGS },
      tool: null,
      notice: null,
      gcode: null,
      sliceStats: null,
      preview: null,
      mode: 'model',
    });
    const calls: { objects: { color?: string }[] }[] = [];
    Object.defineProperty(globalThis, 'window', {
      value: {
        api: {
          runSlicer: async (req: (typeof calls)[number]) => {
            calls.push(req);
            return { ok: true, gcode: 'G90\nM83\nG1 X10 Y10 E1 F1200\nG1 X20 Y10 E1\n' };
          },
        },
      },
      configurable: true,
      writable: true,
    });
    try {
      useStore.getState().setSettings({ engine: 'orca', objectColors: false });
      await useStore.getState().sliceNow();
      expect(useStore.getState().notice?.text ?? '').toContain('print in one filament');
      useStore.getState().setSettings({ objectColors: true });
      await useStore.getState().sliceNow();
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
    // By default unpainted models share one filament; the option gives each color its own.
    expect(calls[0].objects.map((o) => o.color)).toEqual(['#0000ff', '#0000ff']);
    expect(calls[1].objects.map((o) => o.color)).toEqual(['#0000ff', '#00ff00']);
    expect(useStore.getState().notice?.kind).toBe('info');
    expect(useStore.getState().notice?.text).toContain('one filament per color');
  });
});
