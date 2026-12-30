// STEP AP214 export as faceted B-rep solids: one planar ADVANCED_FACE per triangle, shared vertices and edges.
// The B-rep is exact for flat faces and keeps curved shapes as planar facets.
import type { Manifold } from 'manifold-3d';
import { manifoldPositions } from './stl';

export interface StepModel {
  name: string;
  manifold: Manifold;
}

const fmt = (v: number) => {
  if (!Number.isFinite(v)) return '0.';
  const s = v.toFixed(6).replace(/0+$/, '');
  return s.endsWith('.') ? s : s.replace(/0+$/, '');
};

interface Ref {
  x: number;
  y: number;
  z: number;
}

/** Write one or more solids as an ISO-10303-21 STEP AP214 file with faceted B-rep solids (mm). */
export function manifoldsToStep(models: StepModel[], now = new Date()): string {
  let next = 1;
  const id = () => `#${next++}`;
  const lines: string[] = [];
  const put = (text: string) => {
    lines.push(text);
    return text.slice(0, text.indexOf('='));
  };
  const point = (p: Ref) => {
    const n = id();
    put(`${n} = CARTESIAN_POINT('',(${fmt(p.x)},${fmt(p.y)},${fmt(p.z)}));`);
    return n;
  };
  const direction = (x: number, y: number, z: number) => {
    const len = Math.hypot(x, y, z) || 1;
    const n = id();
    put(`${n} = DIRECTION('',(${fmt(x / len)},${fmt(y / len)},${fmt(z / len)}));`);
    return n;
  };

  // Header entities.
  const appCtx = id();
  const proto = id();
  const prodCtx = id();
  const prod = id();
  const form = id();
  const pdCtx = id();
  const pd = id();
  const cat = id();
  const lenUnit = id();
  const angUnit = id();
  const solUnit = id();
  const uncert = id();
  const geomCtx = id();
  const name = (models[0]?.name || 'model').replace(/'/g, '');
  const stamp = now.toISOString().replace(/\.\d+Z$/, '');

  put(`${appCtx} = APPLICATION_CONTEXT('core data for automotive mechanical design processes');`);
  put(`${proto} = APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,${appCtx});`);
  put(`${prodCtx} = PRODUCT_CONTEXT('',${appCtx},'mechanical');`);
  put(`${prod} = PRODUCT('${name}','${name}','',(${prodCtx}));`);
  put(`${form} = PRODUCT_DEFINITION_FORMATION('','',${prod});`);
  put(`${pdCtx} = PRODUCT_DEFINITION_CONTEXT('part definition',${appCtx},'design');`);
  put(`${pd} = PRODUCT_DEFINITION('design','',${form},${pdCtx});`);
  put(`${cat} = PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(${prod}));`);
  put(`${lenUnit} = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );`);
  put(`${angUnit} = ( NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.) );`);
  put(`${solUnit} = ( NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT() );`);
  put(`${uncert} = UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-06),${lenUnit},'distance_accuracy_value','confusion accuracy');`);
  put(
    `${geomCtx} = ( GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${uncert})) ` +
      `GLOBAL_UNIT_ASSIGNED_CONTEXT((${lenUnit},${angUnit},${solUnit})) REPRESENTATION_CONTEXT('Context #1','3D Context with UNIT and UNCERTAINTY') );`,
  );

  const shells: string[] = [];
  for (let mi = 0; mi < models.length; mi++) {
    const model = models[mi];
    const { positions, indices } = manifoldPositions(model.manifold);
    // Map vertices to unique ids; the mesh is already indexed and welded.
    const vCount = positions.length / 3;
    const vIds: string[] = new Array(vCount);
    const pIds: string[] = new Array(vCount);
    for (let i = 0; i < vCount; i++) {
      const p: Ref = { x: positions[i * 3], y: positions[i * 3 + 1], z: positions[i * 3 + 2] };
      pIds[i] = point(p);
      const vp = id();
      put(`${vp} = VERTEX_POINT('',${pIds[i]});`);
      vIds[i] = vp;
    }
    const edgeIds = new Map<string, string>();
    const edgeLine = (a: number, b: number): string => {
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      const key = `${lo}:${hi}`;
      const found = edgeIds.get(key);
      if (found) return found;
      const pa: Ref = { x: positions[lo * 3], y: positions[lo * 3 + 1], z: positions[lo * 3 + 2] };
      const pb: Ref = { x: positions[hi * 3], y: positions[hi * 3 + 1], z: positions[hi * 3 + 2] };
      const dir = direction(pb.x - pa.x, pb.y - pa.y, pb.z - pa.z);
      const vec = id();
      put(`${vec} = VECTOR('',${dir},1.);`);
      const line = id();
      put(`${line} = LINE('',${pIds[lo]},${vec});`);
      const ec = id();
      put(`${ec} = EDGE_CURVE('',${vIds[lo]},${vIds[hi]},${line},.T.);`);
      edgeIds.set(key, ec);
      return ec;
    };
    const faceIds: string[] = [];
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const tri = [indices[i], indices[i + 1], indices[i + 2]];
      const a = tri[0];
      const b = tri[1];
      const c = tri[2];
      if (a === b || b === c || a === c) continue;
      const pa: Ref = { x: positions[a * 3], y: positions[a * 3 + 1], z: positions[a * 3 + 2] };
      const pb: Ref = { x: positions[b * 3], y: positions[b * 3 + 1], z: positions[b * 3 + 2] };
      const pc: Ref = { x: positions[c * 3], y: positions[c * 3 + 1], z: positions[c * 3 + 2] };
      const ux = pb.x - pa.x,
        uy = pb.y - pa.y,
        uz = pb.z - pa.z;
      const vx = pc.x - pa.x,
        vy = pc.y - pa.y,
        vz = pc.z - pa.z;
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const nlen = Math.hypot(nx, ny, nz);
      if (nlen < 1e-12) continue;
      nx /= nlen;
      ny /= nlen;
      nz /= nlen;
      const axis = direction(nx, ny, nz);
      const refX = Math.abs(nx) < 0.9 ? 1 : 0;
      const refY = Math.abs(nx) < 0.9 ? 0 : 1;
      const ref = direction(refX, refY, 0);
      const placement = id();
      put(`${placement} = AXIS2_PLACEMENT_3D('',${pIds[a]},${axis},${ref});`);
      const plane = id();
      put(`${plane} = PLANE('',${placement});`);
      const oe: string[] = [];
      const pairs: [number, number][] = [
        [a, b],
        [b, c],
        [c, a],
      ];
      for (const [p, q] of pairs) {
        const ec = edgeLine(p, q);
        const oriented = id();
        put(`${oriented} = ORIENTED_EDGE('',*,*,${ec},.${p < q ? 'T' : 'F'}.);`);
        oe.push(oriented);
      }
      const loop = id();
      put(`${loop} = EDGE_LOOP('',(${oe.join(',')}));`);
      const bound = id();
      put(`${bound} = FACE_OUTER_BOUND('',${loop},.T.);`);
      const face = id();
      put(`${face} = ADVANCED_FACE('',(${bound}),${plane},.T.);`);
      faceIds.push(face);
    }
    const shell = id();
    put(`${shell} = CLOSED_SHELL('',(${faceIds.join(',')}));`);
    if (faceIds.length === 0) throw new Error('The model has no faces to export.');
    const brep = id();
    put(`${brep} = MANIFOLD_SOLID_BREP('${name}${models.length > 1 ? `_${mi + 1}` : ''}',${shell});`);
    shells.push(brep);
  }

  const origin = id();
  const originPoint = point({ x: 0, y: 0, z: 0 });
  const zAxis = direction(0, 0, 1);
  const xAxis = direction(1, 0, 0);
  put(`${origin} = AXIS2_PLACEMENT_3D('',${originPoint},${zAxis},${xAxis});`);
  const shapeRep = id();
  put(`${shapeRep} = ADVANCED_BREP_SHAPE_REPRESENTATION('${name}',(${shells.join(',')},${origin}),${geomCtx});`);
  const pds = id();
  put(`${pds} = PRODUCT_DEFINITION_SHAPE('','',${pd});`);
  const sdr = id();
  put(`${sdr} = SHAPE_DEFINITION_REPRESENTATION(${pds},${shapeRep});`);

  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('MeshSlice faceted B-rep solid'),'2;1');",
    `FILE_NAME('${name}.step','${stamp}',(''),(''),'MeshSlice','MeshSlice','');`,
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));",
    'ENDSEC;',
    'DATA;',
    ...lines,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
}
