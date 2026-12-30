import type { Manifold } from 'manifold-3d';
import { JOINT_STYLES, splitToFitBed, type BedSplitResult } from '../core/split';
import { objectFromWorld, transferPaintFromWorld, worldManifold, worldPaintData } from './scene';
import { PALETTE, uid, type AppState, type SceneObject } from './store-types';
import { staleSlice } from './store-helpers';
import type { StoreApi } from './store-core';

export function createSplitActions(c: StoreApi): Pick<AppState, 'splitParts' | 'splitForBed' | 'autoSplitConnect'> {
  const { set, get, hist } = c;

  return {
    splitParts: (id) => {
      const st = get();
      const obj = st.objects.find((o) => o.id === id);
      if (!obj || obj.blocker) return;
      let pieces: Manifold[];
      try {
        pieces = worldManifold(obj).decompose();
      } catch {
        set({ notice: { kind: 'error', text: 'Could not split this model.' } });
        return;
      }
      if (pieces.length <= 1) {
        set({ notice: { kind: 'info', text: 'This model is one piece. Nothing to split.' } });
        return;
      }
      const made = pieces.map(
        (p, i) =>
          objectFromWorld(
            i === 0 ? obj.name : `${obj.name} ${i + 1}`,
            p,
            i === 0 ? obj.color : PALETTE[i % PALETTE.length],
            uid(),
          ) as SceneObject,
      );
      // Carry per-object data to the pieces. Paint follows the triangles each piece owns.
      const paintWorld = worldPaintData(obj);
      for (const piece of made) {
        piece.visible = obj.visible;
        if (obj.settings) piece.settings = { ...obj.settings };
        if (obj.heightRanges?.length) piece.heightRanges = obj.heightRanges.map((r) => ({ ...r }));
        if (obj.negative) piece.negative = true;
        if (obj.modifier) piece.modifier = true;
        if (obj.hostId) piece.hostId = obj.hostId;
        transferPaintFromWorld(piece, paintWorld);
      }
      const objects = st.objects.flatMap((o) => {
        if (o.id === id) return made;
        if (o.hostId === id) return [{ ...o, hostId: made[0].id }];
        return [o];
      });
      set({
        ...hist(st),
        ...staleSlice(st),
        objects,
        selectedIds: made.map((m) => m.id),
        selectedId: made[made.length - 1].id,
        directSelection: null,
        notice: { kind: 'info', text: `Split into ${made.length} parts.` },
      });
    },

    splitForBed: (id, opts) => {
      const st = get();
      const obj = st.objects.find((o) => o.id === id);
      if (!obj || obj.blocker) return;
      if (obj.negative || obj.modifier) {
        set({ notice: { kind: 'info', text: 'Negative and modifier parts are not printed. Split a printed model instead.' } });
        return;
      }
      const bed = st.settings;
      let res: BedSplitResult;
      try {
        res = splitToFitBed(worldManifold(obj), {
          bedX: bed.bedX,
          bedY: bed.bedY,
          bedZ: bed.bedZ,
          joint: opts.joint,
          gap: opts.gap,
          jointSize: opts.jointSize,
          cutPosition: opts.cutPosition,
          smart: opts.smart,
        });
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : 'Could not split this model.' } });
        return;
      }
      if (res.fits) {
        const [sx, sy, sz] = res.size.map((n) => Math.round(n * 10) / 10);
        set({
          notice: {
            kind: 'info',
            text: `${obj.name} already fits the bed (${sx} × ${sy} × ${sz} mm for a ${bed.bedX} × ${bed.bedY} × ${bed.bedZ} mm bed). No split needed.`,
          },
        });
        return;
      }
      // Lay the parts out on the plate in rows, like Auto-arrange. A part is turned 90 degrees
      // when it then fits in the row, so tight plates pack better. The layout starts at the bed
      // edge (the same fit rule as checkPlate), so a tight plate is not flagged as full too soon.
      const gap = 8;
      const limitX = bed.bedX;
      const limitY = bed.bedY;
      let cursorX = 0;
      let cursorY = 0;
      let rowDepth = 0;
      let overflow = false;
      const sourcePaint = worldPaintData(obj);
      const made: SceneObject[] = res.pieces.map((piece, i) => {
        const color = i === 0 ? obj.color : PALETTE[i % PALETTE.length];
        const madeObj: SceneObject = objectFromWorld(`${obj.name} part ${i + 1}`, piece, color, uid());
        // Paint follows the triangles each piece owns, before the piece is moved into the layout.
        transferPaintFromWorld(madeObj, sourcePaint);
        const bb = madeObj.manifold.boundingBox();
        const w = bb.max[0] - bb.min[0];
        const d = bb.max[1] - bb.min[1];
        let rotated = false;
        if (cursorX > 0 && cursorX + w > limitX + 1e-6) {
          if (cursorX + d <= limitX + 1e-6) rotated = true;
          else {
            cursorX = 0;
            cursorY += rowDepth + gap;
            rowDepth = 0;
          }
        }
        if (!rotated && cursorX + w > limitX + 1e-6 && cursorX + d <= limitX + 1e-6) rotated = true;
        const pw = rotated ? d : w;
        const pd = rotated ? w : d;
        if (cursorX + pw > limitX + 1e-6 || cursorY + pd > limitY + 1e-6) overflow = true;
        if (rotated) {
          madeObj.rotation = [0, 0, 90];
          madeObj.position = [cursorX + pw / 2, cursorY + pd / 2, 0];
        } else {
          madeObj.position = [cursorX + w / 2, cursorY + d / 2, 0];
        }
        cursorX += pw + gap;
        rowDepth = Math.max(rowDepth, pd);
        madeObj.visible = obj.visible;
        if (obj.settings) madeObj.settings = { ...obj.settings };
        if (obj.heightRanges?.length) madeObj.heightRanges = obj.heightRanges.map((r) => ({ ...r }));
        return madeObj;
      });
      const paintNote =
        obj.paint?.length || obj.supportPaint?.length || obj.seamPaint?.length || obj.fuzzyPaint?.length
          ? ' Paint stays on the parts that own it.'
          : '';
      const axisNames = ['X', 'Y', 'Z'];
      const cutsText = res.cuts
        .map((n, a) => (n > 0 ? `${axisNames[a]} into ${n + 1}` : ''))
        .filter(Boolean)
        .join(', ');
      const jointWord =
        opts.joint === 'none'
          ? ''
          : opts.joint === 'pins'
            ? 'pins'
            : opts.joint === 'tabs'
              ? 'tabs'
              : `${(JOINT_STYLES.find((j) => j.id === opts.joint)?.label ?? opts.joint).toLowerCase()}s`;
      const jointText =
        opts.joint === 'none'
          ? 'flat cut faces'
          : res.joints > 0
            ? `${res.joints} ${jointWord}`
            : `${jointWord} did not fit on this model, so the parts have flat cut faces`;
      const objects = st.objects.flatMap((o) => {
        if (o.id === id) return made;
        if (o.hostId === id) return [{ ...o, hostId: made[0].id }];
        return [o];
      });
      set({
        ...hist(st),
        ...staleSlice(st),
        objects,
        selectedIds: made.map((m) => m.id),
        selectedId: made[made.length - 1].id,
        directSelection: null,
        notice: overflow
          ? {
              kind: 'info',
              text: `Split into ${made.length} parts (cut ${cutsText}) for the ${bed.bedX} × ${bed.bedY} × ${bed.bedZ} mm bed. Joints: ${jointText}. Each part fits the bed, but not all parts fit on this plate at the same time: move some to another plate or delete the rest.${paintNote}`,
            }
          : {
              kind: 'info',
              text: `Split into ${made.length} parts (cut ${cutsText}) for the ${bed.bedX} × ${bed.bedY} × ${bed.bedZ} mm bed. Joints: ${jointText}. Parts are arranged on the plate.${paintNote}`,
            },
      });
    },

    autoSplitConnect: (id) => {
      const st = get();
      const obj = st.objects.find((o) => o.id === id);
      if (!obj || obj.blocker || obj.negative || obj.modifier) return;
      // Turn the model to its best face first, then split to fit the bed with snap connectors.
      get().autoOrient(id);
      get().splitForBed(id, { joint: 'snap', gap: 0.25, jointSize: 6, smart: true });
    },
  };
}
