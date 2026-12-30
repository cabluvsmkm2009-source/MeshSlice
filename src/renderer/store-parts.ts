// Store actions for part library, calibration tests, text and fonts, shape ops and alignment.
import type { Manifold } from 'manifold-3d';
import { manifoldFromTriangles, manifoldPositions } from '../core/stl';
import { applyShapeOp, type ShapeOpKind } from '../core/shapeOps';
import { buildPart, findPart } from '../core/parts';
import { buildCalibration, findCalibration } from '../core/calibration';
import { textToManifold } from '../core/text';
import { fontTextToManifold } from '../core/textFont';
import { type Vec3 } from '../core/types';
import type { FontFile } from '../shared/api';
import { shapeOpInWorker } from './shape-client';
import { WORKER_UNAVAILABLE } from './slice-client';
import { objectFromWorld, worldManifold } from './scene';
import { PALETTE, uid, type AppState, type SceneObject, type TransformUpdate } from './store-types';
import { ipcMessage } from './store-helpers';
import type { StoreApi } from './store-core';

export function createPartsActions(
  c: StoreApi,
): Pick<
  AppState,
  | 'addPart'
  | 'addCalibration'
  | 'addFont'
  | 'setTextFont'
  | 'removeFont'
  | 'addTextObject'
  | 'embossText'
  | 'hollow'
  | 'fillet'
  | 'chamfer'
  | 'alignSelection'
  | 'distributeSelection'
> {
  const { set, get, placeAtCenter, addObjects, replaceWorld } = c;

  // Font bytes read from disk, kept per font id for the session.
  const fontBytes = new Map<string, Uint8Array>();
  /** Drop a font from the list and the cache. The picked font falls back to the block font. */
  const dropFont = (id: string) => {
    fontBytes.delete(id);
    set((st) => ({
      userFonts: st.userFonts.filter((f) => f.id !== id),
      textFontId: st.textFontId === id ? 'block' : st.textFontId,
    }));
  };
  const readFontBytes = async (fontId: string): Promise<{ font: FontFile; data: Uint8Array }> => {
    const font = get().userFonts.find((f) => f.id === fontId);
    if (!font) throw new Error('The selected font is not in the list. Add it again.');
    let data = fontBytes.get(font.id);
    if (!data) {
      if (typeof window.api?.readFont !== 'function') {
        throw new Error(`Could not read the font "${font.name}". Add it again.`);
      }
      try {
        data = await window.api.readFont(font);
      } catch {
        // The saved copy is gone or cannot be read: drop the dead entry so the font can be added again.
        dropFont(font.id);
        throw new Error(`Could not read the font "${font.name}". It was removed from the list. Add it again.`);
      }
      data = data instanceof Uint8Array ? data : new Uint8Array(data);
      fontBytes.set(font.id, data);
    }
    return { font, data };
  };

  /** Build the text solid with the block font or an added outline font. */
  const buildText = async (text: string, height: number, depth: number, fontId?: string) => {
    if (fontId && fontId !== 'block') {
      const { font, data } = await readFontBytes(fontId);
      return fontTextToManifold(text, { height, depth, data, name: font.name });
    }
    return textToManifold(text, { height, depth });
  };

  /** Hollow, round or chamfer off the main thread, then swap the model. */
  const runShapeOp = async (kind: ShapeOpKind, id: string, amount: number, drain?: { diameter: number; count?: number }): Promise<void> => {
    const st = get();
    if (st.busy) return;
    const obj = st.objects.find((o) => o.id === id);
    if (!obj || obj.blocker) return;
    const labels: Record<ShapeOpKind, { busy: string; done: string; fail: string }> = {
      hollow: {
        busy: 'Hollowing the model…',
        done:
          drain && drain.diameter > 0
            ? `${obj.name} is now hollow with a ${Math.round(amount * 100) / 100} mm wall and ${Math.round(drain.count ?? 2)} drain ${Math.round(drain.count ?? 2) === 1 ? 'hole' : 'holes'} of ${Math.round(drain.diameter * 100) / 100} mm.`
            : `${obj.name} is now hollow with a ${Math.round(amount * 100) / 100} mm wall.`,
        fail: 'Hollow failed on this object.',
      },
      fillet: { busy: 'Rounding the edges…', done: `Rounded the edges of ${obj.name}.`, fail: 'Round edges failed on this object.' },
      chamfer: { busy: 'Chamfering the edges…', done: `Chamfered the edges of ${obj.name}.`, fail: 'Chamfer failed on this object.' },
    };
    const label = labels[kind];
    set({ busy: true, busyText: label.busy, notice: null });
    // Let the busy overlay paint before the heavy work starts.
    await new Promise((r) => setTimeout(r, 20));
    try {
      const world = worldManifold(obj);
      let result: Manifold | null = null;
      try {
        const { positions, indices } = manifoldPositions(world);
        const res = await shapeOpInWorker(kind, amount, positions, indices, drain);
        if (res) {
          result = manifoldFromTriangles(res.positions, res.indices);
          if (!result) throw new Error('The result is not a closed solid.');
        }
      } catch (err) {
        if (!(err instanceof Error && err.message === WORKER_UNAVAILABLE)) throw err;
      }
      if (!result) {
        result = applyShapeOp(kind, world, amount, drain ? { drainDiameter: drain.diameter, drainCount: drain.count } : undefined);
      }
      if (result.isEmpty()) throw new Error('The result is empty. Use a smaller size or wall.');
      replaceWorld(id, result);
      set({ busy: false, busyText: '', notice: { kind: 'info', text: label.done } });
    } catch (err) {
      set({
        busy: false,
        busyText: '',
        notice: { kind: 'error', text: err instanceof Error ? err.message : label.fail },
      });
    }
  };

  return {
    addPart: (partId) => {
      const st = get();
      try {
        const def = findPart(partId);
        const part = buildPart(partId);
        const color = PALETTE[st.objects.length % PALETTE.length];
        const obj: SceneObject = objectFromWorld(def?.label ?? 'Part', part, color, uid());
        obj.position = placeAtCenter(st, st.objects.length);
        addObjects(st, [obj], { notice: null });
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : 'Could not add the part.' } });
      }
    },

    addCalibration: (id) => {
      const st = get();
      try {
        const def = findCalibration(id);
        const solid = buildCalibration(id);
        const color = PALETTE[st.objects.length % PALETTE.length];
        const obj: SceneObject = objectFromWorld(def?.label ?? 'Calibration', solid, color, uid());
        // Test prints sit in the middle of the bed so they fit small beds too.
        obj.position = [st.settings.bedX / 2, st.settings.bedY / 2, 0];
        addObjects(st, [obj], { notice: null });
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : 'Could not add the calibration test.' } });
      }
    },

    addFont: async () => {
      try {
        if (typeof window.api?.openFont !== 'function') throw new Error('Adding fonts needs the desktop app.');
        const font = await window.api.openFont();
        if (!font) return null;
        set((st) => ({
          userFonts: [...st.userFonts.filter((f) => f.id !== font.id), font],
          textFontId: font.id,
          notice: { kind: 'info', text: `Added font "${font.name}".` },
        }));
        return font;
      } catch (err) {
        set({ notice: { kind: 'error', text: ipcMessage(err) || 'Could not add the font.' } });
        return null;
      }
    },

    setTextFont: (id) => {
      const valid = id === 'block' || get().userFonts.some((f) => f.id === id);
      set({ textFontId: valid ? id : 'block' });
    },

    removeFont: async (id) => {
      const font = get().userFonts.find((f) => f.id === id);
      if (!font) return;
      let deleteFailed = false;
      try {
        if (typeof window.api?.deleteFont === 'function') await window.api.deleteFont(font);
      } catch {
        deleteFailed = true;
      }
      dropFont(id);
      set({
        notice: deleteFailed
          ? { kind: 'error', text: `Removed "${font.name}" from the list, but its font file could not be deleted.` }
          : { kind: 'info', text: `Removed font "${font.name}".` },
      });
    },

    addTextObject: async (text, height, depth, fontId) => {
      try {
        const solid = await buildText(text, height, depth, fontId);
        const st = get();
        const color = PALETTE[st.objects.length % PALETTE.length];
        const label = text.trim().replace(/\s+/g, ' ').slice(0, 24) || 'Text';
        const obj: SceneObject = objectFromWorld(label, solid, color, uid());
        obj.position = placeAtCenter(st, st.objects.length);
        addObjects(st, [obj], { notice: null });
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : 'Could not build the text.' } });
      }
    },

    embossText: async (id, text, height, depth, fontId) => {
      const before = get().objects.find((o) => o.id === id);
      if (!before || before.blocker) {
        set({ notice: { kind: 'error', text: 'Select one model first, then emboss the text on its top.' } });
        return;
      }
      try {
        const solid = await buildText(text, height, depth, fontId);
        // The plate may have changed while an outline font loaded.
        const obj = get().objects.find((o) => o.id === id);
        if (!obj || obj.blocker) {
          set({ notice: { kind: 'error', text: 'Select one model first, then emboss the text on its top.' } });
          return;
        }
        const world = worldManifold(obj);
        const bb = world.boundingBox();
        const overlap = Math.min(0.4, depth / 2);
        const placed = solid.translate([(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, bb.max[2] - overlap]);
        if (world.intersect(placed).isEmpty()) {
          set({
            notice: {
              kind: 'error',
              text: 'The text does not touch the top of the model. Try a smaller height or add the text as an object.',
            },
          });
          return;
        }
        const res = world.add(placed);
        if (res.isEmpty()) throw new Error('The text could not be joined to the model.');
        replaceWorld(id, res);
        set({ notice: { kind: 'info', text: `Embossed "${text.trim().slice(0, 24)}" on ${obj.name}.` } });
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : 'Could not emboss the text.' } });
      }
    },

    hollow: async (id, wall, drain) => runShapeOp('hollow', id, wall, drain),

    fillet: async (id, radius) => runShapeOp('fillet', id, radius),

    chamfer: async (id, size) => runShapeOp('chamfer', id, size),

    alignSelection: (axis) => {
      const st = get();
      const ordered = st.selectedIds.map((id) => st.objects.find((o) => o.id === id)).filter((o): o is SceneObject => !!o && !o.blocker);
      if (ordered.length < 2) return;
      const bounds = (o: SceneObject) => {
        const bb = worldManifold(o).boundingBox();
        return (bb.min[axis] + bb.max[axis]) / 2;
      };
      const target = bounds(ordered[0]);
      const updates: TransformUpdate[] = [];
      for (const o of ordered.slice(1)) {
        const delta = target - bounds(o);
        if (Math.abs(delta) < 1e-9) continue;
        const position = [...o.position] as Vec3;
        position[axis] += delta;
        updates.push({ id: o.id, position });
      }
      if (updates.length) get().updateTransforms(updates);
    },

    distributeSelection: (axis) => {
      const st = get();
      const items = st.selectedIds
        .map((id) => st.objects.find((o) => o.id === id))
        .filter((o): o is SceneObject => !!o && !o.blocker)
        .map((o) => {
          const bb = worldManifold(o).boundingBox();
          return { o, center: (bb.min[axis] + bb.max[axis]) / 2 };
        })
        .sort((a, b) => a.center - b.center);
      if (items.length < 3) {
        if (items.length === 2) {
          set({ notice: { kind: 'error', text: 'Select at least 3 models to space them evenly.' } });
        }
        return;
      }
      const first = items[0].center;
      const last = items[items.length - 1].center;
      const updates: TransformUpdate[] = [];
      items.forEach((item, i) => {
        const want = first + ((last - first) * i) / (items.length - 1);
        const delta = want - item.center;
        if (Math.abs(delta) < 1e-9) return;
        const position = [...item.o.position] as Vec3;
        position[axis] += delta;
        updates.push({ id: item.o.id, position });
      });
      if (updates.length) get().updateTransforms(updates);
    },
  };
}
