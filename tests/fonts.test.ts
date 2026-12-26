import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import Module from 'manifold-3d';
import { setKernel } from '../src/core/kernel';
import { flattenFontPath, fontTextToManifold } from '../src/core/textFont';
import { deleteFont, fontDisplayName, fontFilePath, MAX_FONT_BYTES, readFont, saveFont } from '../electron/fonts';
import { loadStoredState, saveStoredState } from '../src/renderer/persist';
import type { FontFile } from '../src/shared/api';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { useStore, worldManifold } from '../src/renderer/store';

const FONT = new Uint8Array(await fs.readFile(path.join(import.meta.dir, 'fixtures', 'ABeeZee-Regular.ttf')));

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

type Solid = ReturnType<typeof fontTextToManifold>;
const span = (m: Solid, axis: number) => {
  const b = m.boundingBox();
  return b.max[axis] - b.min[axis];
};

describe('outline font text', () => {
  test('text becomes one solid with the requested depth, cap height and centred X/Y', () => {
    const solid = fontTextToManifold('H', { height: 10, depth: 2, data: FONT, name: 'ABeeZee' });
    expect(solid.isEmpty()).toBe(false);
    expect(solid.volume()).toBeGreaterThan(10);
    expect(span(solid, 1)).toBeCloseTo(10, 2);
    expect(span(solid, 2)).toBeCloseTo(2, 3);
    expect(span(solid, 0)).toBeGreaterThan(5);
    const bb = solid.boundingBox();
    expect(bb.min[2]).toBeCloseTo(0, 4);
    expect((bb.min[0] + bb.max[0]) / 2).toBeCloseTo(0, 3);
    expect((bb.min[1] + bb.max[1]) / 2).toBeCloseTo(0, 3);
  });

  test('holes in letters stay open and lowercase keeps its own shapes', () => {
    const make = (text: string) => fontTextToManifold(text, { height: 10, depth: 2, data: FONT, name: 'ABeeZee' });
    expect(make('H').genus()).toBe(0);
    expect(make('O').genus()).toBe(1);
    expect(make('8').genus()).toBe(2);
    expect(make('B').genus()).toBe(2);
    expect(make('@').genus()).toBe(1);
    // Lowercase 'a' is x-height, clearly shorter than capital 'A' (which has a small apex overshoot).
    expect(span(make('A'), 1)).toBeGreaterThan(9.5);
    expect(span(make('A'), 1)).toBeLessThan(10.5);
    expect(span(make('a'), 1)).toBeLessThan(9);
    expect(span(make('A'), 1) - span(make('a'), 1)).toBeGreaterThan(1.5);
    // The same word in upper and lower case is not the same width.
    expect(Math.abs(span(make('Hello'), 0) - span(make('HELLO'), 0))).toBeGreaterThan(0.5);
  });

  test('spaces add width and a second line makes the text taller', () => {
    const make = (text: string) => fontTextToManifold(text, { height: 8, depth: 1.5, data: FONT, name: 'ABeeZee' });
    expect(span(make('A A'), 0)).toBeGreaterThan(span(make('AA'), 0));
    expect(span(make('A\nA'), 1)).toBeGreaterThan(15);
    expect(span(make('A\nA'), 2)).toBeCloseTo(1.5, 3);
  });

  test('bad input gives clear errors', () => {
    const opts = { height: 10, depth: 2, data: FONT, name: 'ABeeZee' };
    expect(() => fontTextToManifold('   ', opts)).toThrow('Enter some text first.');
    expect(() => fontTextToManifold('a'.repeat(301), opts)).toThrow('300 characters or fewer');
    expect(() => fontTextToManifold('A中', opts)).toThrow(/font "ABeeZee" cannot show "中"/);
    expect(() => fontTextToManifold('A', { ...opts, height: 0 })).toThrow('height must be greater than zero');
    expect(() => fontTextToManifold('A', { ...opts, depth: -1 })).toThrow('depth must be greater than zero');
    expect(() => fontTextToManifold('A', { ...opts, data: new Uint8Array([1, 2, 3, 4]) })).toThrow('not a font file');
    expect(() => fontTextToManifold('A', { ...opts, data: new Uint8Array(0) })).toThrow('could not be read');
  });

  test('font collections, WOFF2 and unreadable TTF files get honest messages', () => {
    const opts = { height: 10, depth: 2, data: FONT, name: 'My Font' };
    const ttc = new Uint8Array(16);
    ttc.set([0x74, 0x74, 0x63, 0x66], 0); // ttcf
    expect(() => fontTextToManifold('A', { ...opts, data: ttc })).toThrow(/font collection \(\.ttc\), which MeshSlice Studio cannot read/);
    const woff2 = new Uint8Array(16);
    woff2.set([0x77, 0x4f, 0x46, 0x32], 0); // wOF2
    expect(() => fontTextToManifold('A', { ...opts, data: woff2 })).toThrow('is a WOFF2 file, which MeshSlice Studio cannot read');
    // Valid TTF signature, but nothing behind it: the opentype.js reason is kept.
    const broken = new Uint8Array(64);
    broken.set([0x00, 0x01, 0x00, 0x00], 0);
    expect(() => fontTextToManifold('A', { ...opts, data: broken })).toThrow(/could not be read \(.+\)\. The file may be damaged/);
  });
});

describe('curve flattening', () => {
  test('a cubic curve becomes a smooth closed contour on the exact curve', () => {
    const contours = flattenFontPath(
      [
        { type: 'M', x: 0, y: 0 },
        { type: 'C', x1: 0, y1: -10, x2: 10, y2: -10, x: 10, y: 0 },
        { type: 'Z' },
      ],
      0.5,
    );
    expect(contours.length).toBe(1);
    const pts = contours[0];
    expect(pts.length).toBeGreaterThanOrEqual(10);
    // A closed contour does not repeat its first point at the end.
    expect(pts[0]).toEqual([0, 0]);
    expect(pts[pts.length - 1]).not.toEqual([0, 0]);
    // Top of the curve is at (5, -7.5) for this shape.
    const ys = pts.map((p) => p[1]);
    expect(Math.min(...ys)).toBeCloseTo(-7.5, 1);
    expect(pts.some((p) => Math.abs(p[0] - 5) < 0.3 && Math.abs(p[1] + 7.5) < 0.3)).toBe(true);
    // All points stay on or inside the bounding box of the curve.
    for (const [x, y] of pts) {
      expect(x).toBeGreaterThanOrEqual(-1e-6);
      expect(x).toBeLessThanOrEqual(10.000001);
      expect(y).toBeGreaterThanOrEqual(-7.6);
      expect(y).toBeLessThanOrEqual(1e-6);
    }
  });

  test('a quadratic curve flattens, and two contours stay separate', () => {
    const contours = flattenFontPath(
      [
        { type: 'M', x: 0, y: 0 },
        { type: 'Q', x1: 5, y1: -10, x: 10, y: 0 },
        { type: 'Z' },
        { type: 'M', x: 20, y: 0 },
        { type: 'L', x: 25, y: 0 },
        { type: 'L', x: 25, y: 5 },
        { type: 'Z' },
      ],
      0.5,
    );
    expect(contours.length).toBe(2);
    const ys = contours[0].map((p) => p[1]);
    expect(Math.min(...ys)).toBeCloseTo(-5, 1);
    expect(contours[0].some((p) => Math.abs(p[0] - 5) < 0.3 && Math.abs(p[1] + 5) < 0.3)).toBe(true);
    expect(contours[1]).toEqual([
      [20, 0],
      [25, 0],
      [25, 5],
    ]);
  });
});

/** Build a WOFF 1.0 file from a TTF, the way a web font is packed. */
function ttfToWoff(ttf: Uint8Array): Uint8Array {
  const dv = new DataView(ttf.buffer, ttf.byteOffset, ttf.byteLength);
  const flavor = dv.getUint32(0);
  const numTables = dv.getUint16(4);
  const entries = [];
  for (let i = 0; i < numTables; i++) {
    const base = 12 + i * 16;
    const tag = dv.getUint32(base);
    const checksum = dv.getUint32(base + 4);
    const offset = dv.getUint32(base + 8);
    const length = dv.getUint32(base + 12);
    const data = ttf.subarray(offset, offset + length);
    const z = new Uint8Array(zlib.deflateSync(data));
    const comp = z.length < length ? z : data;
    entries.push({ tag, checksum, length, comp });
  }
  const pad = (n: number) => (n + 3) & ~3;
  const dirSize = 44 + numTables * 20;
  const out = new Uint8Array(dirSize + entries.reduce((s, e) => s + pad(e.comp.length), 0));
  const ov = new DataView(out.buffer);
  ov.setUint32(0, 0x774f4646); // 'wOFF'
  ov.setUint32(4, flavor);
  ov.setUint32(8, out.length);
  ov.setUint16(12, numTables);
  ov.setUint16(14, 0);
  ov.setUint32(16, 12 + numTables * 16 + entries.reduce((s, e) => s + pad(e.length), 0));
  ov.setUint16(20, 1);
  ov.setUint16(22, 0);
  let pos = dirSize;
  entries.forEach((e, i) => {
    const b = 44 + i * 20;
    ov.setUint32(b, e.tag);
    ov.setUint32(b + 4, pos);
    ov.setUint32(b + 8, e.comp.length);
    ov.setUint32(b + 12, e.length);
    ov.setUint32(b + 16, e.checksum);
    out.set(e.comp, pos);
    pos += pad(e.comp.length);
  });
  return out;
}

describe('WOFF fonts', () => {
  test('a WOFF copy of the font builds the same solid as the TTF', () => {
    const woff = ttfToWoff(FONT);
    expect(Array.from(woff.slice(0, 4))).toEqual([0x77, 0x4f, 0x46, 0x46]);
    const ttfSolid = fontTextToManifold('Hello', { height: 10, depth: 2, data: FONT, name: 'ABeeZee' });
    const woffSolid = fontTextToManifold('Hello', { height: 10, depth: 2, data: woff, name: 'ABeeZee WOFF' });
    expect(woffSolid.volume()).toBeCloseTo(ttfSolid.volume(), 1);
    expect(span(woffSolid, 0)).toBeCloseTo(span(ttfSolid, 0), 2);
    expect(span(woffSolid, 1)).toBeCloseTo(span(ttfSolid, 1), 2);
    expect(span(woffSolid, 2)).toBeCloseTo(2, 3);
    expect(woffSolid.genus()).toBe(-2);
  });
});

describe('font files on disk', () => {
  let dir = '';

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ms-fonts-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  test('saveFont copies the bytes and readFont returns them', async () => {
    const font = await saveFont(dir, 'ABeeZee-Regular.ttf', FONT);
    expect(font.id).toMatch(/^font_[a-z0-9]{6,32}$/);
    expect(font.name).toBe('ABeeZee Regular');
    expect(font.ext).toBe('ttf');
    expect(await fs.readFile(path.join(dir, 'fonts', `${font.id}.ttf`))).toEqual(Buffer.from(FONT));
    expect(await readFont(dir, font)).toEqual(FONT);

    await deleteFont(dir, font);
    await expect(fs.readFile(path.join(dir, 'fonts', `${font.id}.ttf`))).rejects.toThrow();
    await expect(readFont(dir, font)).rejects.toThrow('could not be found');
    // A second delete is fine.
    await deleteFont(dir, font);
  });

  test('fontDisplayName makes a tidy name from the file name', () => {
    expect(fontDisplayName('/x/y/ABeeZee-Regular.ttf')).toBe('ABeeZee Regular');
    expect(fontDisplayName('Open_Sans.otf')).toBe('Open Sans');
    expect(fontDisplayName('my font.woff')).toBe('my font');
    expect(fontDisplayName('.ttf')).toBe('Font');
    expect(fontDisplayName('x'.repeat(100) + '.ttf').length).toBe(60);
  });

  test('only TTF, OTF and WOFF files up to 20 MB are accepted', async () => {
    await expect(saveFont(dir, 'evil.exe', FONT)).rejects.toThrow('Use a TTF, OTF or WOFF file');
    await expect(saveFont(dir, 'modern.woff2', FONT)).rejects.toThrow('Use a TTF, OTF or WOFF file');
    await expect(saveFont(dir, 'empty.ttf', new Uint8Array(0))).rejects.toThrow('empty');
    const huge = new Uint8Array(MAX_FONT_BYTES + 1);
    await expect(saveFont(dir, 'huge.ttf', huge)).rejects.toThrow('too large');
    const otf = await saveFont(dir, 'Font.OTF', FONT);
    expect(otf.ext).toBe('otf');
    const woff = await saveFont(dir, 'web.woff', FONT);
    expect(woff.ext).toBe('woff');
    await expect(fs.stat(path.join(dir, 'fonts', `${woff.id}.woff`))).resolves.toBeTruthy();
  });

  test('bad font entries cannot point outside the fonts folder', async () => {
    expect(() => fontFilePath(dir, { id: '../escape', name: 'x', ext: 'ttf' })).toThrow('not valid');
    expect(() => fontFilePath(dir, { id: 'font_abcdef', name: 'x', ext: 'exe' })).toThrow('not valid');
    expect(() => fontFilePath(dir, { id: 'font_abcdef', name: 'x', ext: '../ttf' })).toThrow('not valid');
    await expect(readFont(dir, { id: 'font_abcdef', name: 'X', ext: 'exe' })).rejects.toThrow('not valid');
    await expect(deleteFont(dir, { id: 'font_abcdef', name: 'X', ext: 'exe' })).rejects.toThrow('not valid');
  });
});

describe('font list is kept between starts', () => {
  const store = new Map<string, string>();
  const hadLocal = 'localStorage' in globalThis;
  const savedLocal = (globalThis as { localStorage?: unknown }).localStorage;

  beforeEach(() => {
    store.clear();
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    if (hadLocal) {
      Object.defineProperty(globalThis, 'localStorage', { value: savedLocal, configurable: true, writable: true });
    } else {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  test('valid fonts round-trip and bad entries are dropped', () => {
    saveStoredState({
      userFonts: [
        { id: 'font_abc123', name: ' My Font ', ext: 'ttf' },
        { id: 'font_abc123', name: 'Duplicate', ext: 'ttf' },
        { id: '../escape', name: 'Bad id', ext: 'ttf' },
        { id: 'font_def456', name: 'Bad ext', ext: 'exe' },
        { id: 'font_ghi789', name: '', ext: 'otf' },
        { id: 'font_jkl012', name: 'Web', ext: 'woff' },
      ],
      textFontId: 'font_jkl012',
    } as unknown as Parameters<typeof saveStoredState>[0]);
    const loaded = loadStoredState();
    expect(loaded.userFonts).toEqual([
      { id: 'font_abc123', name: 'My Font', ext: 'ttf' },
      { id: 'font_jkl012', name: 'Web', ext: 'woff' },
    ]);
    expect(loaded.textFontId).toBe('font_jkl012');
  });

  test('old state without fonts loads with an empty list and the block font', () => {
    store.set('meshslice:state:v1', JSON.stringify({ settings: {} }));
    const loaded = loadStoredState();
    expect(loaded.userFonts).toEqual([]);
    expect(loaded.textFontId).toBe('block');
  });

  test('the picked font survives only when it is still in the list', () => {
    const base = {
      userFonts: [{ id: 'font_abc123', name: 'My Font', ext: 'ttf' }],
    } as unknown as Parameters<typeof saveStoredState>[0];
    saveStoredState({ ...base, textFontId: 'font_abc123' } as typeof base);
    expect(loadStoredState().textFontId).toBe('font_abc123');
    saveStoredState({ ...base, textFontId: 'font_gone99' } as typeof base);
    expect(loadStoredState().textFontId).toBe('block');
    saveStoredState({ ...base, textFontId: 42 } as unknown as typeof base);
    expect(loadStoredState().textFontId).toBe('block');
  });
});

describe('store font actions', () => {
  const calls: string[] = [];
  const api = {
    openFont: async (): Promise<FontFile | null> => ({ id: 'font_open01', name: 'Opened', ext: 'ttf' }),
    readFont: async (_f: FontFile): Promise<Uint8Array> => FONT,
    deleteFont: async (_f: FontFile): Promise<void> => {},
  };

  const font = (id: string, name = 'ABeeZee'): FontFile => ({ id, name, ext: 'ttf' });

  afterAll(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  beforeEach(() => {
    calls.length = 0;
    api.openFont = async () => ({ id: 'font_open01', name: 'Opened', ext: 'ttf' });
    api.readFont = async (f) => {
      calls.push(`read:${f.id}`);
      return FONT;
    };
    api.deleteFont = async (f) => {
      calls.push(`delete:${f.id}`);
    };
    Object.defineProperty(globalThis, 'window', {
      value: {
        api: {
          openFont: () => {
            calls.push('open');
            return api.openFont();
          },
          readFont: (f: FontFile) => api.readFont(f),
          deleteFont: (f: FontFile) => api.deleteFont(f),
          setDirty: () => {},
          onSlicerProgress: () => () => {},
        },
      },
      configurable: true,
      writable: true,
    });
    useStore.setState({
      objects: [],
      selectedId: null,
      selectedIds: [],
      mode: 'model',
      settings: { ...DEFAULT_SETTINGS },
      tool: null,
      preview: null,
      gcode: null,
      sliceStats: null,
      sliceSource: null,
      busy: false,
      busyText: '',
      notice: null,
      past: [],
      future: [],
      dirty: false,
      userFonts: [],
      textFontId: 'block',
      otherPlates: [],
      activePlateId: 'plate_test',
      activePlateName: 'Plate 1',
    });
  });

  test('addFont adds the entry, picks it, and Cancel changes nothing', async () => {
    const added = await useStore.getState().addFont();
    expect(added?.id).toBe('font_open01');
    expect(useStore.getState().userFonts).toEqual([{ id: 'font_open01', name: 'Opened', ext: 'ttf' }]);
    expect(useStore.getState().textFontId).toBe('font_open01');
    expect(useStore.getState().notice?.text).toContain('Added font "Opened"');

    api.openFont = async () => null;
    const none = await useStore.getState().addFont();
    expect(none).toBeNull();
    expect(useStore.getState().userFonts.length).toBe(1);
    expect(useStore.getState().textFontId).toBe('font_open01');
  });

  test('setTextFont picks a listed font and falls back to the block font for unknown ids', () => {
    useStore.setState({ userFonts: [font('font_pick01', 'Pick')] });
    useStore.getState().setTextFont('font_pick01');
    expect(useStore.getState().textFontId).toBe('font_pick01');
    useStore.getState().setTextFont('block');
    expect(useStore.getState().textFontId).toBe('block');
    useStore.getState().setTextFont('font_nope99');
    expect(useStore.getState().textFontId).toBe('block');
  });

  test('an add error is shown without the IPC prefix', async () => {
    api.openFont = async () => {
      throw new Error("Error invoking remote method 'font:open': Error: This is not a font file MeshSlice can read. Use a TTF, OTF or WOFF file.");
    };
    const res = await useStore.getState().addFont();
    expect(res).toBeNull();
    expect(useStore.getState().notice?.kind).toBe('error');
    expect(useStore.getState().notice?.text).toBe('This is not a font file MeshSlice can read. Use a TTF, OTF or WOFF file.');
  });

  test('addTextObject with an added font builds text from the font bytes and reads them once', async () => {
    useStore.setState({ userFonts: [font('font_store01')] });
    await useStore.getState().addTextObject('Hi', 10, 2, 'font_store01');
    await useStore.getState().addTextObject('O', 10, 2, 'font_store01');
    const st = useStore.getState();
    expect(st.notice).toBeNull();
    expect(st.objects.length).toBe(2);
    expect(st.objects[0].name).toBe('Hi');
    expect(calls.filter((c) => c.startsWith('read:'))).toEqual(['read:font_store01']);
    const bb = worldManifold(st.objects[1]).boundingBox();
    expect(bb.max[2] - bb.min[2]).toBeCloseTo(2, 3);
    expect(st.objects[1].manifold.volume()).toBeGreaterThan(10);
  });

  test('embossText with an added font adds the solid to the model top', async () => {
    useStore.getState().addShape('box');
    const id = useStore.getState().objects[0].id;
    const before = useStore.getState().objects[0].manifold.volume();
    useStore.setState({ userFonts: [font('font_store02')] });
    await useStore.getState().embossText(id, 'H', 8, 2, 'font_store02');
    const obj = useStore.getState().objects.find((o) => o.id === id)!;
    expect(obj.manifold.volume()).toBeGreaterThan(before + 10);
    const bb = obj.manifold.boundingBox();
    expect(bb.max[2]).toBeGreaterThan(31.3);
    expect(bb.max[2]).toBeLessThan(32.01);
    expect(useStore.getState().notice?.kind).toBe('info');
  });

  test('a missing, removed or unreadable font gives a clear error and adds nothing', async () => {
    await useStore.getState().addTextObject('A', 10, 2, 'font_missing');
    expect(useStore.getState().objects.length).toBe(0);
    expect(useStore.getState().notice?.text).toContain('not in the list');

    useStore.setState({ userFonts: [font('font_store03', 'Lost')], notice: null });
    api.readFont = async () => {
      throw new Error("Error invoking remote method 'font:read': Error: The font could not be found.");
    };
    useStore.setState({ textFontId: 'font_store03' });
    await useStore.getState().addTextObject('A', 10, 2, 'font_store03');
    const st = useStore.getState();
    expect(st.objects.length).toBe(0);
    expect(st.notice?.kind).toBe('error');
    expect(st.notice?.text).toBe('Could not read the font "Lost". It was removed from the list. Add it again.');
    // The dead entry is gone, so the font can be added again without a duplicate.
    expect(st.userFonts).toEqual([]);
    expect(st.textFontId).toBe('block');
  });

  test('removeFont deletes the copy, drops the entry and returns to the block font', async () => {
    useStore.setState({ userFonts: [font('font_store04', 'Gone')], textFontId: 'font_store04' });
    await useStore.getState().removeFont('font_store04');
    const st = useStore.getState();
    expect(st.userFonts).toEqual([]);
    expect(st.textFontId).toBe('block');
    expect(calls).toEqual(['delete:font_store04']);
    expect(st.notice?.text).toContain('Removed font "Gone"');
    await useStore.getState().addTextObject('A', 10, 2, 'font_store04');
    expect(useStore.getState().objects.length).toBe(0);
  });

  test('a failed delete still drops the entry and says so', async () => {
    useStore.setState({ userFonts: [font('font_store05', 'Stuck')], textFontId: 'font_store05' });
    api.deleteFont = async () => {
      throw new Error('EACCES');
    };
    await useStore.getState().removeFont('font_store05');
    const st = useStore.getState();
    expect(st.userFonts).toEqual([]);
    expect(st.textFontId).toBe('block');
    expect(st.notice?.kind).toBe('error');
    expect(st.notice?.text).toBe('Removed "Stuck" from the list, but its font file could not be deleted.');
  });
});
