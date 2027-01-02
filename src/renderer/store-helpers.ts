// Pure helpers of the store: export picking, recovery of imported objects, direct-edit features.
import type { Manifold } from 'manifold-3d';
import { chamferEdges, extrudeFace, replaceFaceManifold, roundEdges, roundEdgesVariable } from '../core/direct';
import { holeManifold } from '../core/cad';
import { safeExportBaseName } from '../core/exporters';
import type { ThreeMfObject } from '../core/threemf';
import type { PrintSettings, Vec3 } from '../core/types';
import { objectFromWorld, worldManifold } from './scene';
import { SIM_OFF, type AppState, type DirectFeature, type SceneObject } from './store-types';

/** Clears toolpaths when the plate or the settings change, so old output cannot be shown or exported. */
export function staleSlice(st: AppState): Partial<AppState> {
  const hasResin = !!st.resinJob;
  // Any plate change can alter a model, so an older mesh check no longer describes it.
  const clearRepair = st.repairStatus ? { repairStatus: null } : {};
  if (!st.preview && !st.gcode && !st.sliceStats && !hasResin) return clearRepair;
  return {
    preview: null,
    previewLayer: 0,
    ...SIM_OFF,
    gcode: null,
    resinJob: null,
    sliceStats: null,
    sliceSource: null,
    sliceWarnings: [],
    mode: st.mode === 'preview' ? 'model' : st.mode,
    ...clearRepair,
  };
}

/**
 * Models for an export. Hidden models and support blockers stay out.
 * With a selection, only the selected models go in. A selection with no visible model is an error, not "all".
 */
export function pickExportModels(
  st: Pick<AppState, 'objects' | 'selectedIds'>,
  requireSelection: boolean,
): { list: SceneObject[]; chosen: SceneObject[]; error?: string } {
  const models = st.objects.filter((o) => !o.blocker && !o.negative && !o.modifier && o.visible);
  const anySelected = st.objects.some((o) => st.selectedIds.includes(o.id));
  if (requireSelection || anySelected) {
    const chosen = models.filter((o) => st.selectedIds.includes(o.id));
    if (chosen.length === 0) {
      return {
        list: [],
        chosen: [],
        error: requireSelection
          ? 'Select one or more visible models first.'
          : 'The selection has no visible model to export. Clear the selection to export all models.',
      };
    }
    return { list: chosen, chosen };
  }
  if (models.length === 0) {
    const hidden = st.objects.some((o) => !o.blocker && !o.negative && !o.modifier && !o.visible);
    return {
      list: [],
      chosen: [],
      error: hidden ? 'The models on this plate are hidden. Show a model first.' : 'There is nothing to export.',
    };
  }
  return { list: models, chosen: [] };
}

/** Place the printed objects of a plate in rows with a margin, starting at the near corner. Negative and modifier parts follow their host. */
export function layOutObjects(
  objects: SceneObject[],
  settings: Pick<PrintSettings, 'bedX' | 'bedY'>,
): { objects: SceneObject[]; overflow: boolean } {
  const margin = 8;
  const gap = 8;
  const { bedX, bedY } = settings;
  let cursorX = margin;
  let cursorY = margin;
  let rowDepth = 0;
  let overflow = false;
  const hostDelta = new Map<string, Vec3>();
  const laid = objects.map((o) => {
    // Negative and modifier parts stay with their host; they do not take a layout slot.
    if (o.negative || o.modifier) return o;
    const world = worldManifold(o);
    const bb = world.boundingBox();
    const w = bb.max[0] - bb.min[0];
    const d = bb.max[1] - bb.min[1];
    if (cursorX + w > bedX - margin + 1e-6 && cursorX > margin) {
      cursorX = margin;
      cursorY += rowDepth + gap;
      rowDepth = 0;
    }
    if (cursorX + w > bedX - margin + 1e-6 || cursorY + d > bedY - margin + 1e-6) overflow = true;
    const dx = cursorX - bb.min[0];
    const dy = cursorY - bb.min[1];
    const dz = -bb.min[2];
    cursorX += w + gap;
    rowDepth = Math.max(rowDepth, d);
    hostDelta.set(o.id, [dx, dy, dz]);
    return {
      ...moveFeatureOrigin(o, dx, dy, dz),
      position: [o.position[0] + dx, o.position[1] + dy, o.position[2] + dz] as Vec3,
    };
  });
  const next = laid.map((o) => {
    if (!o.negative && !o.modifier) return o;
    const d = o.hostId ? hostDelta.get(o.hostId) : undefined;
    if (!d) return o;
    return { ...o, position: [o.position[0] + d[0], o.position[1] + d[1], o.position[2] + d[2]] as Vec3 };
  });
  return { objects: next, overflow };
}

/** Short text that says what mesh repair did. Empty when the mesh needed no repair. */
export function repairSummary(solid: {
  repaired: boolean;
  holesFilled: number;
  flippedTriangles: number;
  removedTriangles: number;
  selfIntersections?: number;
  rebuiltDetail?: number;
  joinedShells?: number;
}): string {
  if (!solid.repaired) return '';
  if (solid.rebuiltDetail) return `surface built again, details smaller than ${solid.rebuiltDetail.toFixed(1)} mm are lost`;
  const parts: string[] = [];
  if ((solid.joinedShells ?? 0) > 1) parts.push(`${solid.joinedShells} touching pieces joined`);
  if ((solid.selfIntersections ?? 0) > 0) parts.push('self-intersections removed');
  if (solid.holesFilled > 0) parts.push(`${solid.holesFilled} hole${solid.holesFilled === 1 ? '' : 's'} filled`);
  if (solid.flippedTriangles > 0) parts.push('surface direction fixed');
  if (solid.removedTriangles > 0) parts.push(`${solid.removedTriangles} bad triangle${solid.removedTriangles === 1 ? '' : 's'} removed`);
  return parts.join(', ') || 'mesh repaired';
}

/** Lines for the Repair panel that say what a repair changed. Empty when nothing changed. */
export function repairFixLines(solid: {
  repaired: boolean;
  holesFilled: number;
  flippedTriangles: number;
  removedTriangles: number;
  selfIntersections?: number;
  rebuiltDetail?: number;
  joinedShells?: number;
}): string[] {
  if (solid.rebuiltDetail) return [`Surface built again — details below ${solid.rebuiltDetail.toFixed(1)} mm are lost`];
  const lines: string[] = [];
  if ((solid.joinedShells ?? 0) > 1) lines.push(`Touching pieces joined: ${solid.joinedShells}`);
  if (solid.holesFilled > 0) lines.push(`Holes filled: ${solid.holesFilled}`);
  if (solid.flippedTriangles > 0) lines.push(`Face directions fixed: ${solid.flippedTriangles}`);
  if (solid.removedTriangles > 0) lines.push(`Bad triangles removed: ${solid.removedTriangles}`);
  if ((solid.selfIntersections ?? 0) > 0) lines.push(`Self-intersections removed: ${solid.selfIntersections}`);
  if (solid.repaired && lines.length === 0) lines.push('Mesh cleaned');
  return lines;
}

/** Build a scene object from an imported 3MF object. Paint triangles move with the geometry. */
export function sceneObjectFrom3mf(o: ThreeMfObject, solid: { manifold: Manifold }, id: string): SceneObject {
  const bb = solid.manifold.boundingBox();
  const cx = (bb.min[0] + bb.max[0]) / 2;
  const cy = (bb.min[1] + bb.max[1]) / 2;
  const minZ = bb.min[2];
  const obj: SceneObject = objectFromWorld(o.name || 'Object', solid.manifold, o.color, id);
  if (o.paint.length) {
    const paint = o.paint
      .map((g) => {
        const positions = new Float32Array(g.positions.length);
        for (let i = 0; i < g.positions.length; i += 3) {
          positions[i] = g.positions[i] - cx;
          positions[i + 1] = g.positions[i + 1] - cy;
          positions[i + 2] = g.positions[i + 2] - minZ;
        }
        return { color: g.color, positions };
      })
      .filter((g) => g.positions.length > 0);
    if (paint.length) obj.paint = paint;
  }
  if (o.supportPaint.length) {
    const supportPaint = o.supportPaint
      .map((g) => {
        const positions = new Float32Array(g.positions.length);
        for (let i = 0; i < g.positions.length; i += 3) {
          positions[i] = g.positions[i] - cx;
          positions[i + 1] = g.positions[i + 1] - cy;
          positions[i + 2] = g.positions[i + 2] - minZ;
        }
        return { mode: g.mode, positions };
      })
      .filter((g) => g.positions.length > 0);
    if (supportPaint.length) obj.supportPaint = supportPaint;
  }
  if (o.role === 'negative') obj.negative = true;
  else if (o.role === 'modifier') obj.modifier = true;
  return obj;
}

/** Adaptive layers cannot be thinner than the layer height: keep the minimum at or below it. */
export function withLayerClamp(s: PrintSettings): PrintSettings {
  return s.minLayerHeight > s.layerHeight ? { ...s, minLayerHeight: Math.max(0.02, s.layerHeight) } : s;
}

/** File name for a one-file export: the model name when one model is chosen, else "plate". */
export function exportName(chosen: SceneObject[], ext: string): string {
  return chosen.length === 1 ? `${safeExportBaseName(chosen[0].name)}.${ext}` : `plate.${ext}`;
}

/** Clear text from an error that came through Electron IPC (drops the "Error invoking remote method ..." prefix). */
export function ipcMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const m = raw.match(/Error invoking remote method '[^']+': (?:Error: )?([\s\S]*)$/);
  return (m ? m[1] : raw).trim();
}

/** Reflect a point across a plane through c with unit normal n. */
export function reflectPoint(p: Vec3, c: Vec3, n: Vec3): Vec3 {
  const d = (p[0] - c[0]) * n[0] + (p[1] - c[1]) * n[1] + (p[2] - c[2]) * n[2];
  return [p[0] - 2 * d * n[0], p[1] - 2 * d * n[1], p[2] - 2 * d * n[2]];
}

/** Reflect a direction vector across a plane with unit normal n. */
export function reflectVec(v: Vec3, n: Vec3): Vec3 {
  const d = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
  return [v[0] - 2 * d * n[0], v[1] - 2 * d * n[1], v[2] - 2 * d * n[2]];
}

function reflectTris(tris: Float32Array, c: Vec3, n: Vec3): Float32Array {
  const out = new Float32Array(tris.length);
  for (let i = 0; i + 2 < tris.length; i += 3) {
    const p = reflectPoint([tris[i], tris[i + 1], tris[i + 2]], c, n);
    out[i] = p[0];
    out[i + 1] = p[1];
    out[i + 2] = p[2];
  }
  // A reflection flips triangle winding. Swap the last two corners of each triangle to keep faces outward.
  for (let i = 0; i + 8 < out.length; i += 9) {
    for (let k = 0; k < 3; k++) {
      const tmp = out[i + 3 + k];
      out[i + 3 + k] = out[i + 6 + k];
      out[i + 6 + k] = tmp;
    }
  }
  return out;
}

/** Mirror one direct feature in local coordinates around a plane through c with unit normal n. */
export function reflectFeature(f: DirectFeature, c: Vec3, n: Vec3): DirectFeature {
  if (f.kind === 'extrude') {
    return { ...f, faceTriangles: reflectTris(f.faceTriangles, c, n), normal: reflectVec(f.normal, n) };
  }
  if (f.kind === 'chamfer' || f.kind === 'round' || f.kind === 'vround') {
    const edges = f.edges.map((e) => {
      const a = reflectPoint(e.a, c, n);
      const b = reflectPoint(e.b, c, n);
      return {
        ...e,
        a,
        b,
        length: Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]),
        n1: reflectVec(e.n1, n),
        n2: reflectVec(e.n2, n),
        e1: reflectVec(e.e1, n),
        e2: reflectVec(e.e2, n),
      };
    });
    return { ...f, edges };
  }
  if (f.kind === 'replaceFace') {
    return { ...f, faceTriangles: reflectTris(f.faceTriangles, c, n), normal: reflectVec(f.normal, n) };
  }
  if (f.kind === 'hole') {
    return { ...f, point: reflectPoint(f.point, c, n), normal: reflectVec(f.normal, n) };
  }
  throw new Error('Unknown feature kind.');
}

/** True when the object has no rotation. */
export function cleanRotation(o: { rotation: Vec3 }): boolean {
  return Math.abs(o.rotation[0]) < 1e-9 && Math.abs(o.rotation[1]) < 1e-9 && Math.abs(o.rotation[2]) < 1e-9;
}

/** True when all three scale values are equal. */
export function uniformScale(o: { scale: Vec3 }): boolean {
  return Math.abs(o.scale[0] - o.scale[1]) < 1e-9 && Math.abs(o.scale[1] - o.scale[2]) < 1e-9;
}

/** True when the object has no rotation and unit scale. */
export function cleanTransform(o: { rotation: Vec3; scale: Vec3 }): boolean {
  return (
    Math.abs(o.rotation[0]) < 1e-9 &&
    Math.abs(o.rotation[1]) < 1e-9 &&
    Math.abs(o.rotation[2]) < 1e-9 &&
    Math.abs(o.scale[0] - 1) < 1e-9 &&
    Math.abs(o.scale[1] - 1) < 1e-9 &&
    Math.abs(o.scale[2] - 1) < 1e-9
  );
}

/** Drop the feature list fields from an object (the shape changed outside the feature list). */
export function stripFeatureFields(o: SceneObject): SceneObject {
  if (!o.base && !o.features && !o.featureOrigin) return o;
  const { base: _b, features: _f, featureOrigin: _o, ...rest } = o;
  return rest;
}

/** Move the base-frame origin with the object (a pure move keeps the feature list valid). */
export function moveFeatureOrigin(o: SceneObject, dx: number, dy: number, dz: number): SceneObject {
  if (!o.features?.length || !o.featureOrigin) return o;
  return { ...o, featureOrigin: [o.featureOrigin[0] + dx, o.featureOrigin[1] + dy, o.featureOrigin[2] + dz] as Vec3 };
}

export function applyFeature(solid: Manifold, f: DirectFeature): Manifold {
  if (f.kind === 'extrude') return extrudeFace(solid, f.faceTriangles, f.normal, f.amount);
  if (f.kind === 'chamfer') return chamferEdges(solid, f.edges, f.amount);
  if (f.kind === 'round') return roundEdges(solid, f.edges, f.amount, f.segments ?? (f.edges.length > 1 ? 12 : 6));
  if (f.kind === 'vround') return roundEdgesVariable(solid, f.edges, f.startRadius, f.amount, f.segments ?? 8);
  if (f.kind === 'replaceFace') return replaceFaceManifold(solid, f.faceTriangles, f.normal, f.amount, f.tiltX, f.tiltY);
  if (f.kind === 'hole') return holeManifold(solid, f.point, f.normal, f.amount, f.depth, f.through);
  throw new Error('Unknown feature kind.');
}

/** Rebuild a shape from its base solid and its feature list, in order. */
export function replayFeatures(base: Manifold, features: DirectFeature[]): Manifold {
  let cur = base;
  for (const f of features) cur = applyFeature(cur, f);
  return cur;
}

let featureCounter = 0;
export const newFeatureId = () => `feat_${++featureCounter}`;

/** True when a replayed solid has more separate bodies than its base: a gap opened between steps. */
export function splitAfterReplay(base: Manifold, result: Manifold): boolean {
  const before = base.decompose().length;
  const after = result.decompose().length;
  return after > Math.max(1, before);
}
