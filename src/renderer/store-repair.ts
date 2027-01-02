// Store actions that check and repair meshes, with their progress in the Repair panel.
import { trianglesOfManifold } from '../core/direct';
import { meshProblemParts, type MeshReport, type RepairInfo, type RepairOptions } from '../core/repair';
import { meshReports, repairMeshes } from './mesh-client';
import { worldManifold } from './scene';
import { seatedObject, type StoreApi } from './store-core';
import { repairFixLines, repairSummary, staleSlice } from './store-helpers';
import type { AppState, RepairStatus, SceneObject } from './store-types';

/** What to try when a mesh cannot be repaired even after welding or a new surface. */
const REPAIR_FAIL_HINT = 'Try Weld cracks or Rebuild surface in the Repair panel.';

/** Text of the status line while a repair runs, by repair option. */
function repairModeLabel(options?: RepairOptions): string {
  if (options?.rebuild) return 'Building a new surface…';
  if (options?.weld && options.weld > 0) return `Welding cracks up to ${options.weld} mm and repairing…`;
  return 'Repairing the mesh…';
}

export function createRepairActions(c: StoreApi): Pick<AppState, 'checkRepairMesh' | 'repairMesh' | 'repairAllMeshes'> {
  const { set, get, replaceWorld, hist } = c;
  /** Only the newest check or repair may update the panel. */
  let runToken = 0;
  const selectedObject = (): SceneObject | undefined => {
    const st = get();
    return st.objects.find((o) => o.id === st.selectedId);
  };
  /** End a running check or repair when its model changed, so the panel does not stay busy. */
  const settle = (base: { objectId: string; name: string }, label: string): void => {
    set({ repairStatus: { ...base, phase: 'done', label, fraction: null } });
  };
  const reportOf = (report: MeshReport, obj: SceneObject): RepairStatus => ({
    objectId: obj.id,
    name: obj.name,
    phase: 'done',
    label: report.ok ? 'Mesh is clean — no repair needed.' : `Problems found: ${meshProblemParts(report).join(', ')}.`,
    fraction: null,
    report,
    ...(report.ok ? { clean: true } : {}),
  });
  /** Repair one soup, verify the result with the mesh check, and retry with a new surface if the result still fails. */
  const repairVerified = async (soup: Float32Array, options?: RepairOptions): Promise<{ solid: RepairInfo; now: MeshReport } | null> => {
    const attempts: RepairOptions[] = [options ?? {}];
    if (!options?.rebuild) attempts.push({ ...(options?.weld ? { weld: options.weld } : {}), rebuild: true });
    for (const attempt of attempts) {
      const [solid] = await repairMeshes([soup], attempt);
      if (!solid) continue;
      const [now] = await meshReports([solid.manifold]);
      if (now.ok) return { solid, now };
      solid.manifold.delete();
    }
    return null;
  };
  return {
    checkRepairMesh: async (id) => {
      const obj = selectedObject();
      if (!obj || obj.id !== id || obj.blocker) return;
      const run = ++runToken;
      const prev = get().repairStatus;
      const checking: RepairStatus = {
        objectId: id,
        name: obj.name,
        phase: 'checking',
        label: 'Checking the mesh…',
        fraction: null,
        ...(prev?.objectId === id && prev.report ? { report: prev.report } : {}),
      };
      set({ repairStatus: checking });
      const [report] = await meshReports([worldManifold(obj)]);
      // A newer check or repair took over, so this result is old.
      if (run !== runToken) return;
      if (get().objects.find((o) => o.id === id) !== obj) {
        settle({ objectId: id, name: obj.name }, 'The model changed during the check. Check again.');
        return;
      }
      set({ repairStatus: reportOf(report, obj) });
    },

    repairMesh: async (id, options) => {
      const obj = selectedObject();
      if (!obj || obj.id !== id || obj.blocker) return;
      const run = ++runToken;
      const prev = get().repairStatus;
      const base = { objectId: id, name: obj.name };
      const checking: RepairStatus = {
        ...base,
        phase: 'checking',
        label: 'Checking the mesh…',
        fraction: null,
        ...(prev?.objectId === id && prev.report ? { report: prev.report } : {}),
      };
      set({ repairStatus: checking });
      const world = worldManifold(obj);
      const [report] = await meshReports([world]);
      if (run !== runToken) return;
      const changed = (): boolean => get().objects.find((o) => o.id === id) !== obj;
      if (changed()) {
        settle(base, 'The model changed during the check. Check again.');
        return;
      }
      // Weld and rebuild are explicit choices, so they also run on a mesh that passes the check.
      const explicit = !!options?.rebuild || (options?.weld ?? 0) > 0;
      if (report.ok && !explicit) {
        const pieces = `${report.shells} ${report.shells === 1 ? 'piece' : 'pieces'}`;
        set({
          repairStatus: { ...base, phase: 'done', label: 'Mesh is clean — no repair needed.', fraction: null, report, clean: true },
          notice: {
            kind: 'info',
            text: `${obj.name}: mesh is watertight (${report.triangles} triangles, ${pieces}). No repair needed.`,
          },
        });
        return;
      }
      const repairing: RepairStatus = { ...base, phase: 'repairing', label: repairModeLabel(options), fraction: null, report };
      set({ repairStatus: repairing });
      const repaired = await repairVerified(trianglesOfManifold(world), options);
      if (run !== runToken) {
        repaired?.solid.manifold.delete();
        return;
      }
      if (changed()) {
        repaired?.solid.manifold.delete();
        settle(base, 'The model changed during the check. Check again.');
        return;
      }
      if (!repaired) {
        const parts = meshProblemParts(report);
        const detail = parts.length ? ` (${parts.join(', ')})` : '';
        set({
          repairStatus: { ...base, phase: 'error', label: `Cannot repair the mesh${detail}.`, fraction: 1, report },
          notice: { kind: 'error', text: `${obj.name}: cannot repair the mesh${detail}. ${REPAIR_FAIL_HINT}` },
        });
        return;
      }
      const { solid, now } = repaired;
      const fixed = repairFixLines(solid);
      if (report.ok && fixed.length === 0) {
        solid.manifold.delete();
        const pieces = `${report.shells} ${report.shells === 1 ? 'piece' : 'pieces'}`;
        set({
          repairStatus: { ...base, phase: 'done', label: 'Mesh is clean — no repair needed.', fraction: null, report, clean: true },
          notice: {
            kind: 'info',
            text: `${obj.name}: mesh is watertight (${report.triangles} triangles, ${pieces}). No repair needed.`,
          },
        });
        return;
      }
      const summary = repairSummary(solid);
      const detail = summary && summary !== 'mesh repaired' ? summary : '';
      replaceWorld(id, solid.manifold);
      set({
        repairStatus: {
          ...base,
          phase: 'done',
          label: 'Mesh repaired.',
          fraction: 1,
          report: now,
          fixed,
        },
        notice: { kind: 'info', text: detail ? `${obj.name}: mesh repaired — ${detail}.` : `${obj.name}: mesh repaired.` },
      });
    },

    repairAllMeshes: async (options) => {
      const st = get();
      const items = st.objects
        .filter((o) => o.visible && !o.blocker && !o.negative && !o.modifier)
        .map((o) => ({ o, world: worldManifold(o) }));
      if (items.length === 0) {
        set({ notice: { kind: 'error', text: 'There are no visible models to repair on this plate.' } });
        return;
      }
      const run = ++runToken;
      const anchor = st.objects.find((o) => o.id === st.selectedId) ?? items[0].o;
      const base = { objectId: anchor.id, name: anchor.name };
      const originals = new Map(items.map((x) => [x.o.id, x.o]));
      const changed = (): boolean => get().objects.some((o) => originals.get(o.id) !== o);
      const checking: RepairStatus = {
        ...base,
        phase: 'checking',
        label: `Checking ${items.length} model${items.length === 1 ? '' : 's'}…`,
        fraction: 0.05,
      };
      set({ repairStatus: checking });
      const reports = await meshReports(items.map((x) => x.world));
      if (run !== runToken) return;
      if (changed()) {
        settle(base, 'The plate changed during the check. Check again.');
        return;
      }
      const broken = items.map((x, i) => ({ ...x, report: reports[i] })).filter((x) => !x.report.ok);
      const anchorIndex = items.findIndex((x) => x.o.id === anchor.id);
      if (broken.length === 0) {
        set({
          repairStatus: {
            ...base,
            phase: 'done',
            label: `All ${items.length} model${items.length === 1 ? ' is' : 's are'} clean — no repair needed.`,
            fraction: 1,
            report: reports[anchorIndex] ?? reports[0],
            clean: true,
          },
          notice: {
            kind: 'info',
            text:
              items.length === 1
                ? `${items[0].o.name}: mesh is watertight. No repair needed.`
                : `All ${items.length} models are watertight. No repair needed.`,
          },
        });
        return;
      }
      const fixes: { id: string; name: string; object: SceneObject; summary: string }[] = [];
      const failed: string[] = [];
      const discardFixes = (): void => {
        for (const f of fixes) f.object.manifold.delete();
        fixes.length = 0;
      };
      for (const [i, x] of broken.entries()) {
        set({
          repairStatus: {
            ...base,
            phase: 'repairing',
            label: `Repairing ${x.o.name} (${i + 1} of ${broken.length})…`,
            fraction: 0.1 + (0.85 * i) / broken.length,
            ...(x.o.id === anchor.id ? { report: x.report } : {}),
          },
        });
        const repaired = await repairVerified(trianglesOfManifold(x.world), options);
        if (run !== runToken) {
          repaired?.solid.manifold.delete();
          discardFixes();
          return;
        }
        if (get().objects.find((o) => o.id === x.o.id) !== originals.get(x.o.id)) continue;
        if (!repaired) {
          const parts = meshProblemParts(x.report);
          failed.push(`${x.o.name}${parts.length ? ` (${parts.join(', ')})` : ''}`);
          continue;
        }
        fixes.push({
          id: x.o.id,
          name: x.o.name,
          object: seatedObject(x.o, repaired.solid.manifold),
          summary: repairSummary(repaired.solid) || meshProblemParts(x.report).join(', ') || 'mesh repaired',
        });
      }
      const liveNow = () => fixes.filter((f) => get().objects.find((o) => o.id === f.id) === originals.get(f.id));
      const fresh = new Map<string, MeshReport>();
      const checkList = liveNow();
      if (checkList.length > 0) {
        const found = await meshReports(checkList.map((f) => worldManifold(f.object)));
        if (run !== runToken) {
          discardFixes();
          return;
        }
        checkList.forEach((f, i) => fresh.set(f.id, found[i]));
      }
      const live = liveNow();
      const cur = get();
      const fixedLines = live.map((f) => `${f.name}: ${f.summary}`);
      const next = cur.objects.map((o) => live.find((f) => f.id === o.id)?.object ?? o);
      const didChange = next.some((o, i) => o !== cur.objects[i]);
      const cleanCount = items.length - broken.length;
      const label =
        failed.length === 0
          ? `Repaired ${fixedLines.length} of ${items.length} model${items.length === 1 ? '' : 's'}${cleanCount > 0 ? `; ${cleanCount} already clean` : ''}.`
          : fixedLines.length === 0
            ? `Cannot repair ${failed.length} model${failed.length === 1 ? '' : 's'}.`
            : `Repaired ${fixedLines.length} of ${items.length} models; ${failed.length} failed.`;
      const report = fresh.get(anchor.id) ?? (anchorIndex >= 0 ? reports[anchorIndex] : reports[0]);
      set({
        ...(didChange ? { ...hist(cur), ...staleSlice(cur), objects: next, directSelection: null } : {}),
        repairStatus: {
          ...base,
          phase: failed.length > 0 ? 'error' : 'done',
          label,
          fraction: 1,
          ...(report ? { report } : {}),
          ...(fixedLines.length > 0 ? { fixed: fixedLines } : {}),
        },
        notice:
          failed.length > 0
            ? {
                kind: 'error',
                text: `${fixedLines.length > 0 ? `${fixedLines.join('; ')}. ` : ''}Cannot repair ${failed.join('; ')}. ${REPAIR_FAIL_HINT}`,
              }
            : { kind: 'info', text: `Mesh repaired — ${fixedLines.join('; ')}.` },
      });
    },
  };
}
