// Limits for undo history: enough steps for normal edits, and a cap on total triangles in memory.

export const MAX_UNDO_STEPS = 60;
export const MAX_UNDO_TRIANGLES = 12_000_000;

type SolidLike = { numTri(): number };

interface UndoObjectLike {
  manifold?: SolidLike | null;
  base?: SolidLike | null;
  cadSolid?: SolidLike | null;
}

export interface UndoSnapshotLike {
  objects: readonly UndoObjectLike[];
}

/** Triangles in one snapshot. The same solid object counts once. */
function snapshotTriangles(snapshot: UndoSnapshotLike): number {
  const seen = new Set<unknown>();
  let total = 0;
  for (const object of snapshot.objects) {
    for (const solid of [object.manifold, object.base, object.cadSolid]) {
      if (!solid || seen.has(solid)) continue;
      seen.add(solid);
      total += solid.numTri();
    }
  }
  return total;
}

/** Drop the oldest snapshots while the history is too long or too heavy. The newest snapshot always stays. */
export function trimUndo<T extends UndoSnapshotLike>(
  past: T[],
  maxSteps: number = MAX_UNDO_STEPS,
  maxTriangles: number = MAX_UNDO_TRIANGLES,
): T[] {
  const counts = past.map(snapshotTriangles);
  let total = counts.reduce((sum, count) => sum + count, 0);
  let start = 0;
  while (start < past.length - 1 && (past.length - start > maxSteps || total > maxTriangles)) {
    total -= counts[start];
    start++;
  }
  return past.slice(start);
}
