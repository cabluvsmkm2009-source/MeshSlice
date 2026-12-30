// Moonraker WebSocket push for Moonraker printers. OctoPrint and PrusaLink
// do not offer a small push protocol here, so they keep using the status poll.
import WebSocket from 'ws';
import type { PrinterConfig, PrinterPushEvent } from '../src/shared/api';

/** WebSocket address for a Moonraker base URL. Pure. */
export function moonrakerWsUrl(rawUrl: string): string {
  const raw = String(rawUrl ?? '')
    .trim()
    .replace(/\/+$/, '');
  if (!raw) throw new Error('The printer address is empty.');
  const withScheme = /^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`;
  const url = new URL(withScheme);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('The printer address must start with http:// or https://.');
  }
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/websocket`;
  url.search = '';
  url.hash = '';
  return url.toString();
}

interface Slot {
  key: string;
  ws: WebSocket | null;
  retry: ReturnType<typeof setTimeout> | null;
  pushTimer: ReturnType<typeof setTimeout> | null;
  closed: boolean;
}

const SUBSCRIBE = JSON.stringify({
  jsonrpc: '2.0',
  method: 'printer.objects.subscribe',
  params: {
    objects: {
      print_stats: null,
      virtual_sdcard: null,
      display_status: null,
      extruder: null,
      heater_bed: null,
    },
  },
  id: 1,
});

function configKey(cfg: PrinterConfig): string {
  return `${cfg.url}|${cfg.apiKey ?? ''}`;
}

/**
 * Keeps one WebSocket per Moonraker printer and calls onPush when Moonraker
 * reports a status change. A closed socket retries every 5 seconds.
 */
export class PrinterPushHub {
  private slots = new Map<string, Slot>();
  private onPush: (event: PrinterPushEvent) => void;

  constructor(onPush: (event: PrinterPushEvent) => void) {
    this.onPush = onPush;
  }

  /** Match the open sockets to the current list of configured printers. */
  sync(printers: PrinterConfig[]): void {
    const wanted = new Map<string, PrinterConfig>();
    for (const p of printers ?? []) {
      if (!p || !p.id || p.kind !== 'moonraker' || !p.url?.trim()) continue;
      wanted.set(p.id, p);
    }
    for (const [id, slot] of [...this.slots]) {
      const p = wanted.get(id);
      if (!p || configKey(p) !== slot.key) {
        this.closeSlot(id, slot);
        this.slots.delete(id);
      }
    }
    for (const [id, p] of wanted) {
      if (!this.slots.has(id)) this.open(id, p);
    }
  }

  /** Close every socket and stop all retries. */
  stop(): void {
    for (const [id, slot] of [...this.slots]) {
      this.closeSlot(id, slot);
      this.slots.delete(id);
    }
  }

  private open(id: string, cfg: PrinterConfig): void {
    const slot: Slot = { key: configKey(cfg), ws: null, retry: null, pushTimer: null, closed: false };
    this.slots.set(id, slot);
    this.connect(id, slot, cfg);
  }

  private connect(id: string, slot: Slot, cfg: PrinterConfig): void {
    if (slot.closed || this.slots.get(id) !== slot) return;
    let ws: WebSocket;
    try {
      const url = moonrakerWsUrl(cfg.url);
      const key = String(cfg.apiKey ?? '').trim();
      ws = new WebSocket(url, key ? { headers: { 'X-Api-Key': key }, handshakeTimeout: 8000 } : { handshakeTimeout: 8000 });
    } catch {
      this.scheduleRetry(id, slot, cfg);
      return;
    }
    slot.ws = ws;
    ws.on('open', () => {
      if (slot.closed || slot.ws !== ws) return;
      try {
        ws.send(SUBSCRIBE);
      } catch {
        // A send error closes the socket and triggers a retry.
      }
      this.emit({ printerId: id, connected: true });
    });
    ws.on('message', (raw) => {
      if (slot.closed || slot.ws !== ws) return;
      try {
        const text = raw.toString();
        const msg = JSON.parse(text) as { method?: string };
        if (msg.method === 'notify_status_update' || msg.method === 'notify_event') {
          this.queuePush(id, slot);
        }
      } catch {
        // Ignore a message that is not JSON.
      }
    });
    ws.on('error', () => {
      // The close event handles the retry.
    });
    ws.on('close', () => {
      if (slot.ws === ws) slot.ws = null;
      if (slot.closed || this.slots.get(id) !== slot) return;
      this.emit({ printerId: id, connected: false });
      this.scheduleRetry(id, slot, cfg);
    });
  }

  private queuePush(id: string, slot: Slot): void {
    if (slot.pushTimer) return;
    slot.pushTimer = setTimeout(() => {
      slot.pushTimer = null;
      if (!slot.closed && slot.ws) this.emit({ printerId: id });
    }, 250);
  }

  private scheduleRetry(id: string, slot: Slot, cfg: PrinterConfig): void {
    if (slot.closed || slot.retry || this.slots.get(id) !== slot) return;
    slot.retry = setTimeout(() => {
      slot.retry = null;
      this.connect(id, slot, cfg);
    }, 5000);
  }

  private closeSlot(id: string, slot: Slot): void {
    slot.closed = true;
    if (slot.retry) clearTimeout(slot.retry);
    if (slot.pushTimer) clearTimeout(slot.pushTimer);
    slot.retry = null;
    slot.pushTimer = null;
    const ws = slot.ws;
    slot.ws = null;
    if (ws) {
      try {
        ws.removeAllListeners();
        ws.close();
      } catch {
        // The socket may already be closed.
      }
    }
    this.emit({ printerId: id, connected: false });
  }

  private emit(event: PrinterPushEvent): void {
    try {
      this.onPush(event);
    } catch {
      // A closed window must not stop the hub.
    }
  }
}
