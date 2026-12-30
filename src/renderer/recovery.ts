// Recovery copy of unsaved work: written in the background, read once at the next start.
import type { ProjectExtra } from '../core/project';
import { projectBytes } from './mesh-client';
import type { AppState } from './store-types';

// ---- Recovery copy of unsaved work ----

const RECOVERY_DELAY_MS = 2500;
/** Work without a pause is written too, this long after its first change. */
const RECOVERY_MAX_WAIT_MS = 10_000;

/** The store, set once by store.ts so this module has no import back to the store. */
interface RecoveryStore {
  getState: () => AppState;
  setState: (partial: Partial<AppState>) => void;
  subscribe: (listener: (s: AppState, prev: AppState) => void) => () => void;
}
let storeRef: RecoveryStore | null = null;

export function setRecoveryStore(store: RecoveryStore): void {
  storeRef = store;
}
let recoveryTimer: ReturnType<typeof setTimeout> | null = null;
/** Time of the first change that no copy holds yet. */
let waitingSince = 0;
let recoveryBusy = false;
let recoveryAgain = false;
let recoveryWarned = false;

function projectExtraOf(
  st: Pick<AppState, 'activePlateId' | 'activePlateName' | 'otherPlates' | 'sketch' | 'cadOp' | 'joints' | 'configurations'>,
): ProjectExtra {
  return {
    activePlate: { id: st.activePlateId, name: st.activePlateName.trim() || 'Plate' },
    otherPlates: st.otherPlates.map((p) => ({ id: p.id, name: p.name, settings: p.settings, objects: p.objects })),
    sketch: st.sketch,
    cadOp: st.cadOp,
    joints: st.joints,
    configurations: st.configurations,
  };
}

type ProjectState = Pick<
  AppState,
  'objects' | 'settings' | 'activePlateId' | 'activePlateName' | 'otherPlates' | 'sketch' | 'cadOp' | 'joints' | 'configurations'
>;

/** The current project as file bytes. With a recovery name it is the recovery copy. */
export function currentProjectBytes(st: ProjectState, recoveryName?: string): Promise<Uint8Array | string> {
  return projectBytes({ objects: st.objects, settings: st.settings, extra: projectExtraOf(st) }, recoveryName);
}

/** Counts how often the copy was removed, so a copy that was being made at that time is not written after it. */
let clears = 0;

export function clearRecoveryCopy(): void {
  clears++;
  if (recoveryTimer) clearTimeout(recoveryTimer);
  recoveryTimer = null;
  if (typeof window !== 'undefined' && window.api && typeof window.api.recoveryClear === 'function') {
    void window.api.recoveryClear().catch(() => {});
  }
}

/** Start a recovery save after a short quiet time. The store subscription calls this on changes. */
export function scheduleRecoverySave(delayMs: number = RECOVERY_DELAY_MS, maxWaitMs: number = RECOVERY_MAX_WAIT_MS): void {
  if (recoveryTimer) clearTimeout(recoveryTimer);
  else waitingSince = Date.now();
  recoveryTimer = setTimeout(
    () => {
      recoveryTimer = null;
      void writeRecoveryNow();
    },
    Math.max(0, Math.min(delayMs, waitingSince + maxWaitMs - Date.now())),
  );
}

/** Cancel a pending recovery save. */
export function cancelRecoverySave(): void {
  if (recoveryTimer) clearTimeout(recoveryTimer);
  recoveryTimer = null;
}

function recoveryWriteFailed(): void {
  if (recoveryWarned) return;
  recoveryWarned = true;
  storeRef?.setState({
    notice: { kind: 'error', text: 'Could not write the crash recovery copy. Save the project to keep your work.' },
  });
}

async function writeRecoveryNow(): Promise<void> {
  if (typeof window === 'undefined' || !window.api || typeof window.api.recoverySave !== 'function') return;
  if (recoveryBusy) {
    recoveryAgain = true;
    return;
  }
  const st = storeRef?.getState();
  if (!st?.dirty) return;
  recoveryBusy = true;
  try {
    const before = clears;
    const content = await currentProjectBytes(st, st.projectName);
    if (clears !== before) return;
    const ok = await window.api.recoverySave(content);
    if (ok) recoveryWarned = false;
    else recoveryWriteFailed();
  } catch {
    // A failed recovery save must not interrupt work; tell the user once.
    recoveryWriteFailed();
  } finally {
    recoveryBusy = false;
    if (recoveryAgain) {
      recoveryAgain = false;
      scheduleRecoverySave();
    }
  }
}

/** Write the recovery copy now and drop a pending timer. Used by tests. */
export async function flushRecoverySave(): Promise<void> {
  if (recoveryTimer) clearTimeout(recoveryTimer);
  recoveryTimer = null;
  await writeRecoveryNow();
}

/** Whether anything that a project file holds is different. */
export function projectChanged(a: ProjectState, b: ProjectState): boolean {
  return (
    a.objects !== b.objects ||
    a.settings !== b.settings ||
    a.otherPlates !== b.otherPlates ||
    a.activePlateId !== b.activePlateId ||
    a.activePlateName !== b.activePlateName ||
    a.sketch !== b.sketch ||
    a.cadOp !== b.cadOp ||
    a.joints !== b.joints ||
    a.configurations !== b.configurations
  );
}

export function attachRecoveryAutosave(delayMs: number = RECOVERY_DELAY_MS, maxWaitMs: number = RECOVERY_MAX_WAIT_MS): () => void {
  if (!storeRef) return () => {};
  return storeRef.subscribe((s, prev) => {
    if (!projectChanged(s, prev) && s.projectName === prev.projectName) return;
    if (s.dirty) scheduleRecoverySave(delayMs, maxWaitMs);
    else if (recoveryTimer) {
      clearTimeout(recoveryTimer);
      recoveryTimer = null;
    }
  });
}
