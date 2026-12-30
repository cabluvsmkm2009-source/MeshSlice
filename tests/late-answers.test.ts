// Printers and linked services that answer late, or never.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import { MqttClient } from '../electron/mqtt';
import { clearPrinterBed, fetchPrinterStatus, printerNet, printGcode, runPrinterAction, runPrinterControl } from '../electron/printer';
import { useStore } from '../src/renderer/store';
import { stopPrintTimer } from '../src/renderer/store-print-runtime';
import type { PrinterConfig } from '../src/shared/api';

const realMs = { ...printerNet };
const hits: string[] = [];
/** Paths that begin with one of these get no answer. */
let silent: string[] = [];
let alerted = false;
let server: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    idleTimeout: 60,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      hits.push(pathname);
      if (silent.some((p) => pathname.startsWith(p))) await new Promise((r) => setTimeout(r, 3000));
      if (pathname.startsWith('/api/v1/printers/')) {
        return Response.json({ agent_connected: true, current_print: { alerted_at: alerted ? '2026-01-01T00:00:00Z' : null } });
      }
      if (pathname.startsWith('/api/v1/spool/')) return Response.json({ id: 7, remaining_weight: 500, filament: { name: 'PLA' } });
      if (pathname === '/printer/objects/query') {
        return Response.json({ result: { status: { print_stats: { state: 'printing', filename: 'a.gcode' } } } });
      }
      return Response.json({ result: 'ok' });
    },
  });
});
beforeEach(() => {
  hits.length = 0;
  silent = [];
  alerted = false;
  Object.assign(printerNet, { commandMs: 100, stopMs: 100, linkedMs: 60 });
});
afterEach(() => {
  Object.assign(printerNet, realMs);
  stopPrintTimer();
});
afterAll(() => {
  server.stop(true);
  delete (globalThis as { window?: unknown }).window;
});

const klipper = (over: Partial<PrinterConfig> = {}): PrinterConfig => ({
  id: 'k',
  name: 'Klipper',
  kind: 'moonraker',
  url: `http://127.0.0.1:${server.port}`,
  apiKey: '',
  ...over,
});

test('Klipper gets much longer than a normal question', () => {
  expect(realMs.commandMs).toBeGreaterThanOrEqual(60_000);
  expect(realMs.stopMs).toBeLessThanOrEqual(15_000);
});

test('a command without an answer yet is "sent, not confirmed", not "could not reach"', async () => {
  silent = ['/printer/'];
  const cfg = klipper({ autoClear: 'gcode', clearGcode: 'G28' });
  for (const res of [
    await runPrinterAction(cfg, 'pause'),
    await runPrinterControl(cfg, { type: 'home' }),
    await runPrinterControl(cfg, { type: 'emergency-stop' }),
  ]) {
    expect(res).toMatchObject({ ok: false, unconfirmed: true });
    expect(res.error).toContain('was sent');
    expect(res.error).not.toContain('Could not reach');
  }
  const gone = await runPrinterAction(klipper({ url: 'http://127.0.0.1:1' }), 'pause');
  expect(gone.unconfirmed).toBeUndefined();
  expect(gone.error).toContain('Could not reach');
  expect((await clearPrinterBed(klipper())).ok).toBe(false);
});

test('a print whose start is not confirmed yet counts as sent, so it is not sent again', async () => {
  silent = ['/printer/print/start'];
  expect(await printGcode(klipper(), 'a', 'G28')).toEqual({ ok: true });
  expect(hits).toEqual(['/server/files/upload', '/printer/print/start']);
});

test('the window tells an unconfirmed command apart from a failed one', async () => {
  const late = { ok: false, unconfirmed: true, error: 'The command was sent, but not confirmed.' };
  const api = {
    printerAction: async () => late,
    printerControl: async () => late,
    printerStatus: async () => fetchPrinterStatus(klipper()),
  };
  Object.defineProperty(globalThis, 'window', { value: { api }, configurable: true, writable: true });
  useStore.setState({ printers: [klipper()], activePrinterId: 'k', printerStatuses: {}, printHistory: [], notice: null });
  const st = () => useStore.getState();
  await st().printerAction('pause');
  expect(st().notice).toEqual({ kind: 'info', text: late.error });
  expect(st().printerStatuses.k?.state).toBe('printing');
  await st().printerControl({ type: 'home' });
  expect(st().notice).toEqual({ kind: 'info', text: late.error });
  // An emergency stop that nobody confirmed is a problem.
  await st().printerControl({ type: 'emergency-stop' });
  expect(st().notice?.kind).toBe('error');
  expect(st().notice?.text).toContain('switch');
});

test('the status of the printer does not wait for Obico and Spoolman', async () => {
  const url = `http://127.0.0.1:${server.port}`;
  const cfg = klipper({ obicoUrl: url, obicoToken: 't', obicoPrinterId: '1', spoolmanUrl: url, spoolmanSpoolId: '7' });
  const all = await fetchPrinterStatus(cfg);
  expect(all).toMatchObject({ state: 'printing', obico: { alerted: false }, spoolman: { remainingWeight: 500 } });
  silent = ['/api/v1/'];
  const began = Date.now();
  // Until they answer, the last thing they said stays, so an alert is not told twice.
  expect(await fetchPrinterStatus(cfg)).toMatchObject({ state: 'printing', obico: { alerted: false }, spoolman: { remainingWeight: 500 } });
  expect(Date.now() - began).toBeLessThan(1000);
  // One question at a time: a service that hangs does not collect more and more of them.
  const asked = hits.filter((h) => h.startsWith('/api/v1/')).length;
  await fetchPrinterStatus(cfg);
  expect(hits.filter((h) => h.startsWith('/api/v1/')).length).toBe(asked);
  // Another printer or token starts without an old answer.
  expect((await fetchPrinterStatus({ ...cfg, obicoPrinterId: '2' })).obico).toBeUndefined();
});

test('a broken message from a printer closes the connection instead of failing the app', () => {
  const client = new MqttClient({ host: 'x', port: 1, username: '', password: '', clientId: '' });
  let closed = '';
  client.onClose = (why) => (closed = why || 'closed');
  const read = (bytes: number[]) => (client as unknown as { read(d: Buffer): void }).read(Buffer.from(bytes));
  // A message and a confirmation that are too short to hold what they must.
  expect(() => read([0x30, 0x01, 0x00])).not.toThrow();
  expect(closed).not.toBe('');
  expect(() => read([0x40, 0x00])).not.toThrow();
});
