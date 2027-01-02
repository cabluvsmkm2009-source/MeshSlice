import { answerQuestions } from './answer';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import crypto from 'node:crypto';
import path from 'node:path';
import Module from 'manifold-3d';
import { buildPlate3mf } from '../electron/three-mf';
import { buildZip } from '../electron/zip';
import { trianglesOfManifold } from '../src/core/direct';
import { getKernel, setKernel } from '../src/core/kernel';
import { deserializeProject, serializeProject } from '../src/core/project';
import { trianglesToBinarySTL } from '../src/core/stl';
import { decodePaintState, parse3mf } from '../src/core/threemf';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { useStore, worldManifold } from '../src/renderer/store';

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

interface Box {
  v: [number, number, number][];
  t: [number, number, number][];
}

/** A closed 10 mm cube from (0,0,0) to (n,n,n), with outward faces. */
function boxData(x0 = 0, y0 = 0, z0 = 0, x1 = 10, y1 = 10, z1 = 10): Box {
  const v: [number, number, number][] = [
    [x0, y0, z0],
    [x1, y0, z0],
    [x1, y1, z0],
    [x0, y1, z0],
    [x0, y0, z1],
    [x1, y0, z1],
    [x1, y1, z1],
    [x0, y1, z1],
  ];
  const t: [number, number, number][] = [
    [0, 2, 1],
    [0, 3, 2],
    [4, 5, 6],
    [4, 6, 7],
    [0, 1, 5],
    [0, 5, 4],
    [1, 2, 6],
    [1, 6, 5],
    [2, 3, 7],
    [2, 7, 6],
    [3, 0, 4],
    [3, 4, 7],
  ];
  return { v, t };
}

function meshXml(box: Box, triExtra: Record<number, string> = {}): string {
  const vs = box.v.map((p) => `<vertex x="${p[0]}" y="${p[1]}" z="${p[2]}"/>`).join('');
  const ts = box.t
    .map((tri, i) => {
      const extra = triExtra[i] ? ` ${triExtra[i]}` : '';
      return `<triangle v1="${tri[0]}" v2="${tri[1]}" v3="${tri[2]}"${extra}/>`;
    })
    .join('');
  return `<mesh><vertices>${vs}</vertices><triangles>${ts}</triangles></mesh>`;
}

function boxSoup(box: Box): Float32Array {
  const out: number[] = [];
  for (const tri of box.t) {
    for (const vi of tri) out.push(box.v[vi][0], box.v[vi][1], box.v[vi][2]);
  }
  return Float32Array.from(out);
}

function zipOf(files: Record<string, string>): Uint8Array {
  return new Uint8Array(buildZip(Object.entries(files).map(([name, data]) => ({ name, data: Buffer.from(data, 'utf8') }))));
}

const CORE_NS = 'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"';
const PROD_NS = 'xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06"';

/** A plain 3MF model: two build items, a base material color, a per-triangle color, and a component. */
function plain3mf(unit = 'millimeter'): Uint8Array {
  const box = boxData();
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="${unit}" ${CORE_NS}>
 <metadata name="Application">TestCAD 1.0</metadata>
 <resources>
  <basematerials id="10"><base name="red" displaycolor="#FF0000"/><base name="blue" displaycolor="#0000FFFF"/></basematerials>
  <object id="1" name="Block" type="model" pid="10" pindex="0">${meshXml(box, { 0: 'pid="10" pindex="1"' })}</object>
  <object id="2" name="Child" type="model">${meshXml(box)}</object>
  <object id="3" name="Group" type="model"><components><component objectid="2" transform="1 0 0 0 1 0 0 0 1 5 0 0"/></components></object>
 </resources>
 <build>
  <item objectid="1" transform="1 0 0 0 1 0 0 0 1 10 20 30"/>
  <item objectid="3" transform="1 0 0 0 1 0 0 0 1 0 100 0"/>
 </build>
</model>`;
  return zipOf({ '3D/3dmodel.model': model });
}

/** Small cylinder with 55% of its faces missing, some flipped: open, and strict repair refuses it. */
function damagedCylinder(): Float32Array {
  const src = trianglesOfManifold(getKernel().Manifold.cylinder(2, 0.8, 0.8, 24));
  let state = 2 * 31 + src.length / 9;
  const rand = () => (state = (state * 16807) % 2147483647) / 2147483647;
  const out: number[] = [];
  for (let o = 0; o < src.length; o += 9) {
    if (rand() < 0.55) continue;
    const t = [...src.slice(o, o + 9)];
    if (rand() < 0.08) out.push(...t.slice(3, 6), ...t.slice(0, 3), ...t.slice(6));
    else out.push(...t);
  }
  return new Float32Array(out);
}

/** A plain 3MF model that holds one open triangle soup in one object. */
function open3mf(name: string, soup: Float32Array): Uint8Array {
  const verts: string[] = [];
  const tris: string[] = [];
  for (let i = 0; i + 8 < soup.length; i += 9) {
    const base = verts.length;
    for (let k = 0; k < 9; k += 3) {
      verts.push(`<vertex x="${soup[i + k]}" y="${soup[i + k + 1]}" z="${soup[i + k + 2]}"/>`);
    }
    tris.push(`<triangle v1="${base}" v2="${base + 1}" v3="${base + 2}"/>`);
  }
  const model = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" ${CORE_NS}><resources><object id="1" name="${name}" type="model"><mesh><vertices>${verts.join('')}</vertices><triangles>${tris.join('')}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>`;
  return zipOf({ '3D/3dmodel.model': model });
}

/** A 3MF project with one closed box and one flat triangle that cannot become a closed solid. */
function mixedProject3mf(): Uint8Array {
  const flat =
    '<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh>';
  const model = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" ${CORE_NS}><resources><object id="1" name="Good" type="model">${meshXml(boxData())}</object><object id="2" name="Flat" type="model">${flat}</object></resources><build><item objectid="1"/><item objectid="2"/></build></model>`;
  return zipOf({ '3D/3dmodel.model': model });
}

/** An OrcaSlicer/Bambu-style project: two plates, sub-model files, filament colors, paint and settings. */
function orcaProject(): Uint8Array {
  const box = boxData();
  const sub1 = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" ${CORE_NS}><resources><object id="1" type="model">${meshXml(box, { 0: 'paint_color="8"' })}</object></resources><build/></model>`;
  const sub2 = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" ${CORE_NS}><resources><object id="2" type="model">${meshXml(box)}</object><object id="5" type="model">${meshXml(box)}</object><object id="6" type="model">${meshXml(box)}</object></resources><build/></model>`;
  const main = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" ${CORE_NS} ${PROD_NS} requiredextensions="p">
 <metadata name="Application">BambuStudio-02.00.00</metadata>
 <resources>
  <object id="2" type="model"><components><component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/></components></object>
  <object id="3" type="model"><components>
   <component p:path="/3D/Objects/object_2.model" objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>
   <component p:path="/3D/Objects/object_2.model" objectid="5" transform="1 0 0 0 1 0 0 0 1 20 0 0"/>
   <component p:path="/3D/Objects/object_2.model" objectid="6" transform="1 0 0 0 1 0 0 0 1 40 0 0"/>
  </components></object>
 </resources>
 <build>
  <item objectid="2" transform="1 0 0 0 1 0 0 0 1 60 60 0" printable="1"/>
  <item objectid="3" transform="1 0 0 0 1 0 0 0 1 320 60 0" printable="1"/>
 </build>
</model>`;
  const modelSettings = `<?xml version="1.0" encoding="UTF-8"?>
<config>
 <object id="2">
  <metadata key="name" value="Painted"/>
  <metadata key="extruder" value="1"/>
  <metadata key="wall_loops" value="1"/>
  <metadata key="sparse_infill_density" value="15%"/>
  <metadata key="sparse_infill_pattern" value="line"/>
  <part id="1" subtype="normal_part"><metadata key="name" value="part A"/></part>
 </object>
 <object id="3">
  <metadata key="name" value="TwoPart"/>
  <metadata key="extruder" value="1"/>
  <part id="2" subtype="normal_part"><metadata key="extruder" value="1"/></part>
  <part id="5" subtype="normal_part"><metadata key="extruder" value="2"/></part>
  <part id="6" subtype="support_blocker"><metadata key="extruder" value="1"/></part>
 </object>
 <plate><metadata key="plater_id" value="1"/><metadata key="plater_name" value="First"/><model_instance><metadata key="object_id" value="2"/><metadata key="instance_id" value="0"/></model_instance></plate>
 <plate><metadata key="plater_id" value="2"/><metadata key="plater_name" value=""/><model_instance><metadata key="object_id" value="3"/><metadata key="instance_id" value="0"/></model_instance></plate>
</config>`;
  const projectSettings = JSON.stringify({
    filament_colour: ['#FF0000', '#00FF00'],
    printable_area: ['0x0', '256x0', '256x256', '0x256'],
    printable_height: '250',
    layer_height: '0.2',
    wall_loops: '2',
    top_shell_layers: '4',
    bottom_shell_layers: '3',
    sparse_infill_density: '20%',
    sparse_infill_pattern: 'grid',
    enable_support: '1',
    brim_width: '5',
  });
  return zipOf({
    '3D/3dmodel.model': main,
    '3D/Objects/object_1.model': sub1,
    '3D/Objects/object_2.model': sub2,
    'Metadata/model_settings.config': modelSettings,
    'Metadata/project_settings.config': projectSettings,
  });
}

/** A PrusaSlicer-style project: commented INI settings, volume extruders and mmu_segmentation. */
function prusaProject(): Uint8Array {
  const box = boxData();
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" ${CORE_NS}>
 <metadata name="Application">PrusaSlicer-2.9.6</metadata>
 <resources>
  <object id="1" name="ps" type="model">${meshXml(box, { 2: 'slic3rpe:mmu_segmentation="8"' })}</object>
  <object id="2" name="hidden" type="model">${meshXml(box)}</object>
 </resources>
 <build>
  <item objectid="1" transform="1 0 0 0 1 0 0 0 1 110 110 0" printable="1"/>
  <item objectid="2" transform="1 0 0 0 1 0 0 0 1 110 110 0" printable="0"/>
 </build>
</model>`;
  const modelConfig = `<?xml version="1.0" encoding="UTF-8"?>
<config>
 <object id="1" instances_count="1">
  <metadata type="object" key="name" value="PSPart"/>
  <volume firstid="0" lastid="11">
   <metadata type="volume" key="volume_type" value="ModelPart"/>
   <metadata type="volume" key="name" value="PSPart"/>
   <metadata type="volume" key="extruder" value="1"/>
   <metadata type="volume" key="perimeters" value="1"/>
   <metadata type="volume" key="fill_density" value="0%"/>
   <metadata type="volume" key="fill_pattern" value="line"/>
  </volume>
 </object>
</config>`;
  const printConfig = `; generated by PrusaSlicer 2.9.6 on 2026-12-22

; extruder_colour = #FF8000;#0000FF
; bed_shape = 0x0,250x0,250x210,0x210
; max_print_height = 210
; layer_height = 0.3
; perimeters = 3
; fill_density = 10%
; support_material = 1
; brim_width = 5
`;
  return zipOf({
    '3D/3dmodel.model': model,
    'Metadata/Slic3r_PE_model.config': modelConfig,
    'Metadata/Slic3r_PE.config': printConfig,
  });
}

// ---------------------------------------------------------------------------
// Paint decoding
// ---------------------------------------------------------------------------

describe('paint string decoding', () => {
  test('reads single extruder states', () => {
    expect(decodePaintState('')).toBe(0);
    expect(decodePaintState('4')).toBe(1);
    expect(decodePaintState('8')).toBe(2);
    expect(decodePaintState('0C')).toBe(3);
    expect(decodePaintState('1C')).toBe(4);
    expect(decodePaintState('2C')).toBe(5);
    // States 17 and up: PrusaSlicer marker 0xE with low/high nibbles, Orca marker 0xF with one nibble.
    expect(decodePaintState('00EC')).toBe(17);
    expect(decodePaintState('0FC')).toBe(18);
  });

  test('reads split triangles and uses the most common color', () => {
    // Split into two sides: first child is state 2 ("8"), second is state 1 ("4").
    expect(decodePaintState('481')).toBe(2);
    // Three children with two state-3 leaves and one state-1 leaf: the most common wins.
    // Nibble stream (read right to left): root split=2 (code 2); children: 0xC+0 (state 3), 0xC+0 (state 3), 4 (state 1).
    expect(decodePaintState('40C0C2')).toBe(3);
  });

  test('rejects damaged or runaway strings', () => {
    expect(decodePaintState('XYZ')).toBe(0);
    expect(decodePaintState('0')).toBe(0);
    expect(decodePaintState('C')).toBe(0); // marker without its extra nibble
    expect(decodePaintState('1'.repeat(500))).toBe(0); // too long
    const deep = '1'.repeat(1000);
    expect(Number.isFinite(decodePaintState(deep))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

describe('plain 3MF parsing', () => {
  test('reads build items, components, transforms and colors', () => {
    const res = parse3mf(plain3mf(), 'plain.3mf');
    expect(res.kind).toBe('model');
    expect(res.source).toBe('3mf');
    expect(res.application).toBe('TestCAD 1.0');
    expect(res.plates).toEqual([{ name: 'Plate 1' }]);
    expect(res.settings).toEqual({});
    expect(res.objects.length).toBe(2);

    const block = res.objects[0];
    expect(block.name).toBe('Block');
    expect(block.color).toBe('#ff0000');
    expect(block.paint.length).toBe(1);
    expect(block.paint[0].color).toBe('#0000ff');
    expect(block.paint[0].positions.length).toBe(9);
    expect(block.positions.length).toBe(12 * 9);
    expect(Array.from(block.positions.slice(0, 9)).map((n) => Math.round(n))).toEqual([10, 20, 30, 20, 30, 30, 20, 20, 30]);
    expect(Array.from(block.paint[0].positions.slice(0, 9)).map((n) => Math.round(n))).toEqual([10, 20, 30, 20, 30, 30, 20, 20, 30]);

    // Component translation (5,0,0) plus build item translation (0,100,0).
    const group = res.objects[1];
    expect(group.name).toBe('Group');
    let minX = Infinity,
      minY = Infinity,
      minZ = Infinity,
      maxX = -Infinity,
      maxY = -Infinity,
      maxZ = -Infinity;
    for (let i = 0; i < group.positions.length; i += 3) {
      const x = group.positions[i],
        y = group.positions[i + 1],
        z = group.positions[i + 2];
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    expect([minX, minY, minZ, maxX, maxY, maxZ].map(Math.round)).toEqual([5, 100, 0, 15, 110, 10]);
  });

  test('scales inch models to millimeters', () => {
    const res = parse3mf(plain3mf('inch'), 'inch.3mf');
    // Build item translation (10, 20, 30) and mesh size 10 are both in inches.
    expect(res.objects[0].positions[0]).toBeCloseTo(10 * 25.4, 3);
    expect(res.objects[0].positions[1]).toBeCloseTo(20 * 25.4, 3);
    expect(res.objects[0].positions[2]).toBeCloseTo(30 * 25.4, 3);
    expect(res.objects[0].positions[3]).toBeCloseTo((10 + 10) * 25.4, 3);
  });

  test('paint and material colors stay on their triangle when the file has an invalid triangle', () => {
    const box = boxData();
    const vs = box.v.map((p) => `<vertex x="${p[0]}" y="${p[1]}" z="${p[2]}"/>`).join('');
    const ts = box.t
      .map((tri, i) => {
        if (i === 1) return `<triangle v1="${tri[0]}" v2="${tri[1]}" v3="99"/>`;
        const extra = i === 2 ? ' pid="10" pindex="1"' : '';
        return `<triangle v1="${tri[0]}" v2="${tri[1]}" v3="${tri[2]}"${extra}/>`;
      })
      .join('');
    const model = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" ${CORE_NS}>
      <resources>
        <basematerials id="10"><base name="red" displaycolor="#FF0000"/><base name="blue" displaycolor="#0000FF"/></basematerials>
        <object id="1" name="Gappy" type="model" pid="10" pindex="0"><mesh><vertices>${vs}</vertices><triangles>${ts}</triangles></mesh></object>
      </resources><build/></model>`;
    const res = parse3mf(zipOf({ '3D/3dmodel.model': model }), 'gappy.3mf');
    const obj = res.objects[0];
    expect(obj.positions.length).toBe(11 * 9);
    expect(obj.color).toBe('#ff0000');
    expect(obj.paint.length).toBe(1);
    expect(obj.paint[0].color).toBe('#0000ff');
    // File triangle 2 is kept triangle 1 after the invalid triangle is removed.
    expect(Array.from(obj.paint[0].positions).map((n) => Math.round(n))).toEqual(
      Array.from(obj.positions.slice(9, 18)).map((n) => Math.round(n)),
    );
  });
});

describe('OrcaSlicer / Bambu Studio project parsing', () => {
  test('keeps plates, names, colors, paint, object settings and print settings', () => {
    const res = parse3mf(orcaProject(), 'job.3mf');
    expect(res.kind).toBe('project');
    expect(res.source).toBe('bambu');
    expect(res.application).toBe('BambuStudio-02.00.00');
    expect(res.plates).toEqual([{ name: 'First' }, { name: 'Plate 2' }]);
    expect(res.objects.length).toBe(2);

    const painted = res.objects[0];
    expect(painted.name).toBe('Painted');
    expect(painted.plate).toBe(0);
    expect(painted.color).toBe('#ff0000');
    expect(painted.paint.length).toBe(1);
    expect(painted.paint[0].color).toBe('#00ff00');
    expect(painted.paint[0].positions.length).toBe(9);
    expect(painted.positions.length).toBe(12 * 9);
    expect(painted.settings).toEqual({ perimeters: 1, infillDensity: 15, infillPattern: 'lines' });
    expect(Array.from(painted.positions.slice(0, 9)).map((n) => Math.round(n))).toEqual([60, 60, 0, 70, 70, 0, 70, 60, 0]);

    // Plate 2 sits one bed width plus a 1/5 gap (256 * 1.2 = 307.2) to the right in the shared scene.
    // The support blocker part (id 6) is left out.
    const twoPart = res.objects[1];
    expect(twoPart.name).toBe('TwoPart');
    expect(twoPart.plate).toBe(1);
    expect(twoPart.color).toBe('#ff0000');
    expect(twoPart.settings).toBeUndefined();
    expect(twoPart.positions.length).toBe(24 * 9);
    expect(twoPart.paint.length).toBe(1);
    expect(twoPart.paint[0].color).toBe('#00ff00');
    expect(twoPart.paint[0].positions.length).toBe(12 * 9);
    const xs = (arr: Float32Array) => {
      let min = Infinity,
        max = -Infinity;
      for (let i = 0; i < arr.length; i += 3) {
        min = Math.min(min, arr[i]);
        max = Math.max(max, arr[i]);
      }
      return [min, max];
    };
    expect(xs(twoPart.positions)[0]).toBeCloseTo(12.8, 3);
    expect(xs(twoPart.positions)[1]).toBeCloseTo(42.8, 3);
    expect(xs(twoPart.paint[0].positions)[0]).toBeCloseTo(32.8, 3);
    expect(xs(twoPart.paint[0].positions)[1]).toBeCloseTo(42.8, 3);

    expect(res.settings.bedX).toBe(256);
    expect(res.settings.bedY).toBe(256);
    expect(res.settings.bedZ).toBe(250);
    expect(res.settings.layerHeight).toBe(0.2);
    expect(res.settings.perimeters).toBe(2);
    expect(res.settings.topLayers).toBe(4);
    expect(res.settings.bottomLayers).toBe(3);
    expect(res.settings.infillDensity).toBe(20);
    expect(res.settings.infillPattern).toBe('grid');
    expect(res.settings.support).toBe(true);
    expect(res.settings.adhesion).toBe('brim');
    expect(res.settings.brimWidth).toBe(5);
    expect(res.settings.engine).toBeUndefined();
  });

  test('reads a MeshSlice-exported OrcaSlicer 3MF back with its settings', () => {
    const box = boxData();
    const stl = trianglesToBinarySTL(boxSoup(box));
    const blocker = trianglesToBinarySTL(boxSoup(boxData(20, 0, 0, 30, 10, 5)));
    const zip = buildPlate3mf({
      engine: 'orca',
      objects: [{ name: 'Custom', stl, settings: { perimeters: 1, infillDensity: 0, infillPattern: 'lines' } }],
      blockers: [blocker],
      settings: { ...DEFAULT_SETTINGS, perimeters: 2, infillDensity: 15, infillPattern: 'grid' },
    });
    const res = parse3mf(new Uint8Array(zip), 'export.3mf');
    expect(res.kind).toBe('project');
    expect(res.source).toBe('orca');
    expect(res.plates).toEqual([{ name: 'Plate 1' }]);
    expect(res.objects.length).toBe(1);
    expect(res.objects[0].name).toBe('Custom');
    expect(res.objects[0].settings).toEqual({ perimeters: 1, infillDensity: 0, infillPattern: 'lines' });
    // Blocker triangles (subtype support_blocker) are not imported.
    expect(res.objects[0].positions.length).toBe(12 * 9);
    expect(res.settings).toEqual({});
  });

  test('a model placed more than once on a plate keeps each instance on its plate', () => {
    const box = boxData();
    const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" ${CORE_NS}>
 <resources><object id="4" name="Dup" type="model">${meshXml(box)}</object></resources>
 <build>
  <item objectid="4" transform="1 0 0 0 1 0 0 0 1 60 60 0"/>
  <item objectid="4" transform="1 0 0 0 1 0 0 0 1 120 60 0"/>
  <item objectid="4" transform="1 0 0 0 1 0 0 0 1 320 60 0"/>
 </build>
</model>`;
    const modelSettings = `<config>
 <object id="4"><metadata key="name" value="Dup"/><part id="4" subtype="normal_part"><metadata key="extruder" value="1"/></part></object>
 <plate><metadata key="plater_id" value="1"/><metadata key="plater_name" value="A"/>
  <model_instance><metadata key="object_id" value="4"/><metadata key="instance_id" value="0"/></model_instance>
  <model_instance><metadata key="object_id" value="4"/><metadata key="instance_id" value="1"/></model_instance>
 </plate>
 <plate><metadata key="plater_id" value="2"/><metadata key="plater_name" value="B"/>
  <model_instance><metadata key="object_id" value="4"/><metadata key="instance_id" value="2"/></model_instance>
 </plate>
</config>`;
    const zip = zipOf({
      '3D/3dmodel.model': model,
      'Metadata/model_settings.config': modelSettings,
      'Metadata/project_settings.config': JSON.stringify({
        printable_area: ['0x0', '256x0', '256x256', '0x256'],
        printable_height: '250',
      }),
    });
    const res = parse3mf(zip, 'dup.3mf');
    expect(res.kind).toBe('project');
    expect(res.plates.map((p) => p.name)).toEqual(['A', 'B']);
    expect(res.objects.length).toBe(3);
    expect(res.objects.map((o) => o.plate)).toEqual([0, 0, 1]);
    const minX = res.objects.map((o) => {
      let m = Infinity;
      for (let i = 0; i < o.positions.length; i += 3) m = Math.min(m, o.positions[i]);
      return Math.round(m * 10) / 10;
    });
    expect(minX).toEqual([60, 120, 12.8]);
  });
});

describe('OrcaSlicer negative and modifier parts', () => {
  test('negative and modifier volumes become separate parts with their role', () => {
    const box = boxData();
    const sub = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" ${CORE_NS}><resources>
 <object id="1" type="model">${meshXml(box)}</object>
 <object id="2" type="model">${meshXml(box)}</object>
 <object id="3" type="model">${meshXml(box)}</object>
</resources><build/></model>`;
    const main = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" ${CORE_NS} ${PROD_NS} requiredextensions="p">
 <metadata name="Application">BambuStudio-02.00.00</metadata>
 <resources>
  <object id="2" type="model"><components>
   <component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 80 80 0"/>
   <component p:path="/3D/Objects/object_1.model" objectid="2" transform="1 0 0 0 1 0 0 0 1 70 80 0"/>
   <component p:path="/3D/Objects/object_1.model" objectid="3" transform="1 0 0 0 1 0 0 0 1 90 80 0"/>
  </components></object>
 </resources>
 <build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 0" printable="1"/></build>
</model>`;
    const modelSettings = `<config>
 <object id="2">
  <metadata key="name" value="RoleTest"/>
  <metadata key="extruder" value="1"/>
  <part id="1" subtype="normal_part"><metadata key="extruder" value="1"/></part>
  <part id="2" subtype="negative_part"><metadata key="extruder" value="1"/></part>
  <part id="3" subtype="modifier_part"><metadata key="extruder" value="1"/><metadata key="sparse_infill_density" value="80%"/></part>
 </object>
</config>`;
    const zip = zipOf({
      '3D/3dmodel.model': main,
      '3D/Objects/object_1.model': sub,
      'Metadata/model_settings.config': modelSettings,
      'Metadata/project_settings.config': JSON.stringify({ printable_area: ['0x0', '256x0', '256x256', '0x256'], printable_height: '250' }),
    });
    const res = parse3mf(zip, 'roles.3mf');
    expect(res.objects.length).toBe(3);
    expect(res.objects.map((o) => o.role)).toEqual(['negative', 'modifier', undefined]);
    expect(res.objects.map((o) => o.name)).toEqual(['RoleTest (negative)', 'RoleTest (modifier)', 'RoleTest']);
    expect(res.objects[1].settings?.infillDensity).toBe(80);
    // All three parts share one host key so import can tie them to the printed model.
    expect(res.objects.every((o) => o.hostKey === res.objects[0].hostKey && !!o.hostKey)).toBe(true);
  });
});

describe('PrusaSlicer project parsing', () => {
  test('keeps names, extruder colors, paint, object settings and print settings', () => {
    const res = parse3mf(prusaProject(), 'ps.3mf');
    expect(res.kind).toBe('project');
    expect(res.source).toBe('prusaslicer');
    expect(res.plates).toEqual([{ name: 'Plate 1' }]);
    expect(res.objects.length).toBe(1);
    const obj = res.objects[0];
    expect(obj.name).toBe('PSPart');
    expect(obj.plate).toBe(0);
    expect(obj.color).toBe('#ff8000');
    expect(obj.paint.length).toBe(1);
    expect(obj.paint[0].color).toBe('#0000ff');
    expect(obj.paint[0].positions.length).toBe(9);
    expect(obj.settings).toEqual({ perimeters: 1, infillDensity: 0, infillPattern: 'lines' });
    expect(Array.from(obj.positions.slice(0, 9)).map((n) => Math.round(n))).toEqual([110, 110, 0, 120, 120, 0, 120, 110, 0]);

    expect(res.settings.bedX).toBe(250);
    expect(res.settings.bedY).toBe(210);
    expect(res.settings.bedZ).toBe(210);
    expect(res.settings.layerHeight).toBe(0.3);
    expect(res.settings.perimeters).toBe(3);
    expect(res.settings.infillDensity).toBe(10);
    expect(res.settings.support).toBe(true);
    expect(res.settings.adhesion).toBe('brim');
    expect(res.settings.brimWidth).toBe(5);
  });
});

describe('damaged 3MF files', () => {
  test('give clear errors', () => {
    expect(() => parse3mf(new Uint8Array(0), 'empty.3mf')).toThrow(/valid 3MF archive/);
    expect(() => parse3mf(new Uint8Array([1, 2, 3, 4, 5]), 'bad.3mf')).toThrow(/valid 3MF archive/);
    // The list at the end of the archive says how large each file gets.
    // The data is long enough that it could unpack to that size.
    const huge = zipOf({ '3D/3dmodel.model': crypto.randomBytes(600_000).toString('latin1') });
    const entry = Buffer.from(huge).indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    new DataView(huge.buffer, huge.byteOffset).setUint32(entry + 24, 2 ** 29 + 1, true);
    expect(() => parse3mf(huge, 'huge.3mf')).toThrow(/too large/);
    expect(() => parse3mf(zipOf({ 'readme.txt': 'hello' }), 'nomodel.3mf')).toThrow(/no 3D model/);
    expect(() => parse3mf(zipOf({ '3D/3dmodel.model': '<model><resources/><build/></model>' }), 'none.3mf')).toThrow(/no models/);
  });
});

// ---------------------------------------------------------------------------
// Store: plain 3MF import, project import, project save with paint
// ---------------------------------------------------------------------------

describe('store 3MF import', () => {
  let confirmResult = true;
  let asked = false;
  const stopAnswers = answerQuestions(() => {
    asked = true;
    return confirmResult;
  });
  afterAll(stopAnswers);

  beforeEach(() => {
    confirmResult = true;
    asked = false;
    Object.defineProperty(globalThis, 'window', {
      value: { api: {} },
      configurable: true,
      writable: true,
    });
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
      otherPlates: [],
      activePlateId: 'plate_test',
      activePlateName: 'Plate 1',
      projectName: 'project',
      measurePoints: [],
      sketchPoints: [],
    });
  });

  afterAll(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  test('plain 3MF adds its objects with colors and paint', async () => {
    const s = () => useStore.getState();
    await s().importFiles([{ name: 'plain.3mf', ext: '3mf', data: plain3mf() }]);
    expect(s().objects.length).toBe(2);
    const block = s().objects[0];
    expect(block.name).toBe('Block');
    expect(block.color).toBe('#ff0000');
    expect(block.paint?.length).toBe(1);
    expect(block.paint![0].color).toBe('#0000ff');
    // The painted triangle is stored in local object coordinates (world triangle minus the object centre).
    expect(Array.from(block.paint![0].positions).map((n) => Math.round(n * 1000) / 1000)).toEqual([-5, -5, 0, 5, 5, 0, 5, -5, 0]);
    // The group is moved to the bed centre and sits on the bed.
    const minZ = Math.min(block.position[2], s().objects[1].position[2]);
    expect(minZ).toBe(0);
    expect(s().dirty).toBe(true);
    expect(s().notice?.kind).toBe('info');
    expect(s().notice?.text).toContain('paint color');
  });

  test('Slice anyway places two open 3MF files apart and slices them', async () => {
    const s = () => useStore.getState();
    s().setSettings({ engine: 'builtin', lineWidth: 0.1, layerHeight: 0.1, firstLayerHeight: 0.1 });
    const a = open3mf('Open A', damagedCylinder());
    const b = open3mf('Open B', damagedCylinder());
    await s().importFiles([
      { name: 'open-a.3mf', ext: '3mf', data: a },
      { name: 'open-b.3mf', ext: '3mf', data: b },
    ]);
    expect(s().objects.length).toBe(0);
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.fix?.kind).toBe('slice-anyway');
    expect(s().notice?.fix?.files?.length).toBe(2);
    await s().applyNoticeFix();
    expect(s().objects.length).toBe(2);
    expect(s().gcode).not.toBeNull();
    expect(s().sliceStats?.extrudedMm ?? 0).toBeGreaterThan(0);
    expect(s().notice?.text ?? '').not.toContain('overlap');
    const boxes = s().objects.map((o) => worldManifold(o).boundingBox());
    const overlap =
      boxes[0].min[0] < boxes[1].max[0] - 1e-6 &&
      boxes[0].max[0] > boxes[1].min[0] + 1e-6 &&
      boxes[0].min[1] < boxes[1].max[1] - 1e-6 &&
      boxes[0].max[1] > boxes[1].min[1] + 1e-6;
    expect(overlap).toBe(false);
  });

  test('Slice anyway keeps a mixed STL and 3MF batch apart and slices both', async () => {
    const s = () => useStore.getState();
    s().setSettings({ engine: 'builtin', lineWidth: 0.1, layerHeight: 0.1, firstLayerHeight: 0.1 });
    const stl = trianglesToBinarySTL(damagedCylinder());
    const mf = open3mf('Open MF', damagedCylinder());
    await s().importFiles([
      { name: 'open.stl', ext: 'stl', data: stl },
      { name: 'open.3mf', ext: '3mf', data: mf },
    ]);
    expect(s().objects.length).toBe(0);
    expect(s().notice?.fix?.files?.length).toBe(2);
    await s().applyNoticeFix();
    expect(s().objects.length).toBe(2);
    expect(s().gcode).not.toBeNull();
    expect(s().sliceStats?.extrudedMm ?? 0).toBeGreaterThan(0);
    expect(s().notice?.text ?? '').not.toContain('overlap');
    const boxes = s().objects.map((o) => worldManifold(o).boundingBox());
    const overlap =
      boxes[0].min[0] < boxes[1].max[0] - 1e-6 &&
      boxes[0].max[0] > boxes[1].min[0] + 1e-6 &&
      boxes[0].min[1] < boxes[1].max[1] - 1e-6 &&
      boxes[0].max[1] > boxes[1].min[1] + 1e-6;
    expect(overlap).toBe(false);
  });

  test('Slice anyway on a 3MF project slices the objects that close and warns about the rest', async () => {
    const s = () => useStore.getState();
    s().setSettings({ engine: 'builtin', lineWidth: 0.1, layerHeight: 0.1, firstLayerHeight: 0.1 });
    await s().import3mfProject({ name: 'mixed.3mf', data: mixedProject3mf() });
    expect(s().objects.length).toBe(1);
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.fix?.kind).toBe('slice-anyway');
    expect(s().notice?.fix?.replaceProject).toBe(true);
    await s().applyNoticeFix();
    expect(s().objects.length).toBe(1);
    expect(s().objects[0].name).toBe('Good');
    expect(s().gcode).not.toBeNull();
    expect(s().sliceStats?.extrudedMm ?? 0).toBeGreaterThan(0);
    expect(s().notice?.kind).toBe('warning');
    expect(s().notice?.text).toContain('Flat');
  });

  test('an inside-out mesh is repaired and keeps its paint', async () => {
    const box = boxData();
    const rev = { v: box.v, t: box.t.map((tri) => [tri[0], tri[2], tri[1]] as [number, number, number]) };
    const vs = rev.v.map((p) => `<vertex x="${p[0]}" y="${p[1]}" z="${p[2]}"/>`).join('');
    const ts = rev.t
      .map((tri, i) => `<triangle v1="${tri[0]}" v2="${tri[1]}" v3="${tri[2]}"${i === 0 ? ' pid="10" pindex="1"' : ''}/>`)
      .join('');
    const model = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" ${CORE_NS}>
      <resources>
        <basematerials id="10"><base name="red" displaycolor="#FF0000"/><base name="blue" displaycolor="#0000FF"/></basematerials>
        <object id="1" name="InsideOut" type="model" pid="10" pindex="0"><mesh><vertices>${vs}</vertices><triangles>${ts}</triangles></mesh></object>
      </resources><build/></model>`;
    const s = () => useStore.getState();
    await s().importFiles([{ name: 'inside.3mf', ext: '3mf', data: zipOf({ '3D/3dmodel.model': model }) }]);
    expect(s().objects.length).toBe(1);
    expect(s().objects[0].paint?.length).toBe(1);
    expect(s().objects[0].paint![0].color).toBe('#0000ff');
    expect(s().objects[0].paint![0].positions.length).toBe(9);
    expect(s().notice?.kind).toBe('info');
    expect(s().notice?.text).toContain('Repaired on import');
    expect(s().notice?.text).toContain('paint color');
  });

  test('a 3MF project added to a plate with models keeps the old work and adds its models', async () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const boxId = s().objects[0].id;
    const before = s().objects.length;
    await s().importFiles([
      { name: 'job.3mf', ext: '3mf', data: orcaProject() },
      { name: 'plain.3mf', ext: '3mf', data: plain3mf() },
    ]);
    // 1 box + 2 models from the project + 2 models from the plain 3MF.
    expect(s().objects.length).toBe(before + 4);
    expect(s().objects.some((o) => o.id === boxId)).toBe(true);
    expect(s().objects.some((o) => o.name === 'Painted')).toBe(true);
    expect(s().objects.some((o) => o.name === 'TwoPart')).toBe(true);
    // The plate settings and the plate itself are unchanged.
    expect(s().settings.bedX).toBe(DEFAULT_SETTINGS.bedX);
    expect(s().settings.layerHeight).toBe(DEFAULT_SETTINGS.layerHeight);
    expect(s().activePlateName).toBe('Plate 1');
    expect(s().otherPlates.length).toBe(0);
    expect(s().notice?.kind).toBe('info');
    expect(s().notice?.text).toContain('models added to the current plate');
  });

  test('a 3MF project imports on its own without asking to discard work', async () => {
    const s = () => useStore.getState();
    confirmResult = false;
    s().addShape('box');
    await s().importFiles([{ name: 'job.3mf', ext: '3mf', data: orcaProject() }]);
    expect(asked).toBe(false);
    expect(s().objects.length).toBe(3);
    expect(s().activePlateName).toBe('Plate 1');
  });

  test('a 3MF project opens its plates, settings, colors and paint', async () => {
    const s = () => useStore.getState();
    s().setSettings({ layerHeight: 0.4 });
    expect(s().dirty).toBe(true);
    await s().import3mfProject({ name: 'job.3mf', data: orcaProject() });
    const st = s();
    expect(st.dirty).toBe(true);
    expect(st.projectName).toBe('job');
    expect(st.activePlateName).toBe('First');
    expect(st.objects.length).toBe(1);
    const painted = st.objects[0];
    expect(painted.name).toBe('Painted');
    expect(painted.color).toBe('#ff0000');
    expect(painted.paint?.length).toBe(1);
    expect(painted.paint![0].color).toBe('#00ff00');
    expect(painted.paint![0].positions.length).toBe(9);
    expect(painted.settings).toEqual({
      perimeters: 1,
      topLayers: 4,
      bottomLayers: 3,
      infillDensity: 15,
      infillPattern: 'lines',
    });
    expect(st.otherPlates.length).toBe(1);
    expect(st.otherPlates[0].name).toBe('Plate 2');
    expect(st.otherPlates[0].objects.length).toBe(1);
    const twoPart = st.otherPlates[0].objects[0];
    expect(twoPart.name).toBe('TwoPart');
    expect(twoPart.paint?.length).toBe(1);
    expect(twoPart.paint![0].color).toBe('#00ff00');
    expect(twoPart.paint![0].positions.length).toBe(12 * 9);
    expect(twoPart.settings).toBeUndefined();
    expect(st.settings.bedX).toBe(256);
    expect(st.settings.layerHeight).toBe(0.2);
    expect(st.settings.support).toBe(true);
    expect(st.notice?.kind).toBe('info');
    expect(st.notice?.text).toContain('Opened 3MF project: job.3mf');
    expect(st.notice?.text).toContain('2 plates');
    expect(st.notice?.text).toContain('paint');
    expect(st.notice?.text).toContain('settings');
    expect(st.past.length).toBe(0);
    expect(st.recovery).toBeNull();
  });

  test('opening a 3MF project does nothing when the user keeps their work', async () => {
    const s = () => useStore.getState();
    s().addShape('box');
    const before = s().objects.length;
    confirmResult = false;
    await s().import3mfProject({ name: 'job.3mf', data: orcaProject() });
    expect(s().objects.length).toBe(before);
    expect(s().activePlateName).toBe('Plate 1');
    expect(s().settings.bedX).toBe(DEFAULT_SETTINGS.bedX);
    expect(s().otherPlates.length).toBe(0);
  });

  test('project save and load keep painted areas on every plate', async () => {
    const s = () => useStore.getState();
    await s().import3mfProject({ name: 'job.3mf', data: orcaProject() });
    const st = s();
    const text = serializeProject(st.objects, st.settings, {
      activePlate: { id: st.activePlateId, name: st.activePlateName },
      otherPlates: st.otherPlates.map((p) => ({ id: p.id, name: p.name, settings: p.settings, objects: p.objects })),
    });
    const loaded = deserializeProject(text);
    expect(loaded.objects[0].paint?.length).toBe(1);
    expect(loaded.objects[0].paint![0].color).toBe('#00ff00');
    expect(loaded.objects[0].paint![0].positions.length).toBe(9);
    expect(Array.from(loaded.objects[0].paint![0].positions).map((n) => Math.round(n))).toEqual(
      Array.from(st.objects[0].paint![0].positions).map((n) => Math.round(n)),
    );
    expect(loaded.otherPlates[0].objects[0].paint?.length).toBe(1);
    expect(loaded.otherPlates[0].objects[0].paint![0].positions.length).toBe(12 * 9);
    expect(loaded.objects[0].settings?.infillPattern).toBe('lines');
  });

  test('moving an object keeps paint; a geometry edit drops it', async () => {
    const s = () => useStore.getState();
    await s().import3mfProject({ name: 'job.3mf', data: orcaProject() });
    const id = s().objects[0].id;
    s().updateTransform(id, { position: [60, 60, 0] });
    expect(s().objects[0].paint?.length).toBe(1);
    s().mirror(id, 0);
    expect(s().objects[0].paint).toBeUndefined();
  });

  test('a damaged 3MF file shows an error and adds nothing', async () => {
    const s = () => useStore.getState();
    await s().importFiles([{ name: 'bad.3mf', ext: '3mf', data: new Uint8Array([1, 2, 3, 4, 5]) }]);
    expect(s().objects.length).toBe(0);
    expect(s().notice?.kind).toBe('error');
    expect(s().notice?.text).toContain('bad.3mf');
    expect(s().notice?.text).toContain('valid 3MF archive');
  });
});
