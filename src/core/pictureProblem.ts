// Fix this print: which problem does the camera picture of a failed print show?
import type { PictureProblem } from '../shared/api';
import { PICTURE_BIAS, PICTURE_WEIGHTS } from './pictureModel';

/** The image model reads the picture in this many pieces, so that small faults stay visible. */
export const PICTURE_COLUMNS = 3;
export const PICTURE_ROWS = 2;
/** Below this score the answer is a guess. */
const SURE = 0.5;

/** One answer from what the image model says about each piece. null when the numbers are not usable. */
export function judgePicture(pieces: ArrayLike<number>[]): { problem: PictureProblem; sure: boolean } | null {
  if (pieces.length === 0 || pieces.some((p) => p.length !== PICTURE_WEIGHTS.length)) return null;
  const units = pieces.map((p) => {
    let sum = 0;
    for (let i = 0; i < p.length; i++) sum += p[i] * p[i];
    return { p, length: Math.sqrt(sum) };
  });
  const strongest = PICTURE_WEIGHTS.map((_, i) => Math.max(...units.map((u) => u.p[i] / u.length)));
  const length = Math.hypot(...strongest);
  const score = PICTURE_WEIGHTS.reduce((s, w, i) => s + (w * strongest[i]) / length, PICTURE_BIAS);
  if (!Number.isFinite(score)) return null;
  return { problem: score > 0 ? 'spaghetti' : 'thin', sure: Math.abs(score) >= SURE };
}
