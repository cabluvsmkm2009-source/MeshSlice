// Live warning for models that are off the print plate, and the moves that put them back inside.
import { bedFit, type BedFit, TOO_BIG_HINT } from '../core/plate';
import type { PrintSettings, Vec3 } from '../core/types';
import { worldBox, worldManifold } from './scene';
import type { Notice, SceneObject, TransformUpdate } from './store-types';

/** Move the visible models that fit the bed back inside it, together with their negative and modifier parts. */
export function bedMoves(objects: SceneObject[], settings: PrintSettings): TransformUpdate[] {
  const { bedX, bedY, bedZ } = settings;
  const deltas = new Map<string, Vec3>();
  for (const o of objects) {
    if (!o.visible || o.blocker || o.negative || o.modifier) continue;
    const bb = worldManifold(o).boundingBox();
    if (bedFit(bb, settings) === 'big') continue;
    let dx = 0;
    let dy = 0;
    let dz = 0;
    if (bb.min[0] < 0) dx = -bb.min[0];
    else if (bb.max[0] > bedX) dx = bedX - bb.max[0];
    if (bb.min[1] < 0) dy = -bb.min[1];
    else if (bb.max[1] > bedY) dy = bedY - bb.max[1];
    if (bb.min[2] < 0 || bb.max[2] > bedZ) dz = -bb.min[2];
    if (dx !== 0 || dy !== 0 || dz !== 0) deltas.set(o.id, [dx, dy, dz]);
  }
  const updates: TransformUpdate[] = [];
  for (const o of objects) {
    const d = deltas.get(o.id) ?? ((o.negative || o.modifier) && o.hostId ? deltas.get(o.hostId) : undefined);
    if (!d) continue;
    updates.push({ id: o.id, position: [o.position[0] + d[0], o.position[1] + d[1], o.position[2] + d[2]] });
  }
  return updates;
}

function fitOf(o: SceneObject, s: PrintSettings): BedFit {
  if (!o.manifold || o.manifold.isEmpty()) return 'inside';
  // The transformed local box is cheap and safe: when it fits, the solid fits.
  if (bedFit(worldBox(o), s) === 'inside') return 'inside';
  // The box corners can cross a bed edge when a turned model stays inside. Check the solid then.
  return bedFit(worldManifold(o).boundingBox(), s);
}

/** Short list of model names for the warning text; a repeated name gets a count. */
function modelList(names: string[]): string {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  const rows = [...counts].map(([name, n]) => (n > 1 ? `${n} × ${name}` : name));
  if (rows.length <= 3) return rows.join(', ');
  return `${rows.slice(0, 3).join(', ')} and more`;
}

/** Bottom-bar warning when a model is off the plate or too big, with the move fix when it fits. */
export function plateWarningNotice(objects: SceneObject[], settings: PrintSettings): Notice | null {
  const off: string[] = [];
  const big: string[] = [];
  for (const o of objects) {
    if (!o.visible || o.blocker || o.negative || o.modifier) continue;
    const fit = fitOf(o, settings);
    if (fit === 'off') off.push(o.name);
    else if (fit === 'big') big.push(o.name);
  }
  if (off.length === 0 && big.length === 0) return null;
  const dims = `${settings.bedX} × ${settings.bedY} × ${settings.bedZ} mm`;
  const parts: string[] = [];
  if (off.length > 0) {
    parts.push(
      off.length === 1
        ? `${off[0]} is off the print plate (${dims}).`
        : `${off.length} models are off the print plate (${dims}): ${modelList(off)}.`,
    );
  }
  if (big.length > 0) {
    const hint = big.length === 1 ? TOO_BIG_HINT : 'Scale them down or pick a larger printer.';
    parts.push(
      big.length === 1
        ? `${big[0]} is too big for the build volume (${dims}). ${hint}`
        : `${big.length} models are too big for the build volume (${dims}): ${modelList(big)}. ${hint}`,
    );
  }
  return {
    kind: 'warning',
    text: parts.join(' '),
    source: 'off-plate',
    ...(off.length > 0 ? { fix: { kind: 'place-on-bed' as const, label: 'Move onto plate' } } : {}),
  };
}

/** True for the live warning that follows the models on the plate. */
export function isPlateWarning(notice: Notice | null): boolean {
  return notice?.source === 'off-plate';
}
