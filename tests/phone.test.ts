import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { isAllowedPhonePeer, isLocalAddress, isTailscaleAddress, ownAddressesFrom, PhoneServer, type PhoneHost } from '../electron/phone';
import type { PrinterConfig, PrinterStatus } from '../src/shared/api';

const printer: PrinterConfig = {
  id: 'p1',
  name: 'One',
  kind: 'octoprint',
  url: 'http://secret-host',
  apiKey: 'secret-key',
  serial: 'secret-serial',
  obicoToken: 'secret-token',
};
const st = {
  state: 'printing',
  stateText: '',
  fileName: '<b>x</b>.gcode',
  progress: 40,
  layer: 4,
  layers: 10,
  nozzleTemp: 200,
  nozzleTarget: 200,
  bedTemp: 60,
  bedTarget: 60,
  timeElapsed: 1,
  timeRemaining: 600,
} as PrinterStatus;
const servers: PhoneServer[] = [];
const dirs: string[] = [];

async function setup(patch: Partial<PhoneHost> = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-phone-'));
  dirs.push(dir);
  const calls: string[] = [];
  const host: PhoneHost = {
    file: path.join(dir, 'phone.json'),
    codec: {
      available: async () => true,
      encrypt: async (t) => Buffer.from(t).toString('hex'),
      decrypt: async (d) => Buffer.from(d, 'hex').toString(),
    },
    act: async (cfg, action) => (calls.push(`${cfg.id}:${action}`), { ok: true }),
    camera: async () => (calls.push('camera'), { ok: true, dataUrl: 'data:image/png;base64,AAEC' }),
    changed: (id) => void calls.push(`changed:${id}`),
    port: 0,
    ...patch,
  };
  const phone = new PhoneServer(host);
  servers.push(phone);
  return { phone, host, calls };
}
/** The key, and this server on the loopback address. */
function access(phone: PhoneServer) {
  const inner = phone as unknown as { port: number; key: string };
  const base = `http://127.0.0.1:${inner.port}`;
  const ask = (p: string, method = 'GET', key = inner.key) => fetch(base + p, { method, headers: { Authorization: `Bearer ${key}` } });
  return { base, ask, key: inner.key };
}

afterEach(async () => {
  for (const s of servers.splice(0)) s.stop();
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

test('it is off until it is turned on, and the choice and link survive a restart', async () => {
  const { phone, host } = await setup();
  await phone.restore();
  expect(phone.info()).toEqual({ on: false, links: [], lanAllowed: false });
  await phone.set(true);
  const { key } = access(phone);
  expect(key.length).toBeGreaterThanOrEqual(22);
  expect(await fs.readFile(host.file, 'utf8')).not.toContain(key);
  phone.stop();
  const again = new PhoneServer(host);
  servers.push(again);
  await again.restore();
  expect(again.info().on).toBe(true);
  expect(access(again).key).toBe(key);
  await again.set(false);
  expect(again.info().on).toBe(false);
});

test('the page needs no key and holds no data; everything else needs the key', async () => {
  const { phone, calls } = await setup();
  await phone.set(true);
  phone.sync({ printers: [printer], statuses: { p1: st }, alerts: {}, queued: 2 });
  const { base, ask } = access(phone);
  const page = await fetch(base);
  expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
  expect(await page.text()).not.toContain('One');
  expect((await fetch(`${base}/api/state`)).status).toBe(401);
  expect((await ask('/api/action?printer=p1&do=cancel', 'POST', 'wrong')).status).toBe(401);
  expect((await ask('/api/camera?printer=p1', 'GET', 'wrong')).status).toBe(401);
  expect(calls).toEqual([]);
});

test('the state has what the page shows and no address, key or serial number', async () => {
  const { phone } = await setup();
  await phone.set(true);
  const { ask } = access(phone);
  expect(await (await ask('/api/state')).json()).toMatchObject({ ageSec: null, printers: [] });
  phone.sync({ printers: [printer], statuses: { p1: st }, alerts: { p1: 'Look' }, queued: 2 });
  const text = await (await ask('/api/state')).text();
  expect(text).not.toContain('secret');
  expect(JSON.parse(text)).toMatchObject({
    ageSec: 0,
    queued: 2,
    printers: [{ id: 'p1', name: 'One', alert: 'Look', state: 'printing', progress: 40, left: 600 }],
  });
});

test('pause and stop reach the printer, and wrong requests do not', async () => {
  const { phone, calls } = await setup();
  await phone.set(true);
  phone.sync({ printers: [printer], statuses: { p1: st }, alerts: {}, queued: 0 });
  const { ask } = access(phone);
  expect((await ask('/api/action?printer=p1&do=pause', 'POST')).status).toBe(200);
  expect((await ask('/api/action?printer=p1&do=cancel')).status).toBe(404);
  expect((await ask('/api/action?printer=p1&do=print', 'POST')).status).toBe(400);
  expect((await ask('/api/action?printer=nope&do=cancel', 'POST')).status).toBe(404);
  expect(calls).toEqual(['p1:pause', 'changed:p1']);
  // Two phones share one camera read.
  const [a, b] = await Promise.all([ask('/api/camera?printer=p1'), ask('/api/camera?printer=p1')]);
  expect(a.headers.get('content-type')).toBe('image/png');
  expect(new Uint8Array(await b.arrayBuffer())).toEqual(new Uint8Array([0, 1, 2]));
  expect(calls.filter((c) => c === 'camera').length).toBe(1);
});

test('a refused command is reported to the phone', async () => {
  const { phone } = await setup({ act: async () => ({ ok: false, error: 'Printer says no.' }) });
  await phone.set(true);
  phone.sync({ printers: [printer], statuses: { p1: st }, alerts: {}, queued: 0 });
  const res = await access(phone).ask('/api/action?printer=p1&do=cancel', 'POST');
  expect(res.status).toBe(502);
  expect(await res.json()).toEqual({ error: 'Printer says no.' });
});

test('a new link blocks the old one, and guessing gets locked out', async () => {
  const { phone } = await setup();
  await phone.set(true);
  const old = access(phone);
  await phone.newLink();
  expect((await old.ask('/api/state', 'GET', old.key)).status).toBe(401);
  const now = access(phone);
  expect((await now.ask('/api/state')).status).toBe(200);
  for (let i = 0; i < 10; i++) await now.ask('/api/state', 'GET', `guess${i}`);
  expect((await now.ask('/api/state')).status).toBe(429);
});

test('a port in use gives a reason, and only local addresses are served', async () => {
  const blocker = http.createServer();
  await new Promise<void>((done) => blocker.listen(0, '0.0.0.0', done));
  const { phone } = await setup({ port: (blocker.address() as { port: number }).port });
  expect(await phone.set(true)).toMatchObject({ on: false, error: expect.stringContaining('Another program') });
  blocker.close();
  for (const ip of ['127.0.0.1', '::ffff:192.168.1.4', '10.0.0.1', '172.20.1.1', '100.100.1.1', 'fd00::1', 'fe80::1'])
    expect(isLocalAddress(ip)).toBe(true);
  for (const ip of ['8.8.8.8', '172.32.0.1', '192.169.0.1', '2001:db8::1', '', undefined]) expect(isLocalAddress(ip)).toBe(false);
});

test('Tailscale addresses are found and plain home-network addresses need an opt-in', () => {
  expect(isTailscaleAddress('100.64.0.1')).toBe(true);
  expect(isTailscaleAddress('100.127.255.254')).toBe(true);
  expect(isTailscaleAddress('::ffff:100.64.1.2')).toBe(true);
  expect(isTailscaleAddress('100.128.0.1')).toBe(false);
  expect(isTailscaleAddress('192.168.1.5')).toBe(false);
});

test('only loopback and Tailscale peers reach the phone view until the user opts in', () => {
  expect(isAllowedPhonePeer('127.0.0.1', false)).toBe(true);
  expect(isAllowedPhonePeer('100.64.1.2', false)).toBe(true);
  expect(isAllowedPhonePeer('192.168.1.20', false)).toBe(false);
  expect(isAllowedPhonePeer('192.168.1.20', true)).toBe(true);
  expect(isAllowedPhonePeer('8.8.8.8', true)).toBe(false);
});

test('the address list hides home-network links by default', () => {
  const ifaces = {
    lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
    eth: [{ family: 'IPv4', internal: false, address: '192.168.1.20' }],
    tail: [{ family: 'IPv4', internal: false, address: '100.64.1.2' }],
  } as unknown as ReturnType<typeof os.networkInterfaces>;
  expect(ownAddressesFrom(ifaces, false)).toEqual(['100.64.1.2']);
  expect(ownAddressesFrom(ifaces, true)).toEqual(['192.168.1.20', '100.64.1.2']);
});

test('the unencrypted option survives a restart', async () => {
  const { phone, host } = await setup();
  await phone.set(true);
  expect(phone.info().lanAllowed).toBe(false);
  expect(phone.info().links.every((l) => new URL(l).hostname.startsWith('100.'))).toBe(true);
  await phone.setLan(true);
  expect(phone.info().lanAllowed).toBe(true);
  phone.stop();
  const again = new PhoneServer(host);
  servers.push(again);
  await again.restore();
  expect(again.info().lanAllowed).toBe(true);
  await again.setLan(false);
  expect(again.info().lanAllowed).toBe(false);
});
