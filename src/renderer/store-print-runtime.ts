// Printer status polling timers and desktop notifications, kept out of the store actions.
let printTimer: ReturnType<typeof setInterval> | null = null;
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

export function notifyUser(title: string, body: string, kind: 'done' | 'trouble' = 'trouble'): void {
  if (typeof window !== 'undefined') window.api?.alertsSend?.({ kind, title, body });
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
