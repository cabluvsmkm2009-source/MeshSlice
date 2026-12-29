// Pack sliced G-code as the .gcode.3mf file that Bambu Lab printers and Bambu Connect read.
// The layout follows the files OrcaSlicer 2.5.4 exports for one plate.
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { gcodeFilaments } from '../src/core/machineMatch';
import { buildZip, crc32 } from './zip';

/** Plain picture for the printer screen: the format wants a thumbnail. */
function thumbnail(size: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head[8] = 8;
  head[9] = 2;
  const rows = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const inside = Math.abs(x - size / 2) < size / 4 && Math.abs(y - size / 2) < size / 4;
      rows.set(inside ? [238, 170, 60] : [38, 44, 56], y * (size * 3 + 1) + 1 + x * 3);
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const xml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

/** One value of a setting that has an entry per filament. */
function perFilament(gcode: string, key: string, index: number, separator: string): string {
  const m = new RegExp(`^;[ \\t]*${key}[ \\t]*=[ \\t]*(.*)$`, 'm').exec(gcode);
  if (!m) return '';
  const list = m[1].split(separator).map((x) => x.trim().replace(/^"|"$/g, ''));
  return list[index] ?? '';
}

function seconds(gcode: string): number {
  const m = /total estimated time:\s*(?:(\d+)d)?\s*(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+)s)?/.exec(gcode);
  if (!m) return 0;
  const [d, h, min, s] = m.slice(1).map((x) => Number(x ?? 0));
  return d * 86400 + h * 3600 + min * 60 + s;
}

export function buildGcode3mf(title: string, gcode: string): Buffer {
  const code = Buffer.from(gcode, 'utf8');
  const md5 = createHash('md5').update(code).digest('hex').toUpperCase();
  const nozzle = perFilament(gcode, 'nozzle_diameter', 0, ',') || '0.4';
  const used = gcodeFilaments(gcode);
  let weight = 0;
  const filaments = used.map((id) => {
    const grams = Number(perFilament(gcode, 'filament used \\[g\\]', id - 1, ',')) || 0;
    const meters = (Number(perFilament(gcode, 'filament used \\[mm\\]', id - 1, ',')) || 0) / 1000;
    weight += grams;
    const type = perFilament(gcode, 'filament_type', id - 1, ';') || 'PLA';
    const color = perFilament(gcode, 'filament_colour', id - 1, ';') || '#FFFFFF';
    return `    <filament id="${id}" type="${xml(type)}" color="${xml(color)}" used_m="${meters.toFixed(2)}" used_g="${grams.toFixed(2)}"/>`;
  });
  const head = '<?xml version="1.0" encoding="UTF-8"?>\n';
  const rel = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const text: Record<string, string> = {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
 <Default Extension="png" ContentType="image/png"/>
 <Default Extension="gcode" ContentType="text/x.gcode"/>
</Types>
`,
    '_rels/.rels': `${head}<Relationships xmlns="${rel}">
 <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
 <Relationship Target="/Metadata/plate_1.png" Id="rel-2" Type="${rel}/metadata/thumbnail"/>
 <Relationship Target="/Metadata/plate_1.png" Id="rel-4" Type="http://schemas.bambulab.com/package/2021/cover-thumbnail-middle"/>
 <Relationship Target="/Metadata/plate_1_small.png" Id="rel-5" Type="http://schemas.bambulab.com/package/2021/cover-thumbnail-small"/>
</Relationships>
`,
    '3D/3dmodel.model': `${head}<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <metadata name="Application">MeshSlice Studio</metadata>
 <metadata name="Title">${xml(title)}</metadata>
 <resources>
 </resources>
 <build/>
</model>
`,
    'Metadata/model_settings.config': `${head}<config>
  <plate>
    <metadata key="plater_id" value="1"/>
    <metadata key="plater_name" value="${xml(title)}"/>
    <metadata key="locked" value="false"/>
    <metadata key="gcode_file" value="Metadata/plate_1.gcode"/>
    <metadata key="thumbnail_file" value="Metadata/plate_1.png"/>
  </plate>
</config>
`,
    'Metadata/_rels/model_settings.config.rels': `${head}<Relationships xmlns="${rel}">
 <Relationship Target="/Metadata/plate_1.gcode" Id="rel-1" Type="http://schemas.bambulab.com/package/2021/gcode"/>
</Relationships>
`,
    'Metadata/slice_info.config': `${head}<config>
  <header>
    <header_item key="X-BBL-Client-Type" value="slicer"/>
    <header_item key="X-BBL-Client-Version" value=""/>
  </header>
  <plate>
    <metadata key="index" value="1"/>
    <metadata key="printer_model_id" value=""/>
    <metadata key="nozzle_diameters" value="${xml(nozzle)}"/>
    <metadata key="prediction" value="${seconds(gcode.slice(0, 4000))}"/>
    <metadata key="weight" value="${weight.toFixed(2)}"/>
    <metadata key="outside" value="false"/>
${filaments.join('\n')}
  </plate>
</config>
`,
    'Metadata/plate_1.gcode.md5': md5,
  };
  return buildZip([
    ...Object.entries(text).map(([name, body]) => ({ name, data: Buffer.from(body, 'utf8') })),
    { name: 'Metadata/plate_1.png', data: thumbnail(128) },
    { name: 'Metadata/plate_1_small.png', data: thumbnail(64) },
    { name: 'Metadata/plate_1.gcode', data: code },
  ]);
}
