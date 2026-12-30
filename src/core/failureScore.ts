// Turn the raw answer of the failure detection model into one score per picture.
/** Boxes below this confidence are noise. The model's own server uses the same limit. */
export const MIN_CONFIDENCE = 0.08;
const OVERLAP = 0.45;

/**
 * Sum of the confidences of separate failure areas, at most 1.
 * boxes: x1, y1, x2, y2 per candidate. confs: one confidence per candidate.
 */
export function failureScore(boxes: ArrayLike<number>, confs: ArrayLike<number>): number {
  const order: number[] = [];
  for (let i = 0; i < confs.length; i++) if (confs[i] > MIN_CONFIDENCE) order.push(i);
  order.sort((a, b) => confs[b] - confs[a]);
  const kept: number[] = [];
  const area = (i: number) => Math.max(0, boxes[i * 4 + 2] - boxes[i * 4]) * Math.max(0, boxes[i * 4 + 3] - boxes[i * 4 + 1]);
  const overlaps = (a: number, b: number) => {
    const w = Math.min(boxes[a * 4 + 2], boxes[b * 4 + 2]) - Math.max(boxes[a * 4], boxes[b * 4]);
    const h = Math.min(boxes[a * 4 + 3], boxes[b * 4 + 3]) - Math.max(boxes[a * 4 + 1], boxes[b * 4 + 1]);
    if (w <= 0 || h <= 0) return false;
    return (w * h) / (area(a) + area(b) - w * h) > OVERLAP;
  };
  for (const i of order) if (!kept.some((k) => overlaps(k, i))) kept.push(i);
  return Math.min(
    1,
    kept.reduce((sum, i) => sum + confs[i], 0),
  );
}
