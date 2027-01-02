import { ask } from './ask';
import { svgToManifold } from '../core/svg';
import type { LoadedProject } from '../core/project';
import { DEFAULT_SETTINGS, objectSettingsFrom, type ObjectSettings, type PrintSettings } from '../core/types';
import { read3mf, solidsOf3mf } from './mesh-client';
import { basePrimitive, objectFromWorld, SHAPE_LABELS } from './scene';
import { PALETTE, uid, plateUid, type AppState, type SceneObject } from './store-types';
import { sceneObjectFrom3mf } from './store-helpers';
import { clearRecoveryCopy } from './recovery';
import type { StoreApi } from './store-core';
import { link3mfHosts, whileReading } from './store-import';

export function createAddActions(c: StoreApi): Pick<AppState, 'addShape' | 'importSvg' | 'import3mfProject'> {
  const { set, get, placeAtCenter, addObjects, applyLoaded } = c;

  return {
    addShape: (kind) => {
      const st = get();
      const m = basePrimitive(kind);
      const color = PALETTE[st.objects.length % PALETTE.length];
      const obj: SceneObject = objectFromWorld(SHAPE_LABELS[kind], m, color, uid());
      obj.position = placeAtCenter(st, st.objects.length);
      addObjects(st, [obj]);
    },

    importSvg: async (file, width, depth) => {
      try {
        const solid = svgToManifold(new TextDecoder().decode(file.data), { width, depth });
        const st = get();
        const bb = solid.boundingBox();
        if (
          bb.max[0] - bb.min[0] > st.settings.bedX ||
          bb.max[1] - bb.min[1] > st.settings.bedY ||
          bb.max[2] - bb.min[2] > st.settings.bedZ
        ) {
          solid.delete();
          throw new Error(
            `The logo is larger than the build volume (${st.settings.bedX} × ${st.settings.bedY} × ${st.settings.bedZ} mm). Use a smaller width or thickness.`,
          );
        }
        const color = PALETTE[st.objects.length % PALETTE.length];
        const obj: SceneObject = objectFromWorld(file.name.replace(/\.[^.]+$/, '') || 'Logo', solid, color, uid());
        obj.position = placeAtCenter(st, st.objects.length);
        addObjects(st, [obj], {
          notice: {
            kind: 'info',
            text: `Imported ${file.name} as a solid, ${Math.round(width * 10) / 10} mm wide and ${Math.round(depth * 100) / 100} mm thick.`,
          },
        });
      } catch (err) {
        set({ notice: { kind: 'error', text: err instanceof Error ? err.message : 'Could not import the SVG file.' } });
      }
    },

    import3mfProject: (file, parsedInput, opts) =>
      whileReading(c, async () => {
        try {
          const st = get();
          const forSlice = opts?.forSlice === true;
          const { file: data, solids } =
            parsedInput && !forSlice ? await solidsOf3mf(parsedInput) : await read3mf(file, forSlice ? { forSlice: true } : undefined);
          if (data.objects.length === 0) throw new Error('The 3MF file has no models.');
          const base: PrintSettings = { ...DEFAULT_SETTINGS, ...data.settings };
          const plateList = data.plates.length ? data.plates : [{ name: 'Plate 1' }];
          const byPlate: SceneObject[][] = plateList.map(() => []);
          const hostEntries: { obj: SceneObject; hostKey?: string }[] = [];
          const errors: string[] = [];
          let paintCount = 0;
          let supportCount = 0;
          for (const [i, o] of data.objects.entries()) {
            const solid = solids[i];
            if (!solid) {
              errors.push(
                forSlice
                  ? `${o.name || 'Object'}: could not make a closed solid to slice (the mesh has holes that cannot be closed)`
                  : `${o.name || 'Object'}: not a closed solid`,
              );
              continue;
            }
            const obj = sceneObjectFrom3mf(o, solid, uid());
            if (o.settings && Object.keys(o.settings).length) {
              const baseObj = objectSettingsFrom(base);
              const merged = { ...baseObj, ...o.settings };
              if ((Object.keys(baseObj) as (keyof ObjectSettings)[]).some((k) => merged[k] !== baseObj[k])) obj.settings = merged;
            }
            paintCount += obj.paint?.length ?? 0;
            supportCount += obj.supportPaint?.length ?? 0;
            byPlate[Math.min(Math.max(0, Math.floor(o.plate)), byPlate.length - 1)].push(obj);
            hostEntries.push({ obj, hostKey: o.hostKey });
          }
          link3mfHosts(hostEntries);
          const total = byPlate.reduce((n, list) => n + list.length, 0);
          const fix =
            !forSlice && errors.length > 0
              ? {
                  kind: 'slice-anyway' as const,
                  label: 'Slice anyway',
                  slice: true,
                  replaceProject: true,
                  files: [{ name: file.name, ext: '3mf', data: file.data }],
                }
              : undefined;
          if (total === 0 && errors.length > 0) {
            set({ notice: { kind: 'error', text: `Could not open the 3MF file: ${errors.join('; ')}`, ...(fix ? { fix } : {}) } });
            return;
          }
          if (total === 0) throw new Error('The 3MF file has no models.');
          // Ask only after the file proves usable, so a bad file never offers to throw work away.
          if (
            st.dirty &&
            !forSlice &&
            !(await ask({
              title: 'Lose the unsaved changes?',
              text: 'The 3MF project takes the place of this one. The changes since the last save cannot be restored.',
              action: 'Open without saving',
              danger: true,
            }))
          )
            return;
          const loaded: LoadedProject = {
            objects: byPlate[0],
            settings: base,
            activePlate: { id: plateUid(), name: plateList[0].name.trim() || 'Plate 1' },
            otherPlates: plateList.slice(1).map((p, i) => ({
              id: plateUid(),
              name: p.name.trim() || `Plate ${i + 2}`,
              settings: { ...base },
              objects: byPlate[i + 1],
            })),
          };
          const bits = [`${plateList.length} plate${plateList.length === 1 ? '' : 's'}`, `${total} object${total === 1 ? '' : 's'}`];
          if (paintCount) bits.push(`${paintCount} paint color${paintCount === 1 ? '' : 's'}`);
          if (supportCount) bits.push(`${supportCount} support paint area${supportCount === 1 ? '' : 's'}`);
          if (Object.keys(data.settings).length) bits.push('settings');
          applyLoaded(loaded, {
            projectName: file.name.replace(/^.*[\\/]/, '').replace(/\.(3mf|meshslice|json)$/i, '') || 'project',
            dirty: true,
            notice: `Opened 3MF project: ${file.name} (${bits.join(', ')})`,
          });
          clearRecoveryCopy();
          if (errors.length) {
            set({
              notice: {
                kind: forSlice ? 'warning' : 'error',
                text: `${forSlice ? 'Some objects could not be sliced' : 'Some objects could not be imported'}: ${errors.join('; ')}`,
                ...(fix ? { fix } : {}),
              },
            });
          }
        } catch (err) {
          set({
            notice: { kind: 'error', text: `Could not open the 3MF file: ${err instanceof Error ? err.message : String(err)}` },
          });
        }
      }),
  };
}
