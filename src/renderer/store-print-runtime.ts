// Printer status polling timers and desktop notifications, kept out of the store actions.
let printTimer: ReturnType<typeof setInterval> | null = null;
let printRefresh: Promise<void> | null = null;
let refreshStatus: (() => void) | null = null;

/** Set the callback that the polling timer calls every 4 seconds. */
export function setPrintStatusHandler(refresh: () => void): void {
  refreshStatus = refresh;
}

export function startPrintTimer(): void {
  if (printTimer) return;
  printTimer = setInterval(() => {
    refreshStatus?.();
  }, 4000);
}

export function stopPrintTimer(): void {
  if (printTimer) clearInterval(printTimer);
  printTimer = null;
}

/** Run one status read at a time, so a slow printer cannot finish the same job twice. */
export function printRefreshOnce(run: () => Promise<void>): Promise<void> {
  if (printRefresh) return printRefresh;
  printRefresh = (async () => {
    try {
      await run();
    } finally {
      printRefresh = null;
    }
  })();
  return printRefresh;
}

export function notifyUser(title: string, body: string): void {
  try {
    if (typeof Notification === 'undefined') return;
    if (Notification.permission === 'granted') {
      new Notification(title, { body });
    } else if (Notification.permission !== 'denied') {
      void Notification.requestPermission().then((p) => {
        if (p === 'granted') new Notification(title, { body });
      });
    }
  } catch {
    // Notifications are optional.
  }
}
