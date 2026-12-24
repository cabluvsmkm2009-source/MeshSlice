export type Pt = [number, number];
export type Seg = [Pt, Pt];

/**
 * Fill a set of closed contours with parallel straight lines.
 * Uses the even-odd rule, so holes are respected. Lines are laid out on a
 * global grid (phase = spacing / 2) so the pattern lines up between layers and
 * between objects.
 */
export function scanlineSegments(
  polygons: Pt[][],
  spacing: number,
  angleDeg: number,
): Seg[] {
  const out: Seg[] = [];
  if (!(spacing > 0) || polygons.length === 0) return out;
  const a = (angleDeg * Math.PI) / 180;
  const ca = Math.cos(a);
  const sa = Math.sin(a);

  // Rotate by -a so the scan lines become horizontal.
  const rot: Pt[][] = polygons.map((poly) =>
    poly.map(([x, y]) => [x * ca + y * sa, -x * sa + y * ca] as Pt),
  );

  let minY = Infinity;
  let maxY = -Infinity;
  for (const poly of rot) {
    for (const [, y] of poly) {
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (!isFinite(minY)) return out;

  const phase = spacing / 2;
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
