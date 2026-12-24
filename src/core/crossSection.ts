import type { CrossSection } from 'manifold-3d';
import type { Pt } from './infill';

interface Vec2Like {
  x: number;
  y: number;
}
interface PtVec {
  size(): number;
  get(i: number): Vec2Like;
  delete(): void;
}
interface PolyVec {
  size(): number;
  get(i: number): PtVec;
  delete(): void;
}

/** Owned copy of a cross-section. The type definitions omit `clone()`. */
export function cloneSection(cs: CrossSection): CrossSection {
  return (cs as unknown as { clone(): CrossSection }).clone();
}

/**
 * Polygons of a cross-section. Frees the wasm side vectors: the library's
 * `toPolygons()` leaves the point vector of every contour allocated.
 */
export function crossSectionPolygons(cs: CrossSection): Pt[][] {
  const vec = (cs as unknown as { _ToPolygons(): PolyVec })._ToPolygons();
  const out: Pt[][] = [];
  const n = vec.size();
  for (let i = 0; i < n; i++) {
    const v = vec.get(i);
    const m = v.size();
    const poly: Pt[] = new Array(m);
    for (let j = 0; j < m; j++) {
      const p = v.get(j);
      poly[j] = [p.x, p.y];
    }
    out.push(poly);
    v.delete();
  }
  vec.delete();
  return out;
}

/**
 * Union of the cross-sections that are not null, as a new owned section.
 * Returns null when there is nothing to union. The inputs are not changed.
 */
export function unionAll(parts: (CrossSection | null)[]): CrossSection | null {
  let out: CrossSection | null = null;
  for (const cs of parts) {
    if (!cs) continue;
    if (!out) {
      out = cloneSection(cs);
    } else {
      const sum: CrossSection = out.add(cs);
      out.delete();
      out = sum;
    }
  }
  return out;
}
