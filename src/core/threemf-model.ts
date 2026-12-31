// Read the XML and geometry of a 3MF file: model units, resources, colors, transforms and triangle flattening.
const UNIT_MM: Record<string, number> = {
  micron: 0.001,
  millimeter: 1,
  centimeter: 10,
  inch: 25.4,
  foot: 304.8,
  meter: 1000,
};

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

export type AttrMap = Record<string, string>;
/** 3MF affine transform: 12 numbers, m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32. */
export type Affine = [number, number, number, number, number, number, number, number, number, number, number, number];

export const IDENTITY: Affine = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

function decodeXml(s: string): string {
  if (!s.includes('&')) return s;
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

export function parseAttrs(text: string): AttrMap {
  const out: AttrMap = {};
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out[m[1]] = decodeXml(m[2] ?? m[3] ?? '');
  return out;
}

/** Attribute lookup by plain name or by a namespaced name (for example p:path). */
function attr(a: AttrMap, name: string): string | undefined {
  if (a[name] !== undefined) return a[name];
  for (const k of Object.keys(a)) {
    const i = k.indexOf(':');
    if (i >= 0 && k.slice(i + 1) === name) return a[k];
  }
  return undefined;
}

export function localName(name: string): string {
  const i = name.indexOf(':');
  return i >= 0 ? name.slice(i + 1) : name;
}

function parseTransform(str: string | undefined): Affine {
  if (!str) return IDENTITY;
  const nums = str
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (nums.length < 12 || !nums.slice(0, 12).every(Number.isFinite)) return IDENTITY;
  return nums.slice(0, 12) as Affine;
}

/** Build the transform "a then b" (apply b first, then a). */
function compose(a: Affine, b: Affine): Affine {
  const A = [
    [a[0], a[3], a[6], a[9]],
    [a[1], a[4], a[7], a[10]],
    [a[2], a[5], a[8], a[11]],
    [0, 0, 0, 1],
  ];
  const B = [
    [b[0], b[3], b[6], b[9]],
    [b[1], b[4], b[7], b[10]],
    [b[2], b[5], b[8], b[11]],
    [0, 0, 0, 1],
  ];
  const R = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 1],
  ];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += A[r][k] * B[k][c];
      R[r][c] = s;
    }
  }
  return [R[0][0], R[1][0], R[2][0], R[0][1], R[1][1], R[2][1], R[0][2], R[1][2], R[2][2], R[0][3], R[1][3], R[2][3]];
}

function applyPoint(a: Affine, x: number, y: number, z: number, out: [number, number, number]): void {
  out[0] = a[0] * x + a[3] * y + a[6] * z + a[9];
  out[1] = a[1] * x + a[4] * y + a[7] * z + a[10];
  out[2] = a[2] * x + a[5] * y + a[8] * z + a[11];
}

/** "#RRGGBBAA", "#RRGGBB" or "RRGGBB" to "#rrggbb". Alpha is dropped. */
export function normalizeColor(raw: string | undefined | null): string | null {
  if (!raw) return null;
  let s = raw.trim();
  if (!s) return null;
  if (!s.startsWith('#')) s = `#${s}`;
  const hex = s.slice(1);
  if (/^[0-9a-fA-F]{8}$/.test(hex)) return `#${hex.slice(0, 6).toLowerCase()}`;
  if (/^[0-9a-fA-F]{6}$/.test(hex)) return `#${hex.toLowerCase()}`;
  if (/^[0-9a-fA-F]{3}$/.test(hex)) {
    return `#${hex
      .split('')
      .map((c) => c + c)
      .join('')
      .toLowerCase()}`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Model XML (the large file: scan with regular expressions, not a DOM)
// ---------------------------------------------------------------------------

interface RawMeshDef {
  vertices: Float32Array;
  tris: Uint32Array;
  /** Original file triangle index of each kept triangle (invalid triangles are left out). */
  triIds: Uint32Array;
  /** Raw paint strings, by original triangle index. */
  paint?: Map<number, string>;
  /** Raw support paint strings, by original triangle index. */
  support?: Map<number, string>;
  /** Material color by original triangle index (null = object color). */
  colors?: (string | null)[];
  color: string | null;
}

export interface RawObjectDef {
  id: string;
  name: string;
  type: string;
  mesh?: RawMeshDef;
  components?: { objectid: string; path?: string; transform?: Affine }[];
}

export interface RawModel {
  filePath: string;
  unitScale: number;
  objects: Map<string, RawObjectDef>;
  items: { objectid: string; path?: string; transform?: Affine }[];
  application: string;
}

const TAG_ATTRS = `((?:[^>"']|"[^"]*"|'[^']*')*?)`;

/** Every block with the given tag name (namespace prefix allowed). Self-closing tags give an empty inner text. */
function blocks(xml: string, tag: string): { attrs: AttrMap; inner: string }[] {
  const re = new RegExp(`<((?:[A-Za-z0-9_]+:)?${tag})\\b${TAG_ATTRS}(?:\\/>|>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_]+:)?${tag}\\s*>)`, 'g');
  const out: { attrs: AttrMap; inner: string }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) out.push({ attrs: parseAttrs(m[2]), inner: m[3] ?? '' });
  return out;
}

function firstBlock(xml: string, tag: string): { attrs: AttrMap; inner: string } | null {
  return blocks(xml, tag)[0] ?? null;
}

export function parseModelXml(filePath: string, xml: string): RawModel {
  const modelHead = new RegExp(`<(?:[A-Za-z0-9_]+:)?model\\b${TAG_ATTRS}>`).exec(xml);
  const modelAttrs = modelHead ? parseAttrs(modelHead[1]) : {};
  const unitScale = UNIT_MM[(modelAttrs.unit ?? 'millimeter').trim().toLowerCase()] ?? 1;
  const appMatch = /<metadata\s+name="Application"\s*>([^<]*)<\/metadata>/i.exec(xml);
  const application = appMatch ? decodeXml(appMatch[1].trim()) : '';

  const res = firstBlock(xml, 'resources')?.inner ?? '';
  const colorGroups = new Map<string, string[]>();
  for (const b of blocks(res, 'basematerials')) {
    const id = b.attrs.id;
    if (!id) continue;
    const colors = blocks(b.inner, 'base')
      .map((x) => normalizeColor(x.attrs.displaycolor))
      .filter((c): c is string => !!c);
    if (colors.length) colorGroups.set(id, colors);
  }
  for (const b of blocks(res, 'colorgroup')) {
    const id = b.attrs.id;
    if (!id) continue;
    const colors = blocks(b.inner, 'color')
      .map((x) => normalizeColor(x.attrs.color))
      .filter((c): c is string => !!c);
    if (colors.length) colorGroups.set(id, colors);
  }
  const resolveColor = (pid: string | undefined, pindex: string | undefined): string | null => {
    if (!pid || pindex === undefined) return null;
    const group = colorGroups.get(pid);
    const idx = Number(pindex);
    if (!group || !Number.isInteger(idx) || idx < 0 || idx >= group.length) return null;
    return group[idx];
  };

  const objects = new Map<string, RawObjectDef>();
  for (const b of blocks(res, 'object')) {
    const id = b.attrs.id;
    if (!id) continue;
    const def: RawObjectDef = { id, name: b.attrs.name ?? '', type: b.attrs.type ?? 'model' };
    const objColor = resolveColor(b.attrs.pid, b.attrs.pindex);

    const meshBlock = firstBlock(b.inner, 'mesh');
    if (meshBlock) {
      const vSec = firstBlock(meshBlock.inner, 'vertices')?.inner ?? '';
      const verts: number[] = [];
      for (const vm of vSec.matchAll(new RegExp(`<vertex\\b${TAG_ATTRS}\\/?>`, 'g'))) {
        const a = parseAttrs(vm[1]);
        const x = Number(a.x);
        const y = Number(a.y);
        const z = Number(a.z);
        verts.push(Number.isFinite(x) ? x : 0, Number.isFinite(y) ? y : 0, Number.isFinite(z) ? z : 0);
      }
      const vertices = Float32Array.from(verts);
      const vcount = vertices.length / 3;
      const tSec = firstBlock(meshBlock.inner, 'triangles')?.inner ?? '';
      const tris: number[] = [];
      const triIds: number[] = [];
      let paint: Map<number, string> | undefined;
      let support: Map<number, string> | undefined;
      let colors: (string | null)[] | undefined;
      let triIndex = 0;
      for (const tm of tSec.matchAll(new RegExp(`<triangle\\b${TAG_ATTRS}\\/?>`, 'g'))) {
        const a = parseAttrs(tm[1]);
        const v1 = Number(a.v1);
        const v2 = Number(a.v2);
        const v3 = Number(a.v3);
        const valid = [v1, v2, v3].every((v) => Number.isInteger(v) && v >= 0 && v < vcount);
        if (valid) {
          tris.push(v1, v2, v3);
          triIds.push(triIndex);
          const p = attr(a, 'paint_color') ?? attr(a, 'mmu_segmentation');
          if (p) {
            if (!paint) paint = new Map();
            paint.set(triIndex, p);
          }
          // Support paint: Bambu/Orca `paint_supports`, PrusaSlicer `slic3rpe:custom_supports`.
          const s = attr(a, 'paint_supports') ?? attr(a, 'custom_supports');
          if (s) {
            if (!support) support = new Map();
            support.set(triIndex, s);
          }
          if (objColor || a.pid !== undefined) {
            if (!colors) colors = [];
            colors[triIndex] = resolveColor(a.pid ?? b.attrs.pid, a.pindex ?? b.attrs.pindex) ?? objColor;
          }
        }
        triIndex++;
      }
      def.mesh = {
        vertices,
        tris: Uint32Array.from(tris),
        triIds: Uint32Array.from(triIds),
        ...(paint ? { paint } : {}),
        ...(support ? { support } : {}),
        ...(colors ? { colors } : {}),
        color: objColor,
      };
    }

    const comps = firstBlock(b.inner, 'components');
    if (comps) {
      const list: { objectid: string; path?: string; transform?: Affine }[] = [];
      for (const c of blocks(comps.inner, 'component')) {
        const objectid = c.attrs.objectid;
        if (!objectid) continue;
        const path = attr(c.attrs, 'path');
        list.push({
          objectid,
          ...(path ? { path } : {}),
          ...(c.attrs.transform ? { transform: parseTransform(c.attrs.transform) } : {}),
        });
      }
      if (list.length) def.components = list;
    }
    objects.set(id, def);
  }

  const buildBlock = firstBlock(xml, 'build');
  const items: RawModel['items'] = [];
  if (buildBlock) {
    for (const b of blocks(buildBlock.inner, 'item')) {
      const objectid = b.attrs.objectid;
      if (!objectid) continue;
      if (b.attrs.printable === '0') continue;
      const path = attr(b.attrs, 'path');
      items.push({
        objectid,
        ...(path ? { path } : {}),
        ...(b.attrs.transform ? { transform: parseTransform(b.attrs.transform) } : {}),
      });
    }
  }
  return { filePath, unitScale, objects, items, application };
}

export interface FlatTriangles {
  coords: number[];
  srcTri: number[];
  part: string[];
  paint: (string | undefined)[];
  support: (string | undefined)[];
  color: (string | null)[];
}

function addMesh(file: RawModel, object: RawObjectDef, xf: Affine, out: FlatTriangles): void {
  const mesh = object.mesh;
  if (!mesh) return;
  const v = mesh.vertices;
  // Coordinates and transform translations are both in the model unit.
  const scale = file.unitScale;
  const p: [number, number, number] = [0, 0, 0];
  for (let t = 0; t + 2 < mesh.tris.length; t += 3) {
    // Paint, material colors and PrusaSlicer volume ranges use the triangle index in the file.
    const origTri = mesh.triIds[t / 3] ?? t / 3;
    for (let k = 0; k < 3; k++) {
      const vi = mesh.tris[t + k] * 3;
      applyPoint(xf, v[vi], v[vi + 1], v[vi + 2], p);
      out.coords.push(p[0] * scale, p[1] * scale, p[2] * scale);
    }
    out.srcTri.push(origTri);
    out.part.push(object.id);
    out.paint.push(mesh.paint?.get(origTri));
    out.support.push(mesh.support?.get(origTri));
    out.color.push(mesh.colors ? (mesh.colors[origTri] ?? mesh.color) : mesh.color);
  }
}

export function flattenItem(
  main: RawModel,
  item: { objectid: string; path?: string; transform?: Affine },
  load: (path: string) => RawModel | null,
  out: FlatTriangles,
): RawObjectDef | null {
  const file = item.path ? (load(item.path) ?? main) : main;
  const top = file.objects.get(item.objectid);
  if (!top) return null;
  const base = item.transform ?? IDENTITY;
  const visit = (f: RawModel, object: RawObjectDef, xf: Affine, depth: number): void => {
    if (depth > 8) return;
    if (object.mesh) {
      addMesh(f, object, xf, out);
      return;
    }
    for (const c of object.components ?? []) {
      const childFile = c.path ? load(c.path) : f;
      if (!childFile) continue;
      const child = childFile.objects.get(c.objectid);
      if (!child) continue;
      visit(childFile, child, compose(xf, c.transform ?? IDENTITY), depth + 1);
    }
  };
  visit(file, top, base, 0);
  return top;
}
