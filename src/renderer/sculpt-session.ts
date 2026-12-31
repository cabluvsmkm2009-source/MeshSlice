// The sculpt session that runs now: its voxel grid, detail layers and the grids of the undo steps.
import type { Vec3 } from '../core/types';
import { resampleSculptMask, type SculptGrid } from '../core/sculpt';
import type { Snapshot } from './state/scene';

/** One captured detail layer: the grid difference that the layer adds to the base shape. */
export interface SculptDetailState {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
  delta: Float32Array;
}

/** Live sculpt session: the voxel grid, layers and the model it belongs to. Null when sculpt is off. */
export interface SculptSession {
  objectId: string;
  grid: SculptGrid;
  lastPoint: Vec3 | null;
  /** True from the first changed dab of a stroke until the pointer lifts. */
  strokeOpen: boolean;
  /** Grid values at the start of the session (or after the last remesh). */
  baseValues: Float32Array;
  /** Current shape minus the base and the visible detail layers. */
  working: Float32Array;
  layers: SculptDetailState[];
  /** Centre of the symmetry planes in plate coordinates. */
  symmetryCenter: Vec3;
}

let sculptSession: SculptSession | null = null;

export function currentSculptSession(): SculptSession | null {
  return sculptSession;
}

/** Start with this session, or with none. */
export function setSculptSession(session: SculptSession | null): void {
  sculptSession = session;
}

/** Recompute the working shape difference after a stroke or an undo. */
export function syncSculptWorking(session: SculptSession): void {
  const { grid, baseValues, layers, working } = session;
  const visible = layers.filter((l) => l.visible);
  for (let i = 0; i < grid.values.length; i++) {
    let v = grid.values[i] - baseValues[i];
    for (const l of visible) v -= l.delta[i] * l.opacity;
    working[i] = v;
  }
}

/** Rebuild grid values from base + working + visible detail layers. */
export function composeSculptGrid(session: SculptSession): void {
  const { grid, baseValues, layers, working } = session;
  const cap = 4 * grid.voxel;
  const visible = layers.filter((l) => l.visible);
  for (let i = 0; i < grid.values.length; i++) {
    let v = baseValues[i] + working[i];
    for (const l of visible) v += l.delta[i] * l.opacity;
    grid.values[i] = Math.max(-cap, Math.min(cap, v));
  }
}

/** Make a fresh session grid from a remeshed solid and keep any mask paint. */
export function resetSculptBase(session: SculptSession, grid: SculptGrid, center: Vec3, keepMask: boolean): void {
  if (keepMask) resampleSculptMask(session.grid, grid);
  session.grid = grid;
  session.baseValues = grid.values.slice();
  session.working = new Float32Array(grid.values.length);
  session.layers = [];
  session.symmetryCenter = center;
  session.lastPoint = null;
  session.strokeOpen = false;
}

/**
 * Voxel grid values for undo snapshots made inside a sculpt session.
 * A stroke pushes a snapshot of the model before it; this map holds the matching grid before it.
 * Weak so old history entries do not keep grid copies alive.
 */
let sculptGrids = new WeakMap<Snapshot, Float32Array>();

/** Keep the grid that belongs to an undo snapshot. */
export function rememberSculptGrid(snapshot: Snapshot, grid: Float32Array): void {
  sculptGrids.set(snapshot, grid);
}

/** The grids no longer fit, for example after a remesh. */
export function forgetSculptGrids(): void {
  sculptGrids = new WeakMap();
}

/** For tests: the active sculpt grid, or null. */
export function activeSculptGrid(): SculptGrid | null {
  return sculptSession?.grid ?? null;
}

/** Drop the live sculpt grid. Call when the tool ends, Undo/Redo leaves sculpt or another project loads. */
export function clearSculptSession(): void {
  sculptSession = null;
  sculptGrids = new WeakMap();
}

/** Current sculpt layer list for the UI, or an empty list when sculpt is off. */
export function activeSculptLayers(): { id: string; name: string; visible: boolean; opacity: number }[] {
  return (sculptSession?.layers ?? []).map(({ id, name, visible, opacity }) => ({ id, name, visible, opacity }));
}

/**
 * Undo or Redo step while a sculpt session is live. current gets the grid at that moment;
 * when target has a saved grid, the session grid goes back to it and true is returned.
 * False means the step is outside the strokes of this session (for example the start remesh).
 */
export function sculptHistoryStep(target: Snapshot, current: Snapshot): boolean {
  const session = sculptSession;
  if (!session) return false;
  sculptGrids.set(current, session.grid.values.slice());
  const grid = sculptGrids.get(target);
  if (!grid || grid.length !== session.grid.values.length) return false;
  session.grid.values.set(grid);
  // Undo steps do not carry layer data. Start a fresh base at the restored shape and drop the layer list.
  session.baseValues = session.grid.values.slice();
  session.working = new Float32Array(session.grid.values.length);
  session.layers = [];
  session.lastPoint = null;
  session.strokeOpen = false;
  return true;
}
