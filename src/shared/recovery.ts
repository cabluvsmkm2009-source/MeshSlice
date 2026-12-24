// Wrapper around a project file for the background recovery copy of unsaved work.

export interface RecoveryInfo {
  /** ISO time the copy was written. */
  savedAt: string;
  projectName: string;
  objectCount: number;
  /** The project file text, ready for deserializeProject. */
  content: string;
}

const FORMAT = 'meshslice-recovery';

export function makeRecoveryText(projectName: string, projectText: string): string {
  return JSON.stringify({
    format: FORMAT,
    version: 1,
    savedAt: new Date().toISOString(),
    projectName,
    project: projectText,
  });
}

/** Read a recovery copy. Returns null for damaged or unknown files. */
export function parseRecoveryText(text: string): RecoveryInfo | null {
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    if (!raw || typeof raw !== 'object' || raw.format !== FORMAT || typeof raw.project !== 'string') return null;
    const inner = JSON.parse(raw.project) as Record<string, unknown>;
    if (!inner || inner.format !== 'meshslice-project' || !Array.isArray(inner.objects)) return null;
    const savedAt =
      typeof raw.savedAt === 'string' ? raw.savedAt : typeof inner.savedAt === 'string' ? inner.savedAt : '';
    // Count objects on every plate, not only the active one.
    let objectCount = inner.objects.length;
    if (Array.isArray(inner.plates)) {
      for (const plate of inner.plates) {
        if (plate && typeof plate === 'object' && Array.isArray((plate as { objects?: unknown }).objects)) {
          objectCount += (plate as { objects: unknown[] }).objects.length;
        }
      }
    }
    return {
      savedAt,
      projectName: typeof raw.projectName === 'string' && raw.projectName.trim() ? raw.projectName : 'project',
      objectCount,
      content: raw.project,
    };
  } catch {
    return null;
  }
}

/** Readable date and time for a saved time; empty text when it is not a valid time. */
export function recoveryTimeText(savedAt: string): string {
  const ms = Date.parse(savedAt);
  if (!Number.isFinite(ms)) return '';
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return '';
  }
}
