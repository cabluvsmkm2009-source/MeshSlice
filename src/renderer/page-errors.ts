// Errors inside the page go to the problem log of the app, so a problem can be looked at later.

export function logPageError(err: unknown): void {
  if (typeof window === 'undefined' || typeof window.api?.logProblem !== 'function') return;
  window.api.logProblem(err instanceof Error ? (err.stack ?? `${err.name}: ${err.message}`) : String(err));
}

export function logPageErrors(): void {
  window.addEventListener('error', (e) => logPageError(e.error ?? e.message));
  window.addEventListener('unhandledrejection', (e) => logPageError(e.reason));
}
