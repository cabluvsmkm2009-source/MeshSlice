import { afterAll, beforeAll, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { alertText, cleanServer, cleanTopic, PhoneAlerts } from '../electron/alerts';
import { addPrintTime, cleanCare, dueTasks, hoursLeft, newCare } from '../src/core/maintenance';

const HOUR = 3_600_000;
const codec = {
  available: async () => true,
  encrypt: async (t: string) => Buffer.from(t).toString('hex'),
  decrypt: async (d: string) => Buffer.from(d, 'hex').toString(),
};
let dir = '';
const got: any[] = [];
let server: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-alerts-'));
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (req) => {
      got.push({ path: new URL(req.url).pathname, ...(await req.json()) });
      return new Response('{}');
    },
  });
});
afterAll(async () => {
  server.stop(true);
  await fs.rm(dir, { recursive: true, force: true });
});

test('maintenance comes due by print hours, once, and starts again after Done', () => {
  let care = newCare();
  let step = addPrintTime(care, 24 * HOUR);
  expect(step.nowDue).toEqual([]);
  step = addPrintTime(step.care, 2 * HOUR);
  expect(step.nowDue.map((t) => t.name)).toEqual(['Clean the bed']);
  // It stays due, but is not told twice.
  expect(addPrintTime(step.care, HOUR).nowDue).toEqual([]);
  care = { ...step.care, tasks: step.care.tasks.map((t) => (t.id === 'first-0' ? { ...t, doneAt: step.care.hours } : t)) };
  expect(dueTasks(care)).toEqual([]);
  expect(hoursLeft(care, care.tasks[0])).toBe(25);
  expect(addPrintTime(care, Number.NaN).care).toBe(care);
  expect(cleanCare(JSON.parse(JSON.stringify({ p: care })))).toEqual({ p: care });
  expect(cleanCare({ p: { hours: 'x', tasks: [{ id: 'a', name: 'b', every: 0 }] }, q: null })).toEqual({ p: { hours: 0, tasks: [] } });
});

test('alerts are off by default, and carry no names unless the person wants that', async () => {
  const file = path.join(dir, 'a.json');
  const alerts = new PhoneAlerts(file, codec);
  const alert = { kind: 'trouble' as const, title: 'Print stopped on Secret One', body: 'secret.gcode' };
  await alerts.restore();
  expect(alerts.info().on).toBe(false);
  expect((await alerts.send(alert)).ok).toBe(false);
  expect(got.length).toBe(0);

  const on = await alerts.set({ on: true, server: `http://127.0.0.1:${server.port}/x` });
  expect(on.topic).toMatch(/^meshslice-[-_A-Za-z0-9]{20}$/);
  expect((await alerts.send(alert)).ok).toBe(true);
  expect(got).toEqual([{ path: '/', topic: on.topic, title: 'MeshSlice Studio', message: 'A printer needs you.', priority: 4 }]);
  // The same alert again right away is not sent twice.
  await alerts.send(alert);
  expect(got.length).toBe(1);

  await alerts.set({ details: true });
  await alerts.send({ ...alert, body: 'other.gcode' });
  expect(got[1]).toMatchObject({ title: 'Print stopped on Secret One', message: 'other.gcode' });

  // The topic is a secret: it is not readable in the file, and comes back after a restart.
  expect(await fs.readFile(file, 'utf8')).not.toContain(on.topic);
  const again = new PhoneAlerts(file, codec);
  await again.restore();
  expect(again.info()).toEqual(alerts.info());
});

test('a wrong server or topic is refused and the old one stays', async () => {
  const alerts = new PhoneAlerts(path.join(dir, 'b.json'), codec);
  const res = await alerts.set({ server: 'file:///etc/passwd' });
  expect(res.error).toBeTruthy();
  expect(res.server).toBe('https://ntfy.sh');
  expect((await alerts.set({ topic: 'a/b' })).error).toBeTruthy();
  expect(cleanServer('https://user:pw@host')).toBe('');
  expect(cleanTopic('ok_1-x')).toBe('ok_1-x');
  expect(alertText({ kind: 'done', title: 'T', body: 'secret' }, false).message).toBe('A print is finished.');
});
