// Store actions that use two shapes or a plane: join, subtract, intersect and cut.
import { Euler, Quaternion, Vector3 } from 'three';
import type { Manifold, Mat4 } from 'manifold-3d';
import type { Vec3 } from '../core/types';
import { basePrimitive, mat4For, objectFromWorld, transferPaintFromWorld, worldManifold, worldPaintData } from './scene';
import { splitPlaneWithJoints } from '../core/split';
import { PALETTE, DEG, uid, type AppState, type Notice, type SceneObject, type CutKeep } from './store-types';
import { staleSlice } from './store-helpers';
import type { StoreApi } from './store-core';

export function createCutActions(
  c: StoreApi,
): Pick<AppState, 'applyTool' | 'setCutKeep' | 'setCutJoint' | 'setCutGap' | 'setCutJointSize'> {
  const { set, get, hist, replaceWorld } = c;

  return {
    applyTool: () => {
      const st = get();
      const tool = st.tool;
      if (!tool) return;
      if (
        tool.kind === 'layflat' ||
        tool.kind === 'measure' ||
        tool.kind === 'sketch' ||
        tool.kind === 'paint' ||
        tool.kind === 'direct' ||
        tool.kind === 'select'
      )
        return;
      const sel = st.objects.find((o) => o.id === st.selectedId);
      if (!sel) {
        set({ notice: { kind: 'error', text: 'Select an object first.' } });
        return;
      }
      if (tool.kind === 'blocker') {
        // A visible box that removes support where it sits. Move, turn or size it with the gizmo.
        const blocker: SceneObject = {
          id: uid(),
          name: 'Support blocker',
          color: '#94a3b8',
          manifold: basePrimitive('box'),
          position: [...st.pending.position] as Vec3,
          rotation: [...st.pending.rotation] as Vec3,
          scale: [...st.pending.scale] as Vec3,
          visible: true,
          blocker: true,
        };
        set({
          ...hist(st),
          ...staleSlice(st),
          objects: [...st.objects, blocker],
          selectedId: blocker.id,
          selectedIds: [blocker.id],
          tool: null,
          notice: null,
        });
        return;
      }
      const world = worldManifold(sel);
      if (tool.kind === 'boolean') {
        // The operand is a shape placed with the gizmo, or a second model on the plate.
        let other: Manifold | null = null;
        let otherId: string | null = null;
        if (tool.operandId) {
          const op = st.objects.find((o) => o.id === tool.operandId);
          if (!op || op.blocker) {
            set({ notice: { kind: 'error', text: 'The second object is gone. Pick another one.' } });
            return;
          }
          if (op.id === sel.id) {
            set({ notice: { kind: 'error', text: 'Pick a different model as the second object.' } });
            return;
          }
          other = worldManifold(op);
          otherId = op.id;
        } else {
          other = basePrimitive(tool.shape).transform(Array.from(mat4For(st.pending).elements) as unknown as Mat4);
        }
        let res: Manifold;
        if (tool.op === 'add') res = world.add(other);
        else if (tool.op === 'subtract') res = world.subtract(other);
        else res = world.intersect(other);
        if (res.isEmpty()) {
          set({
            notice: {
              kind: 'error',
              text: otherId ? 'The result is empty. Move or turn the second object.' : 'The result is empty. Move or resize the shape.',
            },
          });
          return;
        }
        replaceWorld(sel.id, res);
        // The second model is used up by the combine: drop it from the plate. One undo brings it back.
        if (otherId) {
          set((s) => ({
            objects: s.objects.filter((o) => o.id !== otherId),
            selectedId: sel.id,
            selectedIds: [sel.id],
            tool: null,
            notice: null,
          }));
        } else {
          set({ tool: null, notice: null });
        }
        return;
      }
      // Plane cut: split in two, keep both halves or only the chosen side (+ is the arrow side).
      const keep: CutKeep = tool.kind === 'cut' ? (tool.keep ?? 'both') : 'both';
      const q = new Quaternion().setFromEuler(
        new Euler(st.pending.rotation[0] * DEG, st.pending.rotation[1] * DEG, st.pending.rotation[2] * DEG, 'XYZ'),
      );
      const normal = new Vector3(0, 0, 1).applyQuaternion(q).normalize();
      const p = new Vector3(...st.pending.position);
      const offset = normal.dot(p);
      const wantJoint = keep === 'both' && st.cutJoint !== 'none' && !sel.negative && !sel.modifier;
      let posSide: Manifold;
      let negSide: Manifold;
      let dowels: Manifold[] = [];
      let joints = 0;
      if (wantJoint) {
        const cut = splitPlaneWithJoints(world, [normal.x, normal.y, normal.z], offset, {
          joint: st.cutJoint,
          gap: st.cutGap,
          jointSize: st.cutJointSize,
        });
        posSide = cut.pos;
        negSide = cut.neg;
        dowels = cut.dowels;
        joints = cut.joints;
      } else {
        [posSide, negSide] = world.splitByPlane([normal.x, normal.y, normal.z], offset);
      }
      // Rounding can leave a sliver when the plane lies on a face. Less than 0.001 mm³ is no part.
      const hasPos = posSide.volume() > 1e-3;
      const hasNeg = negSide.volume() > 1e-3;
      if (!hasPos && !hasNeg) {
        set({ notice: { kind: 'error', text: 'The plane misses the object.' } });
        return;
      }
      const keepPos = keep !== 'neg' && hasPos;
      const keepNeg = keep !== 'pos' && hasNeg;
      if (!keepPos && !keepNeg) {
        set({ notice: { kind: 'error', text: 'The plane leaves no part on the side you keep. Move the plane or keep both halves.' } });
        return;
      }
      // Paint (color, support, seam and fuzzy skin) follows the triangles of each half.
      const sourcePaint = worldPaintData(sel);
      const makePiece = (name: string, side: Manifold, color: string, id: string): SceneObject => {
        const piece = objectFromWorld(name, side, color, id) as SceneObject;
        piece.visible = sel.visible;
        if (sel.settings) piece.settings = { ...sel.settings };
        if (sel.heightRanges?.length) piece.heightRanges = sel.heightRanges.map((r) => ({ ...r }));
        if (sel.negative) piece.negative = true;
        if (sel.modifier) piece.modifier = true;
        transferPaintFromWorld(piece, sourcePaint);
        return piece;
      };
      const others = st.objects.filter((o) => o.id !== sel.id);
      const newObjects: SceneObject[] = [...others];
      let newSelected: string | null = null;
      if (keepPos) {
        const a = makePiece(sel.name, posSide, sel.color, sel.id);
        newObjects.push(a);
        newSelected = a.id;
      }
      if (keepNeg) {
        const b = keepPos
          ? makePiece(`${sel.name} (B)`, negSide, PALETTE[newObjects.length % PALETTE.length], uid())
          : makePiece(sel.name, negSide, sel.color, sel.id);
        newObjects.push(b);
        if (!keepPos) newSelected = b.id;
      }
      for (let i = 0; i < dowels.length; i++) {
        const d = objectFromWorld(`${sel.name} dowel ${i + 1}`, dowels[i], '#94a3b8', uid()) as SceneObject;
        d.visible = sel.visible;
        newObjects.push(d);
      }
      let cutNotice: Notice | null = null;
      if (wantJoint) {
        cutNotice =
          joints > 0
            ? {
                kind: 'info',
                text: `Cut complete: ${joints} connector${joints === 1 ? '' : 's'} added${dowels.length ? ` and ${dowels.length} loose dowel${dowels.length === 1 ? '' : 's'}` : ''}.`,
              }
            : { kind: 'info', text: 'Cut complete. Connectors did not fit on this cut face, so the halves have flat faces.' };
      } else if (keep !== 'both' && st.cutJoint !== 'none' && !sel.negative && !sel.modifier) {
        cutNotice = { kind: 'info', text: 'Cut complete. Connectors need both halves: kept one side with a flat cut.' };
      }
      set({
        ...hist(st),
        ...staleSlice(st),
        objects: newObjects,
        selectedId: newSelected,
        selectedIds: newSelected ? [newSelected] : [],
        tool: null,
        notice: cutNotice,
      });
    },

    setCutKeep: (keep) => set((st) => (st.tool?.kind === 'cut' ? { tool: { kind: 'cut', keep } } : {})),

    setCutJoint: (joint) => {
      if (['none', 'pins', 'tabs', 'plug', 'dowel', 'snap', 'dovetail'].includes(joint)) set({ cutJoint: joint });
    },

    setCutGap: (v) => {
      if (Number.isFinite(v)) set({ cutGap: Math.max(0, Math.min(2, Math.round(v * 100) / 100)) });
    },

    setCutJointSize: (v) => {
      if (Number.isFinite(v)) set({ cutJointSize: Math.max(2, Math.min(20, Math.round(v * 10) / 10)) });
    },
  };
}
