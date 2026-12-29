// Decide from a series of camera scores whether a print failed. One bad picture is never
// enough: a hand, a shadow or a purge line can look like loose filament for a moment.
export interface FailureWatchState {
  /** Changes with the printer and the job, so every print starts fresh. */
  key: string;
  samples: number;
  /** Smoothed score. */
  level: number;
  /** Pictures in a row above the warning level. */
  streak: number;
  alerted: boolean;
  /** No alert before this time: set after a person resumed a paused print. */
  quietUntil: number;
  /** A person said this print is fine. */
  ignored: boolean;
  lastFrame: string;
  sameFrames: number;
}

export const CHECK_EVERY_MS = 10_000;
/** The first minutes show purge lines and moving hands. */
export const WARMUP_SAMPLES = 3;
export const FAIL_LEVEL = 0.4;
export const FAIL_STREAK = 3;
export const QUIET_AFTER_RESUME_MS = 10 * 60_000;
/** This many identical pictures in a row mean the camera is stuck. */
export const STUCK_FRAMES = 6;
const SMOOTH = 0.4;

export function newFailureWatch(key: string): FailureWatchState {
  return { key, samples: 0, level: 0, streak: 0, alerted: false, quietUntil: 0, ignored: false, lastFrame: '', sameFrames: 0 };
}

export interface FailureWatchResult {
  state: FailureWatchState;
  /** True once, when the print is judged to have failed. */
  failed: boolean;
  /** The camera sends the same picture again and again, so nothing is really watched. */
  stuck: boolean;
}

/** score: 0 (looks fine) to 1 (surely failed). frame: a fingerprint of the picture. */
export function evaluateFailure(prev: FailureWatchState, score: number, frame: string, now: number): FailureWatchResult {
  const s = { ...prev };
  s.sameFrames = frame !== '' && frame === s.lastFrame ? s.sameFrames + 1 : 0;
  s.lastFrame = frame;
  const stuck = s.sameFrames >= STUCK_FRAMES - 1;
  const p = Number.isFinite(score) ? Math.max(0, Math.min(1, score)) : 0;
  s.samples++;
  // An old picture says nothing about the print now.
  if (s.sameFrames > 0) return { state: s, failed: false, stuck };
  s.level = s.samples === 1 ? p * SMOOTH : s.level + SMOOTH * (p - s.level);
  s.streak = p >= FAIL_LEVEL ? s.streak + 1 : 0;
  const failed =
    !s.ignored && !s.alerted && now >= s.quietUntil && s.samples > WARMUP_SAMPLES && s.streak >= FAIL_STREAK && s.level >= FAIL_LEVEL;
  if (failed) s.alerted = true;
  return { state: s, failed, stuck };
}

/** After a person resumed the print: watch again, but stay quiet for a while. */
export function resumeFailureWatch(prev: FailureWatchState, now: number): FailureWatchState {
  return { ...prev, alerted: false, streak: 0, level: 0, quietUntil: now + QUIET_AFTER_RESUME_MS };
}
