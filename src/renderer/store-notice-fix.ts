// Store action for the one-click fix button in a notice: move or arrange models, thicken walls, then slice.
import { thickenAmount } from '../core/shapeOps';
import type { PrintSettings } from '../core/types';
import { bedMoves } from './plate-warning';
import { worldManifold } from './scene';
import { seatedObject, type StoreApi } from './store-core';
import { shapeOpWorld } from './shape-client';
import { layOutObjects, staleSlice } from './store-helpers';
import type { AppState, SceneObject } from './store-types';

export function createNoticeFixActions(c: StoreApi): Pick<AppState, 'applyNoticeFix'> {
  const { set, get, hist } = c;

  /** Record one undo step and put the new objects on the open plate or on another plate. */
  const commit = (plateId: string | undefined, objects: SceneObject[], text?: string): void => {
    set((st) => ({
      ...hist(st),
      ...staleSlice(st),
      ...(plateId
        ? { otherPlates: st.otherPlates.map((p) => (p.id === plateId ? { ...p, objects } : p)) }
        : { objects, directSelection: null }),
      ...(text ? { notice: { kind: 'info' as const, text } } : {}),
    }));
  };

  return {
    applyNoticeFix: async () => {
      const st = get();
      const fix = st.notice?.fix;
      if (!fix || st.busy) return;
      const otherId = fix.plateId && fix.plateId !== st.activePlateId ? fix.plateId : undefined;
      const plate = otherId ? st.otherPlates.find((p) => p.id === otherId) : undefined;
      if (otherId && !plate) return;
      const objects = plate ? plate.objects : st.objects;
      const settings: PrintSettings = plate ? plate.settings : st.settings;
      const name = plate ? `${plate.name}: ` : '';

      if (fix.kind === 'slice-anyway') {
        if (!fix.files?.length) return;
        set({ busy: true, busyText: 'Closing the model for slicing…' });
        try {
          if (fix.replaceProject) {
            const file = fix.files[0];
            await get().import3mfProject({ name: file.name, data: file.data }, undefined, { forSlice: true });
          } else {
            await get().importFiles(fix.files, { forSlice: true });
          }
        } finally {
          if (get().busy && get().busyText === 'Closing the model for slicing…') set({ busy: false, busyText: '' });
        }
        const after = get();
        const slice = async () => {
          if (fix.sliceAll) await get().sliceAllPlates();
          else if (fix.slice) await get().sliceNow(fix.engine);
        };
        if (fix.replaceProject) {
          if (after.notice?.kind === 'error') return;
          const failed = after.notice?.kind === 'warning' ? after.notice.text : '';
          await slice();
          if (failed) {
            const now = get().notice;
            set({
              notice: {
                kind: now?.kind === 'error' ? 'error' : 'warning',
                text: [now?.text, failed].filter(Boolean).join(' '),
                ...(now?.fix ? { fix: now.fix } : {}),
              },
            });
          }
          return;
        }
        // A file that cannot become a closed solid keeps its error message and gets no new fix.
        if (after.objects.length <= st.objects.length) return;
        // Remember a failed file when another file of the batch did close.
        const failed = after.notice?.kind === 'error' ? after.notice.text : '';
        await slice();
        if (failed) {
          const now = get().notice;
          set({
            notice: {
              kind: now?.kind === 'error' ? 'error' : 'warning',
              text: [now?.text, failed].filter(Boolean).join(' '),
              ...(now?.fix ? { fix: now.fix } : {}),
            },
          });
        }
        return;
      }

      if (fix.kind === 'place-on-bed') {
        const moves = bedMoves(objects, settings);
        if (moves.length > 0) {
          const byId = new Map(moves.map((u) => [u.id, u.position]));
          const next = objects.map((o) => {
            const position = byId.get(o.id);
            return position ? { ...o, position } : o;
          });
          commit(otherId, next, plate ? `${name}moved the models inside the bed.` : undefined);
        }
      } else if (fix.kind === 'arrange') {
        const laid = layOutObjects(objects, settings);
        if (laid.overflow) {
          const text = plate
            ? `${name}not all objects fit on the plate. Move them by hand or remove some.`
            : 'Not all objects fit on the plate. Move them by hand or remove some.';
          set({ notice: { kind: 'error', text } });
          return;
        }
        commit(otherId, laid.objects, plate ? `${name}arranged the models on the plate.` : undefined);
      } else {
        set({ busy: true, busyText: 'Thickening the walls…' });
        try {
          const amount = thickenAmount(settings.lineWidth);
          const after = new Map<string, SceneObject>();
          for (const o of objects) {
            if (!o.visible || o.blocker || o.negative || o.modifier) continue;
            const grown = await shapeOpWorld('thicken', worldManifold(o), amount);
            after.set(o.id, seatedObject(o, grown));
          }
          set({ busy: false, busyText: '' });
          if (after.size > 0) {
            const next = objects.map((o) => after.get(o.id) ?? o);
            const detail = `thickened by ${Math.round(amount * 100) / 100} mm on each side.`;
            commit(otherId, next, plate ? `${name}walls ${detail}` : `Walls ${detail}`);
          }
        } catch (err) {
          set({ busy: false, busyText: '', notice: { kind: 'error', text: err instanceof Error ? err.message : 'Thickening failed.' } });
          return;
        }
      }
      if (fix.sliceAll) await get().sliceAllPlates();
      else if (fix.slice) await get().sliceNow(fix.engine);
    },
  };
}
