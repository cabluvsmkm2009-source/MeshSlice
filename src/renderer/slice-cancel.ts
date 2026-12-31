// The slice that runs now, so Cancel can stop it. Only one runs at a time.

let running: AbortController | null = null;

export const CANCELED_TEXT = 'Slicing was canceled.';

/** Begin a slice that can be canceled. */
export function startCancelable(): AbortSignal {
  running = new AbortController();
  return running.signal;
}

export function cancelRunningSlice(): void {
  running?.abort(new Error(CANCELED_TEXT));
}
