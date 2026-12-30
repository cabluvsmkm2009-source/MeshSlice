import { describe, expect, test } from 'bun:test';
import { inflateRawSync } from 'node:zlib';
import { buildPlate3mf, needsPlate3mf, objectOverride, type MfObject } from '../electron/three-mf';
import { buildZip, crc32 } from '../electron/zip';
import { DEFAULT_SETTINGS, type PrintSettings } from '../src/core/types';

/** Binary STL of a box as triangle soup. */
function boxStl(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): Uint8Array {
  const quads = [
    [
      [x0, y0, z0],
      [x0, y1, z0],
      [x1, y1, z0],
      [x1, y0, z0],
    ],
    [
      [x0, y0, z1],
      [x1, y0, z1],
      [x1, y1, z1],
      [x0, y1, z1],
    ],
    [
      [x0, y0, z0],
      [x1, y0, z0],
      [x1, y0, z1],
      [x0, y0, z1],
    ],
    [
      [x0, y1, z0],
      [x0, y1, z1],
      [x1, y1, z1],
      [x1, y1, z0],
    ],
    [
      [x0, y0, z0],
      [x0, y0, z1],
      [x0, y1, z1],
      [x0, y1, z0],
    ],
    [
      [x1, y0, z0],
      [x1, y1, z0],
      [x1, y1, z1],
      [x1, y0, z1],
    ],
  ];
  const tris: number[][][] = [];
  for (const q of quads) tris.push([q[0], q[1], q[2]], [q[0], q[2], q[3]]);
  return cubeStlFromTris(tris);
}

function cubeStlFromTris(tris: number[][][]): Uint8Array {
  const buf = Buffer.alloc(84 + tris.length * 50);
  buf.write('MeshSlice test STL', 0, 'ascii');
  buf.writeUInt32LE(tris.length, 80);
  let off = 84;
  for (const t of tris) {
    for (let k = 0; k < 3; k++) {
      for (let j = 0; j < 3; j++) buf.writeFloatLE(t[k][j], off + 12 + k * 12 + j * 4);
    }
    off += 50;
  }
  return new Uint8Array(buf);
}

/** Read a ZIP made by buildZip, checking sizes and CRC. */
function unzip(buf: Buffer): Map<string, string> {
  const eocd = buf.length - 22;
  expect(buf.readUInt32LE(eocd)).toBe(0x06054b50);
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    expect(buf.readUInt32LE(localOff)).toBe(0x04034b50);
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const packed = buf.subarray(dataStart, dataStart + compSize);
    const raw = method === 8 ? inflateRawSync(packed) : packed;
    expect(raw.length).toBe(size);
    expect(crc32(raw)).toBe(crc);
    out.set(name, raw.toString('utf8'));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const plate: PrintSettings = {
  ...DEFAULT_SETTINGS,
  perimeters: 2,
  topLayers: 3,
  bottomLayers: 3,
  infillDensity: 15,
  infillPattern: 'grid',
};
const cube = boxStl(30, 50, 60, 80, 0, 10);

describe('3MF plate for external slicers', () => {
  test('zip stores entries with valid size and CRC', () => {
    const zip = buildZip([
      { name: 'a/one.txt', data: Buffer.from('hello 3mf') },
      { name: 'b.txt', data: Buffer.from('x'.repeat(2000)) },
    ]);
    const files = unzip(zip);
    expect(files.get('a/one.txt')).toBe('hello 3mf');
    expect(files.get('b.txt')).toBe('x'.repeat(2000));
  });

  test('object overrides use engine option names and only changed values', () => {
    expect(objectOverride('prusaslicer', { perimeters: 1, infillDensity: 0, infillPattern: 'lines' }, plate)).toEqual({
      perimeters: '1',
      fill_density: '0%',
      fill_pattern: 'line',
    });
    expect(objectOverride('orca', { topLayers: 5, bottomLayers: 3, infillDensity: 40, infillPattern: 'concentric' }, plate)).toEqual({
      top_shell_layers: '5',
      sparse_infill_density: '40%',
      sparse_infill_pattern: 'concentric',
    });
    expect(
      objectOverride('orca', { perimeters: 2, topLayers: 3, bottomLayers: 3, infillDensity: 15, infillPattern: 'grid' }, plate),
    ).toEqual({});
    expect(objectOverride('orca', undefined, plate)).toEqual({});
  });

  test('needs a 3MF only for object settings or blockers', () => {
    const plain: MfObject = { name: 'plain', stl: cube };
    const custom: MfObject = { name: 'custom', stl: cube, settings: { perimeters: 1 } };
    const same: MfObject = { name: 'same', stl: cube, settings: { perimeters: 2, infillDensity: 15 } };
    expect(needsPlate3mf([plain], [], plate)).toBe(false);
    expect(needsPlate3mf([same], [], plate)).toBe(false);
    expect(needsPlate3mf([plain, custom], [], plate)).toBe(true);
    expect(needsPlate3mf([plain], [cube], plate)).toBe(true);
  });

  test('PrusaSlicer plate has object settings and a SupportBlocker volume', () => {
    const zip = buildPlate3mf({
      engine: 'prusaslicer',
      objects: [
        { name: 'left', stl: cube, settings: { perimeters: 1, topLayers: 1, bottomLayers: 1, infillDensity: 0, infillPattern: 'lines' } },
        { name: 'right', stl: boxStl(90, 110, 60, 80, 0, 10) },
      ],
      blockers: [boxStl(32, 40, 62, 70, 0, 5)],
      settings: plate,
    });
    const files = unzip(zip);
    expect([...files.keys()].sort()).toEqual(['3D/3dmodel.model', 'Metadata/Slic3r_PE_model.config', '[Content_Types].xml', '_rels/.rels']);
    const cfg = files.get('Metadata/Slic3r_PE_model.config')!;
    expect(cfg).toContain('<metadata type="object" key="perimeters" value="1"/>');
    expect(cfg).toContain('<metadata type="object" key="fill_density" value="0%"/>');
    expect(cfg).toContain('<metadata type="object" key="fill_pattern" value="line"/>');
    expect(cfg).not.toContain('key="wall_loops"');
    // Two objects, each with a model part volume and a blocker volume.
    expect(cfg.match(/value="ModelPart"/g)?.length).toBe(2);
    expect(cfg.match(/value="SupportBlocker"/g)?.length).toBe(2);
    expect(cfg).toContain('<volume firstid="0" lastid="11">');
    expect(cfg).toContain('<volume firstid="12" lastid="23">');
    const model = files.get('3D/3dmodel.model')!;
    expect(model.match(/<triangle /g)?.length).toBe(48); // (12 + 12) per object
    expect(model.match(/<item objectid=/g)?.length).toBe(2);
  });

  test('OrcaSlicer plate has parts with subtypes and matching component ids', () => {
    const zip = buildPlate3mf({
      engine: 'orca',
      objects: [{ name: 'part', stl: cube, settings: { perimeters: 1, infillDensity: 0, infillPattern: 'lines' } }],
      blockers: [boxStl(32, 40, 62, 70, 0, 5)],
      settings: plate,
    });
    const files = unzip(zip);
    expect([...files.keys()].sort()).toEqual(['3D/3dmodel.model', 'Metadata/model_settings.config', '[Content_Types].xml', '_rels/.rels']);
    const cfg = files.get('Metadata/model_settings.config')!;
    expect(cfg).toContain('<metadata key="wall_loops" value="1"/>');
    expect(cfg).toContain('<metadata key="sparse_infill_density" value="0%"/>');
    expect(cfg).toContain('<metadata key="sparse_infill_pattern" value="line"/>');
    expect(cfg).not.toContain('key="perimeters"');
    expect(cfg).toContain('<part id="1" subtype="normal_part">');
    expect(cfg).toContain('<part id="2" subtype="support_blocker">');
    expect(cfg).toContain('<object id="3">');
    const model = files.get('3D/3dmodel.model')!;
    expect(model).toContain('<object id="3" type="model">');
    expect(model).toContain('<component objectid="1"');
    expect(model).toContain('<component objectid="2"');
    expect(model).toContain('<item objectid="3"');
    expect(model.match(/<triangle /g)?.length).toBe(24);
  });
});
