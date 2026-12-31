import { describe, expect, test } from 'bun:test';
import { MAX_UNDO_STEPS, MAX_UNDO_TRIANGLES, trimUndo } from '../src/renderer/undo-budget';

const item = (tri: number) => ({ objects: [{ manifold: { numTri: () => tri } }] });

describe('undo budget', () => {
  test('old steps fall off at the step limit', () => {
    const past = Array.from({ length: MAX_UNDO_STEPS + 1 }, (_, i) => ({ ...item(1), id: i }));
    const out = trimUndo(past);
    expect(out.length).toBe(MAX_UNDO_STEPS);
    expect(out[0].id).toBe(1);
  });

  test('heavy history is trimmed by total triangles and keeps the newest step', () => {
    const past = Array.from({ length: 4 }, (_, i) => ({ ...item(5_000_000), id: i }));
    const out = trimUndo(past);
    expect(out.length).toBe(2);
    expect(out[out.length - 1].id).toBe(3);
    expect(trimUndo([item(MAX_UNDO_TRIANGLES + 1)])).toHaveLength(1);
  });

  test('a shared solid counts once in one snapshot', () => {
    const solid = { numTri: () => 9_000_000 };
    const snap = { objects: [{ manifold: solid }, { manifold: solid }] };
    expect(trimUndo([snap, snap, snap]).length).toBe(1);
  });
});
