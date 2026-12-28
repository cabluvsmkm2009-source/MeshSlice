// Pure helpers of the store: export picking, recovery of imported objects, direct-edit features.
import type { Manifold } from 'manifold-3d';
import { chamferEdges, extrudeFace, roundEdges, type SharpEdge } from '../core/direct';
import { safeExportBaseName } from '../core/exporters';
import type { ThreeMfObject } from '../core/threemf';
import type { PrintSettings, Vec3 } from '../core/types';
import { objectFromWorld } from './scene';
import { SIM_OFF, type AppState, type DirectFeature, type SceneObject } from './store-types';

/** Clears toolpaths when the plate or the settings change, so old output cannot be shown or exported. */
export function staleSlice(st: AppState): Partial<AppState> {
  if (!st.preview && !st.gcode && !st.sliceStats) return {};
  return {
    preview: null,
    previewLayer: 0,
    ...SIM_OFF,
    gcode: null,
    sliceStats: null,
    sliceSource: null,
    mode: st.mode === 'preview' ? 'model' : st.mode,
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
  const models = st.objects.filter((o) => !o.blocker && o.visible);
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
    const hidden = st.objects.some((o) => !o.blocker && !o.visible);
    return {
      list: [],
      chosen: [],
      error: hidden ? 'The models on this plate are hidden. Show a model first.' : 'There is nothing to export.',
    };
  }
    return { list: models, chosen: [] };
}

/** Short text that says what mesh repair did. Empty when the mesh needed no repair. */
export function repairSummary(solid: { repaired: boolean; holesFilled: number; flippedTriangles: number; removedTriangles: number; selfIntersections?: number }): string {
  if (!solid.repaired) return '';
  const parts: string[] = [];
  if ((solid.selfIntersections ?? 0) > 0) parts.push('self-intersections removed');
  if (solid.holesFilled > 0) parts.push(`${solid.holesFilled} hole${solid.holesFilled === 1 ? '' : 's'} filled`);
  if (solid.flippedTriangles > 0) parts.push('surface direction fixed');
  if (solid.removedTriangles > 0) parts.push(`${solid.removedTriangles} bad triangle${solid.removedTriangles === 1 ? '' : 's'} removed`);
  return parts.join(', ') || 'mesh repaired';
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

/** True when the object has no rotation and unit scale: direct edits can then keep a feature list. */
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

export function shiftVecDown(p: Vec3, origin: Vec3): Vec3 {
  return [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]];
}

export function shiftFaceDown(face: Float32Array, origin: Vec3): Float32Array {
  const out = new Float32Array(face.length);
  for (let i = 0; i + 2 < face.length; i += 3) {
    out[i] = face[i] - origin[0];
    out[i + 1] = face[i + 1] - origin[1];
    out[i + 2] = face[i + 2] - origin[2];
  }
  return out;
}

export function shiftEdgeDown(e: SharpEdge, origin: Vec3): SharpEdge {
  return { ...e, a: shiftVecDown(e.a, origin), b: shiftVecDown(e.b, origin) };
}

export function applyFeature(solid: Manifold, f: DirectFeature): Manifold {
  if (f.kind === 'extrude') return extrudeFace(solid, f.faceTriangles, f.normal, f.amount);
  return f.kind === 'chamfer'
    ? chamferEdges(solid, f.edges, f.amount)
    : roundEdges(solid, f.edges, f.amount, f.segments ?? (f.edges.length > 1 ? 12 : 6));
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
