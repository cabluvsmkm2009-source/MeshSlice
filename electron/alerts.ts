// Phone alerts through ntfy (ntfy.sh, or a server of your own). Off until the person turns them on.
// Anyone who knows the topic can read the alerts, so it is a long random name and is kept like a password.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type { PhoneAlert, PhoneAlertSettings, PrinterActionResult } from '../src/shared/api';
import type { SecretCodec } from './secrets';

export const NTFY_SERVER = 'https://ntfy.sh';
const SAME_MS = 60_000;

/** The server address without a path, or '' when it is not a web address. */
export function cleanServer(raw: unknown): string {
  try {
    const url = new URL(String(raw ?? '').trim());
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return '';
    return url.origin;
  } catch {
    return '';
  }
}

/** The names that ntfy takes for a topic. */
export function cleanTopic(raw: unknown): string {
  const topic = String(raw ?? '').trim();
  return /^[-_A-Za-z0-9]{1,64}$/.test(topic) ? topic : '';
}

/** What leaves the computer. Without details there is no printer name, file name or reason in it. */
export function alertText(alert: PhoneAlert, details: boolean): { title: string; message: string } {
  if (details) return { title: alert.title.slice(0, 200), message: (alert.body || alert.title).slice(0, 1000) };
  return { title: 'MeshSlice Studio', message: alert.kind === 'done' ? 'A print is finished.' : 'A printer needs you.' };
}

export class PhoneAlerts {
  private settings: PhoneAlertSettings = { on: false, server: NTFY_SERVER, topic: '', details: false };
  private last = new Map<string, number>();

  constructor(
    private file: string,
    private codec: SecretCodec,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  async restore(): Promise<void> {
    try {
      const saved = JSON.parse(await fs.readFile(this.file, 'utf8')) as Record<string, unknown>;
      const topic =
        typeof saved.topic === 'string' && saved.topic && (await this.codec.available())
          ? cleanTopic(await this.codec.decrypt(saved.topic))
          : '';
      this.settings = {
        // Without its topic an alert would go nowhere.
        on: saved.on === true && !!topic,
        server: cleanServer(saved.server) || NTFY_SERVER,
        topic,
        details: saved.details === true,
      };
    } catch {
      // Never turned on.
    }
  }

  info(): PhoneAlertSettings {
    return { ...this.settings };
  }

  async set(raw: Partial<PhoneAlertSettings>): Promise<PhoneAlertSettings & { error?: string }> {
    const next = { ...this.settings };
    let error = '';
    if (raw.server !== undefined) {
      const server = cleanServer(raw.server);
      if (server) next.server = server;
      else error = 'Type the full address of the server, for example https://ntfy.sh.';
    }
    if (raw.topic !== undefined) {
      const topic = cleanTopic(raw.topic);
      if (topic) next.topic = topic;
      else error = 'A topic has only letters, numbers, - and _, and at most 64 of them.';
    }
    if (raw.details !== undefined) next.details = raw.details === true;
    if (raw.on !== undefined) next.on = raw.on === true;
    if (next.on && !next.topic) next.topic = `meshslice-${crypto.randomBytes(15).toString('base64url')}`;
    this.settings = next;
    const topic = next.topic && (await this.codec.available()) ? await this.codec.encrypt(next.topic) : '';
    await fs.writeFile(this.file, JSON.stringify({ ...next, topic }), { mode: 0o600 }).catch(() => {
      error = 'The alert settings were not saved.';
    });
    return { ...this.info(), ...(error ? { error } : {}) };
  }

  /** Send one alert. The same alert again within a minute is left out. */
  async send(alert: PhoneAlert, test = false): Promise<PrinterActionResult> {
    const { on, server, topic, details } = this.settings;
    if (!on || !topic) return { ok: false, error: 'Phone alerts are off.' };
    const now = Date.now();
    const same = `${alert.title}|${alert.body}`;
    if (!test && now - (this.last.get(same) ?? 0) < SAME_MS) return { ok: true };
    if (this.last.size > 200) this.last.clear();
    this.last.set(same, now);
    const text = test ? { title: 'MeshSlice Studio', message: 'Phone alerts work.' } : alertText(alert, details);
    try {
      const res = await this.fetchImpl(`${server}/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic, ...text, priority: alert.kind === 'trouble' ? 4 : 3 }),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok) return { ok: true };
      return { ok: false, error: `The alert server refused the alert (${res.status}).` };
    } catch {
      return { ok: false, error: 'The alert server did not answer. Check the address and the internet connection.' };
    }
  }
}
