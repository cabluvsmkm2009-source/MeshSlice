// Store actions for importing model files.
import type { Manifold } from 'manifold-3d';
import { isStepExt, type StepPart } from '../core/step';
import type { PrintSettings } from '../core/types';
import { isScadExt } from '../core/scad';
import { SVG_DEFAULT_DEPTH, SVG_DEFAULT_WIDTH, svgToManifold } from '../core/svg';
import { objectSettingsFrom, type ObjectSettings } from '../core/types';
import { closeMeshes, read3mf, readModelFile, type Read3mf } from './mesh-client';
import { objectFromWorld, worldManifold } from './scene';
import { PALETTE, uid, type AppState, type ImportFile, type Notice, type NoticeFix, type SceneObject } from './store-types';
import { repairSummary, sceneObjectFrom3mf } from './store-helpers';
import { exactParts, linkPart } from './cad-objects';
import type { CadPart } from '../core/cadPart';
import type { StoreApi } from './store-core';

/** Tie imported role parts to the printed model that came from the same 3MF object. */
export function link3mfHosts(entries: { obj: SceneObject; hostKey?: string }[]): void {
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
export async function whileReading<T>(c: StoreApi, work: () => Promise<T>): Promise<T> {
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

interface PlateBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface GroupBounds {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
}

function plateBox(o: SceneObject): PlateBox {
  const b = worldManifold(o).boundingBox();
  return { x0: b.min[0], y0: b.min[1], x1: b.max[0], y1: b.max[1] };
}

function boxesOverlap(a: PlateBox, b: PlateBox): boolean {
  return a.x0 < b.x1 - 1e-6 && a.x1 > b.x0 + 1e-6 && a.y0 < b.y1 - 1e-6 && a.y1 > b.y0 + 1e-6;
}

/** Boxes of the models already on the plate that a new model must not overlap. */
function occupiedBoxes(objects: SceneObject[]): PlateBox[] {
  return objects.filter((o) => o.visible && !o.blocker && !o.negative && !o.modifier).map(plateBox);
}

/** Bounds of a group of objects as they sit in the plate now. */
function groupBounds(objects: SceneObject[]): GroupBounds {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const o of objects) {
    const bb = worldManifold(o).boundingBox();
    minX = Math.min(minX, bb.min[0]);
    maxX = Math.max(maxX, bb.max[0]);
    minY = Math.min(minY, bb.min[1]);
    maxY = Math.max(maxY, bb.max[1]);
    minZ = Math.min(minZ, bb.min[2]);
  }
  return { minX, minY, minZ, maxX, maxY };
}

/** First free spot in rows for a group of the given size, or null when it does not fit. */
function freeSpot(
  w: number,
  d: number,
  occupied: PlateBox[],
  settings: Pick<PrintSettings, 'bedX' | 'bedY'>,
): { x: number; y: number } | null {
  const margin = 8;
  const gap = 8;
  for (let y = margin; y + d <= settings.bedY - margin + 1e-6; y += d + gap) {
    for (let x = margin; x + w <= settings.bedX - margin + 1e-6; x += w + gap) {
      const box = { x0: x, y0: y, x1: x + w, y1: y + d };
      if (occupied.some((q) => boxesOverlap(box, q))) continue;
      return { x, y };
    }
  }
  return null;
}

/** Put a group of objects on a spot at its top-left corner, keeping their spacing, with the lowest point on the bed. */
function placeGroupAt(objects: SceneObject[], bounds: GroupBounds, spot: { x: number; y: number }): PlateBox {
  const dx = spot.x - bounds.minX;
  const dy = spot.y - bounds.minY;
  const dz = -bounds.minZ;
  for (const o of objects) o.position = [o.position[0] + dx, o.position[1] + dy, o.position[2] + dz];
  return { x0: spot.x, y0: spot.y, x1: spot.x + (bounds.maxX - bounds.minX), y1: spot.y + (bounds.maxY - bounds.minY) };
}

/** Place groups of objects in free spots, one after another, so they do not overlap each other or the plate. */
function placeGroups(
  groups: SceneObject[][],
  existing: SceneObject[],
  settings: Pick<PrintSettings, 'bedX' | 'bedY'>,
  centerFirstWhenEmpty: boolean,
): void {
  const occupied = occupiedBoxes(existing);
  for (const [i, objs] of groups.entries()) {
    if (objs.length === 0) continue;
    const bounds = groupBounds(objs);
    const w = bounds.maxX - bounds.minX;
    const d = bounds.maxY - bounds.minY;
    const centered = { x: settings.bedX / 2 - w / 2, y: settings.bedY / 2 - d / 2 };
    const spot = centerFirstWhenEmpty && i === 0 && occupied.length === 0 ? centered : (freeSpot(w, d, occupied, settings) ?? centered);
    occupied.push(placeGroupAt(objs, bounds, spot));
  }
}

export function createImportActions(c: StoreApi): Pick<AppState, 'importFiles'> {
  const { set, get, addObjects } = c;

  return {
    importFiles: (files, opts) =>
      whileReading(c, async () => {
        const st = get();
        const added: SceneObject[] = [];
        const errors: string[] = [];
        const repairedNotes: string[] = [];
        const noteParts: string[] = [];
        /** Open models that failed to close, kept for the Slice anyway option. */
        const openFiles: ImportFile[] = [];
        /** Groups of copies added by Slice anyway that still need a free spot on the plate. */
        const sliceGroups: SceneObject[][] = [];
        const forSlice = opts?.forSlice === true;
        /** Import one triangle mesh with the shared repair, size and placement checks. */
        const importMesh = async (sourceName: string, objectName: string, bytes: Uint8Array, ext: string, source?: { path?: string }) => {
          try {
            const solid = await readModelFile({ name: sourceName, ext, data: bytes }, forSlice ? { forSlice: true } : undefined);
            if (!solid) {
              errors.push(
                forSlice
                  ? `${sourceName}: could not make a closed solid to slice (the mesh has holes that cannot be closed)`
                  : `${sourceName}: not a closed solid (the mesh has holes that could not be repaired)`,
              );
              if (!forSlice)
                openFiles.push({ name: sourceName, ext, data: bytes, ...(source?.path ? { path: source.path } : {}), objectName });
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
            if (forSlice) sliceGroups.push([obj]);
          } catch (err) {
            errors.push(`${sourceName}: ${err instanceof Error ? err.message : String(err)}`);
          }
        };
        // Parse 3MF files first. Every 3MF adds its models to the current plate and keeps the work already there.
        const parsed3mf = new Map<(typeof files)[number], Read3mf>();
        for (const f of files) {
          if (f.ext.toLowerCase() !== '3mf') continue;
          try {
            parsed3mf.set(f, await read3mf(f, forSlice ? { forSlice: true } : undefined));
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
              if (forSlice && f.objectIndices && !f.objectIndices.includes(i)) continue;
              try {
                const solid = read.solids[i];
                if (!solid) {
                  errors.push(
                    forSlice
                      ? `${f.name}: ${o.name || 'Object'} could not make a closed solid to slice (the mesh has holes that cannot be closed)`
                      : `${f.name}: ${o.name || 'Object'} is not a closed solid (the mesh has holes that could not be repaired)`,
                  );
                  if (!forSlice) {
                    let pending = openFiles.find((x) => x.name === f.name && x.ext === '3mf' && x.data === f.data);
                    if (!pending) {
                      pending = { name: f.name, ext: '3mf', data: f.data, ...(f.path ? { path: f.path } : {}), objectIndices: [] };
                      openFiles.push(pending);
                    }
                    pending.objectIndices!.push(i);
                  }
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
              if (forSlice) {
                // Slice anyway places every new group in one pass after all files are read.
                added.push(...objs);
                sliceGroups.push(objs);
              } else {
                // Put the imported models on the plate as one group, keeping their spacing. An empty plate gets the
                // group in the middle; when models are already there, the group goes to the first free spot in rows.
                const live = get();
                placeGroups([objs], [...live.objects, ...added], live.settings, true);
                added.push(...objs);
              }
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
          await importMesh(f.name, f.objectName ?? f.name.replace(/\.[^.]+$/, ''), f.data, ext, f);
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
            await importMesh(f.name, f.name.replace(/\.scad$/i, ''), bytes, 'stl', f);
          } catch (err) {
            errors.push(`${f.name}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        if (forSlice && sliceGroups.length > 0) {
          const live = get();
          placeGroups(sliceGroups, live.objects, live.settings, false);
        }
        const info = repairedNotes.length
          ? `Repaired on import — ${repairedNotes.join('; ')}${noteParts.length ? `; ${noteParts.join('; ')}` : ''}`
          : noteParts.join('; ');
        const fix: NoticeFix | undefined =
          !forSlice && openFiles.length > 0 ? { kind: 'slice-anyway', label: 'Slice anyway', slice: true, files: openFiles } : undefined;
        const notice: Notice | null = errors.length
          ? { kind: 'error', text: [...errors, ...(info ? [info] : [])].join('\n'), ...(fix ? { fix } : {}) }
          : info
            ? { kind: 'info', text: info }
            : null;
        if (added.length) {
          addObjects(get(), added, { notice });
        } else if (notice) {
          set({ notice });
        }
      }),
  };
}
