export type Pt = [number, number];
export type Seg = [Pt, Pt];

/**
 * Fill a set of closed contours with parallel straight lines.
 * Uses the even-odd rule, so holes are respected. Lines are laid out on a
 * global grid (phase = spacing / 2) so the pattern lines up between layers and
 * between objects.
 */
export function scanlineSegments(polygons: Pt[][], spacing: number, angleDeg: number, phaseOverride?: number): Seg[] {
  const out: Seg[] = [];
  if (!(spacing > 0) || polygons.length === 0) return out;
  const a = (angleDeg * Math.PI) / 180;
  const ca = Math.cos(a);
  const sa = Math.sin(a);

  // Rotate by -a so the scan lines become horizontal.
  const rot: Pt[][] = polygons.map((poly) => poly.map(([x, y]) => [x * ca + y * sa, -x * sa + y * ca] as Pt));

  let minY = Infinity;
  let maxY = -Infinity;
  for (const poly of rot) {
    for (const [, y] of poly) {
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (!Number.isFinite(minY)) return out;

  const phase = phaseOverride ?? spacing / 2;
  const kStart = Math.ceil((minY - phase) / spacing);
  const kEnd = Math.floor((maxY - phase) / spacing);
  const xs: number[] = [];

  for (let k = kStart; k <= kEnd; k++) {
    const y = phase + k * spacing;
    xs.length = 0;
    for (const poly of rot) {
      const n = poly.length;
      for (let i = 0; i < n; i++) {
        const [x0, y0] = poly[i];
        const [x1, y1] = poly[(i + 1) % n];
        if ((y0 <= y && y1 > y) || (y1 <= y && y0 > y)) {
          xs.push(x0 + ((y - y0) * (x1 - x0)) / (y1 - y0));
        }
      }
    }
    xs.sort((p, q) => p - q);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const xa = xs[i];
      const xb = xs[i + 1];
      if (xb - xa < 0.05) continue;
      // Rotate back by +a.
      out.push([
        [xa * ca - y * sa, xa * sa + y * ca],
        [xb * ca - y * sa, xb * sa + y * ca],
      ]);
    }
  }
  return out;
}

/** True when the point is inside the contours (even-odd rule, holes work). */
function insideContours(polygons: Pt[][], x: number, y: number): boolean {
  let inside = false;
  for (const poly of polygons) {
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0],
        yi = poly[i][1];
      const xj = poly[j][0],
        yj = poly[j][1];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

/**
 * Cut a line segment a-b to the parts that lie inside the contours.
 * Returns the pieces inside, in order from a to b.
 */
export function clipSegmentsToPolygons(polygons: Pt[][], a: Pt, b: Pt): Seg[] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  if (dx * dx + dy * dy < 1e-12 || polygons.length === 0) return [];
  const ts: number[] = [0, 1];
  for (const poly of polygons) {
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i];
      const q = poly[(i + 1) % poly.length];
      const ex = q[0] - p[0];
      const ey = q[1] - p[1];
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((p[0] - a[0]) * ey - (p[1] - a[1]) * ex) / den;
      const u = ((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / den;
      if (t > 1e-9 && t < 1 - 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) ts.push(t);
    }
  }
  ts.sort((x, y) => x - y);
  const out: Seg[] = [];
  for (let i = 0; i + 1 < ts.length; i++) {
    const t0 = ts[i];
    const t1 = ts[i + 1];
    if (t1 - t0 < 1e-6) continue;
    const tm = (t0 + t1) / 2;
    if (!insideContours(polygons, a[0] + dx * tm, a[1] + dy * tm)) continue;
    out.push([
      [a[0] + dx * t0, a[1] + dy * t0],
      [a[0] + dx * t1, a[1] + dy * t1],
    ]);
  }
  return out;
}

/**
 * Honeycomb edges (hexagon cells) clipped to the contours. withTriangles also adds a
 * triangle inside every other cell, for the tri-hexagon pattern. cell is the hexagon edge length.
 */
export function honeycombSegments(polygons: Pt[][], cell: number, withTriangles: boolean): Seg[] {
  if (!(cell > 0) || polygons.length === 0) return [];
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const poly of polygons) {
    for (const [x, y] of poly) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (!Number.isFinite(minX)) return [];
  // Cap the cell count so a fine pattern on a large part cannot stall the slicer.
  const area = Math.max(1e-6, (maxX - minX) * (maxY - minY));
  const r = Math.max(cell, Math.sqrt(area / 4000));
  const colStep = 1.5 * r;
  const rowStep = Math.sqrt(3) * r;
  const cols = Math.ceil((maxX - minX) / colStep) + 2;
  const rows = Math.ceil((maxY - minY) / rowStep) + 3;
  const uniform: Seg[] = [];
  const seen = new Set<string>();
  const q = (v: number) => Math.round(v * 1e4) / 1e4;
  const keyOf = (p: Pt) => `${q(p[0])},${q(p[1])}`;
  const addEdge = (a: Pt, b: Pt) => {
    const ka = keyOf(a);
    const kb = keyOf(b);
    const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
    if (seen.has(key)) return;
    seen.add(key);
    uniform.push([a, b]);
  };
  const startX = minX - r;
  const startY = minY - r;
  for (let i = 0; i < cols; i++) {
    const cx = startX + i * colStep;
    for (let j = 0; j < rows; j++) {
      const cy = startY + (j + (i & 1) * 0.5) * rowStep;
      if (cx + r < minX || cx - r > maxX || cy + r < minY || cy - r > maxY) continue;
      const vs: Pt[] = [];
      for (let k = 0; k < 6; k++) {
        const ang = (Math.PI / 3) * k;
        vs.push([cx + r * Math.cos(ang), cy + r * Math.sin(ang)]);
      }
      for (let k = 0; k < 6; k++) addEdge(vs[k], vs[(k + 1) % 6]);
      if (withTriangles && (i + j) % 2 === 0) {
        addEdge(vs[0], vs[2]);
        addEdge(vs[2], vs[4]);
        addEdge(vs[4], vs[0]);
      }
    }
  }
  const out: Seg[] = [];
  for (const [a, b] of uniform) out.push(...clipSegmentsToPolygons(polygons, a, b));
  return out;
}

/** Euclidean length of a closed or open polyline. */
export function polylineLength(points: Pt[], closed: boolean): number {
  let len = 0;
  for (let i = 1; i < points.length; i++) {
    len += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  if (closed && points.length > 1) {
    const a = points[0];
    const b = points[points.length - 1];
    len += Math.hypot(a[0] - b[0], a[1] - b[1]);
  }
  return len;
}
