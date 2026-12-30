// Store actions for adding primitives and importing models and 3MF projects.
import type { Manifold } from 'manifold-3d';
import { isStepExt, type StepPart } from '../core/step';
import { isScadExt } from '../core/scad';
import { SVG_DEFAULT_DEPTH, SVG_DEFAULT_WIDTH, svgToManifold } from '../core/svg';
import type { LoadedProject } from '../core/project';
import { DEFAULT_SETTINGS, objectSettingsFrom, type ObjectSettings, type PrintSettings } from '../core/types';
import { closeMeshes, read3mf, readModelFile, solidsOf3mf, type Read3mf } from './mesh-client';
import { basePrimitive, objectFromWorld, SHAPE_LABELS, worldManifold } from './scene';
import { PALETTE, uid, plateUid, type AppState, type Notice, type SceneObject } from './store-types';
import { repairSummary, sceneObjectFrom3mf } from './store-helpers';
import { clearRecoveryCopy } from './recovery';
import { exactParts, linkPart } from './cad-objects';
import type { CadPart } from '../core/cadPart';
import type { StoreApi } from './store-core';

/** Tie imported role parts to the printed model that came from the same 3MF object. */
function link3mfHosts(entries: { obj: SceneObject; hostKey?: string }[]): void {
  const hostByKey = new Map<string, string>();
  for (const e of entries) {
    if (!e.obj.negative && !e.obj.modifier && e.hostKey && !hostByKey.has(e.hostKey)) hostByKey.set(e.hostKey, e.obj.id);
  }
  for (const e of entries) {
    if (!e.obj.negative && !e.obj.modifier) continue;
    const hostId = e.hostKey ? hostByKey.get(e.hostKey) : undefined;
    if (hostId) e.obj.hostId = hostId;
  }
}

/** Show that a file is being read when it takes more than a moment. The window stays usable for the rest. */
async function whileReading<T>(c: StoreApi, work: () => Promise<T>): Promise<T> {
  const text = 'Reading the model…';
  let shown = false;
  const timer = setTimeout(() => {
    if (c.get().busy) return;
    shown = true;
    c.set({ busy: true, busyText: text });
  }, 250);
  try {
    return await work();
  } finally {
    clearTimeout(timer);
    if (shown && c.get().busyText === text) c.set({ busy: false, busyText: '' });
  }
}

export function createImportActions(c: StoreApi): Pick<AppState, 'addShape' | 'importFiles' | 'import3mfProject' | 'importSvg'> {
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

    importFiles: (files) =>
      whileReading(c, async () => {
        const st = get();
        const added: SceneObject[] = [];
        const errors: string[] = [];
        const repairedNotes: string[] = [];
        const noteParts: string[] = [];
        /** Import one triangle mesh with the shared repair, size and placement checks. */
        const importMesh = async (sourceName: string, objectName: string, bytes: Uint8Array, ext: string) => {
          try {
            const solid = await readModelFile({ name: sourceName, ext, data: bytes });
            if (!solid) {
              errors.push(`${sourceName}: not a closed solid (the mesh has holes that could not be repaired)`);
              return;
            }
            const fix = repairSummary(solid);
            if (fix) repairedNotes.push(`${sourceName}: ${fix}`);
            const m = solid.manifold;
            const bb = m.boundingBox();
            const live = get();
            if (
              bb.max[0] - bb.min[0] > live.settings.bedX ||
              bb.max[1] - bb.min[1] > live.settings.bedY ||
              bb.max[2] - bb.min[2] > live.settings.bedZ
            ) {
              errors.push(
                `${sourceName}: larger than the build volume (${live.settings.bedX} × ${live.settings.bedY} × ${live.settings.bedZ} mm)`,
              );
              return;
            }
            const color = PALETTE[(live.objects.length + added.length) % PALETTE.length];
            // objectFromWorld centres the geometry, so the object lands on the plate centre.
            const obj: SceneObject = objectFromWorld(objectName, m, color, uid());
            obj.position = [live.settings.bedX / 2, live.settings.bedY / 2, 0];
            added.push(obj);
          } catch (err) {
            errors.push(`${sourceName}: ${err instanceof Error ? err.message : String(err)}`);
          }
        };
        // Parse 3MF files first. Every 3MF adds its models to the current plate and keeps the work already there.
        const parsed3mf = new Map<(typeof files)[number], Read3mf>();
        for (const f of files) {
          if (f.ext.toLowerCase() !== '3mf') continue;
          try {
            parsed3mf.set(f, await read3mf(f));
          } catch (err) {
            errors.push(`${f.name}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        for (const f of files) {
          const ext = f.ext.toLowerCase();
          // STEP and OpenSCAD files run after the other files are in.
          if (isStepExt(ext) || isScadExt(ext)) continue;
          if (ext === '3mf') {
            const read = parsed3mf.get(f);
            if (!read) continue;
            const parsed = read.file;
            const objs: SceneObject[] = [];
            const hostEntries: { obj: SceneObject; hostKey?: string }[] = [];
            let paints = 0;
            let supports = 0;
            for (const [i, o] of parsed.objects.entries()) {
              try {
                const solid = read.solids[i];
                if (!solid) {
                  errors.push(`${f.name}: ${o.name || 'Object'} is not a closed solid (the mesh has holes that could not be repaired)`);
                  continue;
                }
                const fix = repairSummary(solid);
                if (fix) repairedNotes.push(`${f.name}: ${fix}`);
                const bb = solid.manifold.boundingBox();
                if (
                  bb.max[0] - bb.min[0] > st.settings.bedX ||
                  bb.max[1] - bb.min[1] > st.settings.bedY ||
                  bb.max[2] - bb.min[2] > st.settings.bedZ
                ) {
                  errors.push(
                    `${f.name}: ${o.name || 'Object'} is larger than the build volume (${st.settings.bedX} × ${st.settings.bedY} × ${st.settings.bedZ} mm)`,
                  );
                  continue;
                }
                const obj = sceneObjectFrom3mf(o, solid, uid());
                if (o.settings && Object.keys(o.settings).length) {
                  const baseObj = objectSettingsFrom(st.settings);
                  const merged = { ...baseObj, ...o.settings };
                  if ((Object.keys(baseObj) as (keyof ObjectSettings)[]).some((k) => merged[k] !== baseObj[k])) obj.settings = merged;
                }
                paints += obj.paint?.length ?? 0;
                supports += obj.supportPaint?.length ?? 0;
                objs.push(obj);
                hostEntries.push({ obj, hostKey: o.hostKey });
              } catch (err) {
                errors.push(`${f.name}: ${err instanceof Error ? err.message : String(err)}`);
              }
            }
            link3mfHosts(hostEntries);
            if (objs.length) {
              // Put the imported models on the plate as one group, keeping their spacing. An empty plate gets the
              // group in the middle; when models are already there, the group goes to the first free spot in rows.
              let minX = Infinity;
              let minY = Infinity;
              let minZ = Infinity;
              let maxX = -Infinity;
              let maxY = -Infinity;
              for (const o of objs) {
                const bb = o.manifold.boundingBox();
                minX = Math.min(minX, bb.min[0] + o.position[0]);
                maxX = Math.max(maxX, bb.max[0] + o.position[0]);
                minY = Math.min(minY, bb.min[1] + o.position[1]);
                maxY = Math.max(maxY, bb.max[1] + o.position[1]);
                minZ = Math.min(minZ, bb.min[2] + o.position[2]);
              }
              const live = get();
              const groupW = maxX - minX;
              const groupD = maxY - minY;
              let dx = live.settings.bedX / 2 - (minX + maxX) / 2;
              let dy = live.settings.bedY / 2 - (minY + maxY) / 2;
              if (live.objects.length > 0) {
                const gap = 8;
                const margin = 8;
                const occupied = live.objects.map((o) => worldManifold(o).boundingBox());
                let found = false;
                for (let y = margin; !found && y + groupD <= live.settings.bedY - margin + 1e-6; y += groupD + gap) {
                  for (let x = margin; x + groupW <= live.settings.bedX - margin + 1e-6; x += groupW + gap) {
                    const box = { minX: x, maxX: x + groupW, minY: y, maxY: y + groupD };
                    const hit = occupied.some(
                      (bb) =>
                        box.minX < bb.max[0] - 1e-6 &&
                        box.maxX > bb.min[0] + 1e-6 &&
                        box.minY < bb.max[1] - 1e-6 &&
                        box.maxY > bb.min[1] + 1e-6,
                    );
                    if (hit) continue;
                    dx = x - minX;
                    dy = y - minY;
                    found = true;
                    break;
                  }
                }
              }
              for (const o of objs) o.position = [o.position[0] + dx, o.position[1] + dy, o.position[2] - minZ];
              added.push(...objs);
              if (parsed.kind === 'project') noteParts.push('models added to the current plate');
              if (paints > 0) noteParts.push(`${paints} paint color${paints === 1 ? '' : 's'} kept`);
              if (supports > 0) noteParts.push(`${supports} support paint area${supports === 1 ? '' : 's'} kept`);
            }
            continue;
          }
          if (ext === 'svg') {
            // SVG logos become one extruded solid with the default width and thickness.
            try {
              const solid = svgToManifold(new TextDecoder().decode(f.data), {
                width: SVG_DEFAULT_WIDTH,
                depth: SVG_DEFAULT_DEPTH,
              });
              const live = get();
              const bb = solid.boundingBox();
              if (bb.max[0] - bb.min[0] > live.settings.bedX || bb.max[1] - bb.min[1] > live.settings.bedY) {
                solid.delete();
                errors.push(`${f.name}: larger than the build volume. Make the logo smaller in a vector editor.`);
                continue;
              }
              const color = PALETTE[(live.objects.length + added.length) % PALETTE.length];
              const obj: SceneObject = objectFromWorld(f.name.replace(/\.[^.]+$/, '') || 'Logo', solid, color, uid());
              obj.position = [live.settings.bedX / 2, live.settings.bedY / 2, 0];
              added.push(obj);
            } catch (err) {
              errors.push(`${f.name}: ${err instanceof Error ? err.message : String(err)}`);
            }
            continue;
          }
          await importMesh(f.name, f.name.replace(/\.[^.]+$/, ''), f.data, ext);
        }
        // STEP files: the CAD reader is async. Each solid body becomes one object.
        for (const f of files) {
          if (!isStepExt(f.ext)) continue;
          try {
            const res = await window.api.parseStep(f.name, f.data);
            if (!res.ok || !res.parts) throw new Error(res.error || 'The STEP file could not be read.');
            const parts: StepPart[] = res.parts;
            // The CAD engine reads the same solids with their true curves, so they can get new steps.
            const exact = await exactParts(parts, f.data, f.name);
            const flat = parts.filter((_, i) => !exact[i]);
            const closed = new Map((await closeMeshes(flat.map((p) => p.positions))).map((solid, i) => [flat[i], solid]));
            const solids: { name: string; manifold: Manifold; cx: number; cy: number; cad?: CadPart }[] = [];
            for (const [i, part] of parts.entries()) {
              const solid = exact[i] ?? closed.get(part);
              if (!solid) {
                errors.push(`${f.name}: ${part.name} is not a closed solid (the mesh has holes that could not be repaired)`);
                continue;
              }
              const fix = 'repaired' in solid ? repairSummary(solid) : '';
              if (fix) repairedNotes.push(`${f.name} (${part.name}): ${fix}`);
              const bb = solid.manifold.boundingBox();
              const cfg = get().settings;
              if (bb.max[0] - bb.min[0] > cfg.bedX || bb.max[1] - bb.min[1] > cfg.bedY || bb.max[2] - bb.min[2] > cfg.bedZ) {
                errors.push(`${f.name}: ${part.name} is larger than the build volume (${cfg.bedX} × ${cfg.bedY} × ${cfg.bedZ} mm)`);
                continue;
              }
              solids.push({
                name: part.name,
                manifold: solid.manifold,
                cx: (bb.min[0] + bb.max[0]) / 2,
                cy: (bb.min[1] + bb.max[1]) / 2,
                cad: exact[i]?.cad,
              });
            }
            if (solids.length === 0) continue;
            // Center the whole file on the bed and keep the layout between its parts.
            let minX = Infinity;
            let maxX = -Infinity;
            let minY = Infinity;
            let maxY = -Infinity;
            let minZ = Infinity;
            let maxZ = -Infinity;
            for (const s of solids) {
              const bb = s.manifold.boundingBox();
              if (bb.min[0] < minX) minX = bb.min[0];
              if (bb.max[0] > maxX) maxX = bb.max[0];
              if (bb.min[1] < minY) minY = bb.min[1];
              if (bb.max[1] > maxY) maxY = bb.max[1];
              if (bb.min[2] < minZ) minZ = bb.min[2];
              if (bb.max[2] > maxZ) maxZ = bb.max[2];
            }
            const cur = get();
            if (maxX - minX > cur.settings.bedX || maxY - minY > cur.settings.bedY || maxZ - minZ > cur.settings.bedZ) {
              errors.push(
                `${f.name}: the parts together are larger than the build volume (${cur.settings.bedX} × ${cur.settings.bedY} × ${cur.settings.bedZ} mm)`,
              );
              continue;
            }
            const groupCx = (minX + maxX) / 2;
            const groupCy = (minY + maxY) / 2;
            for (const s of solids) {
              const color = PALETTE[(cur.objects.length + added.length) % PALETTE.length];
              const obj: SceneObject = objectFromWorld(s.name, s.manifold, color, uid());
              if (s.cad) linkPart(obj, s.cad, s.manifold);
              obj.position = [cur.settings.bedX / 2 + (s.cx - groupCx), cur.settings.bedY / 2 + (s.cy - groupCy), 0];
              added.push(obj);
            }
          } catch (err) {
            errors.push(`${f.name}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        // OpenSCAD files: render to STL with the OpenSCAD program, then import the mesh.
        for (const f of files) {
          if (!isScadExt(f.ext)) continue;
          try {
            const cur = get();
            const res = await window.api.renderScad({
              program: cur.openScadPath,
              sourcePath: f.path,
              name: f.name,
              data: f.data,
              params: cur.openScadParams,
            });
            if (!res.ok || !res.stl) throw new Error(res.error || 'OpenSCAD did not make a mesh.');
            const bytes = res.stl instanceof Uint8Array ? res.stl : new Uint8Array(res.stl);
            await importMesh(f.name, f.name.replace(/\.scad$/i, ''), bytes, 'stl');
          } catch (err) {
            errors.push(`${f.name}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        const info = repairedNotes.length
          ? `Repaired on import — ${repairedNotes.join('; ')}${noteParts.length ? `; ${noteParts.join('; ')}` : ''}`
          : noteParts.join('; ');
        const notice: Notice | null = errors.length
          ? { kind: 'error', text: [...errors, ...(info ? [info] : [])].join('\n') }
          : info
            ? { kind: 'info', text: info }
            : null;
        if (added.length) {
          addObjects(get(), added, { notice });
        } else if (notice) {
          set({ notice });
        }
      }),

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

    import3mfProject: (file, parsedInput) =>
      whileReading(c, async () => {
        try {
          const st = get();
          const { file: data, solids } = parsedInput ? await solidsOf3mf(parsedInput) : await read3mf(file);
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
              errors.push(`${o.name || 'Object'}: not a closed solid`);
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
          if (total === 0) throw new Error(errors.length ? errors.join('; ') : 'The 3MF file has no models.');
          // Ask only after the file proves usable, so a bad file never offers to throw work away.
          if (st.dirty && !(await window.api.confirmDiscard('Open this 3MF project and lose the unsaved changes?'))) return;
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
            set({ notice: { kind: 'error', text: `Some objects could not be imported: ${errors.join('; ')}` } });
          }
        } catch (err) {
          set({
            notice: { kind: 'error', text: `Could not open the 3MF file: ${err instanceof Error ? err.message : String(err)}` },
          });
        }
      }),
  };
}
