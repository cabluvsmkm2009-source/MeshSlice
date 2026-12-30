import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  fetchPrinterStatus,
  mapPrusaLinkStatus,
  printGcode,
  runPrinterAction,
  runPrinterControl,
  testPrinter,
  webcamStreamUrlFor,
} from '../electron/printer';
import { deleteLibraryFile, listLibrary, readLibraryFile, saveLibraryFile } from '../electron/library';
import { PrinterPushHub, moonrakerWsUrl } from '../electron/printer-push';
import { WebSocketServer } from 'ws';
import { migratePrinterSecrets } from '../src/renderer/printer-secrets';
import { trayStatusOf } from '../src/renderer/print-status';
import { controlGcode } from '../src/core/printerControls';
import { BED_CLEAR_MAX_GAP_MS, busyPrinterIds, keepBedClear, pickNextQueueJob, queueWaitReason } from '../src/core/farmQueue';
import { printJobStats } from '../src/core/printStats';
import { evaluateWatchdog, newWatchdogState, STALL_MS, HEATER_LOW_MS } from '../src/core/printWatchdog';
import { decodeProjectFile, encodeProjectFile, isGzipFile } from '../src/shared/projectCodec';
import type { PrinterConfig, PrinterStatus } from '../src/shared/api';
import type { PrintJob, QueueJob } from '../src/shared/print';

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-farm-test-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

describe('queue scheduling', () => {
  const printers: PrinterConfig[] = [
    { id: 'p1', name: 'One', kind: 'octoprint', url: 'http://one', apiKey: '', model: 'Ender 3' },
    { id: 'p2', name: 'Two', kind: 'moonraker', url: 'http://two', apiKey: '', model: 'Ender 3' },
  ];
  const status = (state: PrinterStatus['state']): PrinterStatus => ({
    state,
    stateText: '',
    fileName: '',
    progress: 0,
    layer: null,
    layers: null,
    nozzleTemp: null,
    nozzleTarget: null,
    bedTemp: null,
    bedTarget: null,
    timeElapsed: null,
    timeRemaining: null,
  });
  const job = (id: string, printerId = ''): QueueJob => ({
    id,
    fileName: `${id}.gcode`,
    printerId,
    createdAt: 1,
    grams: 10,
    cost: 0.2,
    fileId: `file_${id}`,
    madeFor: 'Ender 3',
  });

  /** Pick with every bed confirmed, so these tests look at the other rules only. */
  const pick = (q: QueueJob[], p: PrinterConfig[], s: Record<string, PrinterStatus>, busy: string[] = []) =>
    pickNextQueueJob(
      q,
      p,
      s,
      busy,
      p.map((x) => x.id),
    );

  test('a printer whose bed is not confirmed clear is never picked', () => {
    const idle = { p1: status('idle'), p2: status('idle') };
    expect(pickNextQueueJob([job('a')], printers, idle, [], [])).toBeNull();
    expect(pickNextQueueJob([job('a')], printers, idle, [], ['p2'])?.printer.id).toBe('p2');
    expect(pickNextQueueJob([job('a', 'p1')], printers, idle, [], ['p2'])).toBeNull();
  });

  test('a bed confirmation lasts only while the printer is seen idle without a long gap', () => {
    const t = 1_000_000;
    const all = { p1: t, p2: t };
    expect(keepBedClear(all, { p1: status('idle'), p2: status('printing') }, t + 4000)).toEqual({ p1: t + 4000 });
    expect(keepBedClear(all, { p1: status('offline'), p2: status('error') }, t + 4000)).toEqual({});
    expect(keepBedClear(all, { p1: { ...status('idle'), busy: true } }, t + 4000)).toEqual({});
    expect(keepBedClear(all, { p1: status('idle'), p2: status('idle') }, t + BED_CLEAR_MAX_GAP_MS + 1)).toEqual({});
  });

  test('any-printer job takes the first idle printer and skips busy ones', () => {
    const queue = [job('a')];
    const picked = pick(queue, printers, { p1: status('printing'), p2: status('idle') });
    expect(picked?.job.id).toBe('a');
    expect(picked?.printer.id).toBe('p2');
    expect(pick(queue, printers, { p1: status('offline'), p2: status('paused') })).toBeNull();
  });

  test('a job only starts on a printer it was sliced for', () => {
    const s = { p1: status('idle'), p2: status('idle') };
    const [one, two] = printers;
    const mixed = [{ ...one, model: 'Prusa MK4' }, two];
    expect(pick([job('a')], mixed, s)?.printer.id).toBe('p2');
    expect(pick([job('a', 'p1')], mixed, s)).toBeNull();
    // Nobody checked the match of an any-printer job, so both sides must be known.
    expect(pick([job('a')], [{ ...one, model: '' }], s)).toBeNull();
    expect(pick([{ ...job('a'), madeFor: '' }], printers, s)).toBeNull();
    expect(pick([job('a', 'p1')], [{ ...one, model: '' }], s)?.printer.id).toBe('p1');
    // A job that cannot start does not hold up the next one.
    expect(pick([{ ...job('a'), madeFor: 'Voron' }, job('b')], printers, s)?.job.id).toBe('b');
  });

  test('auto-start skips a short spool and a printer that uses Bambu Connect', () => {
    const s = { p1: status('idle'), p2: status('idle') };
    const beds = ['p1', 'p2'];
    expect(pickNextQueueJob([job('a')], printers, s, [], beds, (p) => (p.id === 'p1' ? 9 : 10))?.printer.id).toBe('p2');
    expect(pickNextQueueJob([job('a')], printers, s, [], beds, () => 9)).toBeNull();
    expect(queueWaitReason(job('a'), printers, () => 9)).toContain('9 g of filament left');
    expect(queueWaitReason(job('a'), printers, () => null)).toBe('');
    const bambu: PrinterConfig = { ...printers[0], kind: 'bambu', bambuMode: 'connect' };
    expect(pick([job('a', 'p1')], [bambu], s)).toBeNull();
    expect(queueWaitReason(job('a', 'p1'), [bambu], () => null)).toContain('Bambu Connect');
    expect(pick([job('a', 'p1')], [{ ...bambu, bambuMode: 'developer' }], s)?.printer.id).toBe('p1');
  });

  test('a busy printer (PrusaLink BUSY) is not schedulable', () => {
    const busy = { ...status('idle'), busy: true };
    expect(pick([job('a')], printers, { p1: busy, p2: status('offline') })).toBeNull();
    expect(pick([job('b', 'p1')], printers, { p1: busy, p2: status('idle') })).toBeNull();
    const printer: PrinterConfig = { id: 'p1', name: 'Prusa', kind: 'prusalink', url: 'http://p', apiKey: '' };
    expect(trayStatusOf(printer, busy, true)).toMatchObject({ text: 'Busy', tone: 'busy' });
  });

  test('a targeted job waits for its own printer and failed jobs are skipped', () => {
    const queue: QueueJob[] = [{ ...job('bad', ''), error: 'upload failed' }, job('target', 'p2'), job('any')];
    const picked = pick(queue, printers, { p1: status('idle'), p2: status('printing') });
    expect(picked?.job.id).toBe('any');
    expect(picked?.printer.id).toBe('p1');
    const pick2 = pick(queue, printers, { p1: status('idle'), p2: status('idle') });
    expect(pick2?.job.id).toBe('target');
    expect(pick2?.printer.id).toBe('p2');
  });

  test('a printer with an open history job is not picked', () => {
    const queue = [job('a')];
    const history = [{ state: 'printing', printerId: 'p1', printerName: 'One' }];
    expect(busyPrinterIds(history, printers)).toEqual(['p1']);
    const picked = pick(queue, printers, { p1: status('idle'), p2: status('offline') }, busyPrinterIds(history, printers));
    expect(picked).toBeNull();
  });
});

describe('history statistics', () => {
  const make = (over: Partial<PrintJob>): PrintJob => ({
    id: 'j',
    printerId: 'p1',
    printerName: 'One',
    fileName: 'a.gcode',
    startedAt: 0,
    endedAt: null,
    state: 'completed',
    grams: null,
    cost: null,
    ...over,
  });

  test('counts finished, failed, stopped, grams, cost and time per printer', () => {
    const stats = printJobStats([
      make({ id: '1', state: 'completed', endedAt: 60000, grams: 20, cost: 0.4 }),
      make({ id: '2', state: 'error', endedAt: 30000, grams: 10, cost: 0.2 }),
      make({ id: '3', state: 'cancelled', endedAt: 15000 }),
      make({ id: '4', state: 'printing', printerId: 'p2', printerName: 'Two' }),
    ]);
    expect(stats.total).toBe(4);
    expect(stats.completed).toBe(1);
    expect(stats.error).toBe(1);
    expect(stats.cancelled).toBe(1);
    expect(stats.printing).toBe(1);
    expect(stats.successRate).toBeCloseTo(1 / 3);
    expect(stats.grams).toBe(30);
    expect(stats.cost).toBeCloseTo(0.6);
    expect(stats.timeSec).toBe(105);
    expect(stats.byPrinter.find((p) => p.printerName === 'Two')).toMatchObject({ total: 1 });
    expect(stats.byPrinter[0]).toMatchObject({ printerName: 'One', total: 3, completed: 1, error: 1, cancelled: 1 });
  });

  test('no finished job gives a null success rate', () => {
    expect(printJobStats([make({ state: 'printing' })]).successRate).toBeNull();
    expect(printJobStats([]).successRate).toBeNull();
  });
});

describe('built-in print watchdog', () => {
  const base = {
    key: 'p1|a.gcode',
    state: 'printing' as const,
    progress: 10,
    layer: 2,
    nozzleTemp: 210,
    nozzleTarget: 210,
  };

  test('alerts after five minutes without progress, once', () => {
    let wd = newWatchdogState();
    let r = evaluateWatchdog(wd, base, 0);
    expect(r.alert).toBe('');
    wd = r.state;
    r = evaluateWatchdog(wd, { ...base, progress: 11 }, 1000);
    expect(r.alert).toBe('');
    wd = r.state;
    const t = STALL_MS + 1000;
    r = evaluateWatchdog(wd, { ...base, progress: 11 }, t);
    expect(r.alert).toContain('No progress');
    expect(r.raised).toBe(true);
    wd = r.state;
    r = evaluateWatchdog(wd, { ...base, progress: 11 }, t + 1000);
    expect(r.raised).toBe(false);
    expect(r.alert).toContain('No progress');
    wd = r.state;
    r = evaluateWatchdog(wd, { ...base, progress: 12 }, t + 2000);
    expect(r.alert).toBe('');
  });

  test('alerts when the nozzle stays far below target for a minute', () => {
    let wd = newWatchdogState();
    let r = evaluateWatchdog(wd, { ...base, nozzleTemp: 150 }, 0);
    expect(r.alert).toBe('');
    wd = r.state;
    r = evaluateWatchdog(wd, { ...base, nozzleTemp: 150 }, HEATER_LOW_MS + 100);
    expect(r.alert).toContain('nozzle');
    wd = r.state;
    r = evaluateWatchdog(wd, { ...base, nozzleTemp: 200 }, HEATER_LOW_MS + 500);
    expect(r.alert).toBe('');
  });

  test('reports a printer error and clears when the printer is idle', () => {
    const r = evaluateWatchdog(newWatchdogState(), { ...base, state: 'error', error: 'Heater failed' }, 0);
    expect(r.alert).toContain('Heater failed');
    const idle = evaluateWatchdog(r.state, { ...base, state: 'idle' }, 1000);
    expect(idle.alert).toBe('');
  });
});

describe('printer control G-code', () => {
  test('builds temperatures, fan, speed, jog, home and motors off', () => {
    expect(controlGcode('octoprint', { type: 'temperature', heater: 'nozzle', target: 210.5 })).toEqual({
      ok: true,
      commands: ['M104 S210.5'],
    });
    expect(controlGcode('moonraker', { type: 'temperature', heater: 'bed', target: 60 })).toEqual({
      ok: true,
      commands: ['M140 S60'],
    });
    expect(controlGcode('octoprint', { type: 'fan', percent: 50 })).toEqual({ ok: true, commands: ['M106 S128'] });
    expect(controlGcode('octoprint', { type: 'fan', percent: 0 })).toEqual({ ok: true, commands: ['M107'] });
    expect(controlGcode('octoprint', { type: 'speed', percent: 120 })).toEqual({ ok: true, commands: ['M220 S120'] });
    expect(controlGcode('octoprint', { type: 'jog', axis: 'x', distance: -10, feed: 3000 })).toEqual({
      ok: true,
      commands: ['G91', 'G1 X-10 F3000', 'G90'],
    });
    expect(controlGcode('octoprint', { type: 'home' })).toEqual({ ok: true, commands: ['G28'] });
    expect(controlGcode('octoprint', { type: 'motors-off' })).toEqual({ ok: true, commands: ['M84'] });
  });

  test('calibration and firmware use the right flavor command', () => {
    expect(controlGcode('moonraker', { type: 'calibrate', target: 'bed-mesh' }).commands).toEqual(['BED_MESH_CALIBRATE']);
    expect(controlGcode('moonraker', { type: 'calibrate', target: 'pid-nozzle' }).commands).toEqual([
      'PID_CALIBRATE HEATER=extruder TARGET=210',
    ]);
    expect(controlGcode('moonraker', { type: 'calibrate', target: 'pid-bed' }).commands).toEqual([
      'PID_CALIBRATE HEATER=heater_bed TARGET=60',
    ]);
    expect(controlGcode('octoprint', { type: 'calibrate', target: 'bed-mesh' }).commands).toEqual(['G29']);
    expect(controlGcode('octoprint', { type: 'calibrate', target: 'pid-nozzle' }).commands).toEqual(['M303 E0 S210 C5']);
    expect(controlGcode('octoprint', { type: 'calibrate', target: 'pid-bed' }).commands).toEqual(['M303 E-1 S60 C5']);
    expect(controlGcode('moonraker', { type: 'firmware-restart' }).commands).toEqual(['FIRMWARE_RESTART']);
    expect(controlGcode('octoprint', { type: 'firmware-restart' }).commands).toEqual(['M999']);
    expect(controlGcode('octoprint', { type: 'emergency-stop' }).commands).toEqual(['M112']);
  });

  test('bad values and PrusaLink controls give clear errors', () => {
    expect(controlGcode('octoprint', { type: 'temperature', heater: 'nozzle', target: 500 }).ok).toBe(false);
    expect(controlGcode('octoprint', { type: 'fan', percent: 120 }).ok).toBe(false);
    expect(controlGcode('octoprint', { type: 'speed', percent: 10 }).ok).toBe(false);
    expect(controlGcode('octoprint', { type: 'jog', axis: 'x', distance: 0, feed: 3000 }).ok).toBe(false);
    // Empty number fields become NaN and must never turn into a 0 command (for example M104 S0).
    expect(controlGcode('octoprint', { type: 'temperature', heater: 'nozzle', target: Number.NaN }).ok).toBe(false);
    expect(controlGcode('octoprint', { type: 'fan', percent: Number.NaN }).ok).toBe(false);
    expect(controlGcode('octoprint', { type: 'jog', axis: 'x', distance: Number.NaN, feed: 3000 }).ok).toBe(false);
    expect(controlGcode('prusalink', { type: 'home' }).error).toContain('PrusaLink');
  });
});

describe('print library', () => {
  test('saves, lists, reads and deletes G-code files', async () => {
    const dir = await tempDir();
    const saved = await saveLibraryFile(dir, 'Box Print', 'G28\nG1 X1\n', 12.5, 0.25);
    expect(saved.ok).toBe(true);
    expect(saved.file?.name).toBe('Box Print.gcode');
    const id = saved.file!.id;
    const list = await listLibrary(dir);
    expect(list.files.length).toBe(1);
    expect(list.files[0].grams).toBe(12.5);
    const read = await readLibraryFile(dir, id);
    expect(read.ok).toBe(true);
    expect(read.gcode).toBe('G28\nG1 X1\n');
    await deleteLibraryFile(dir, id);
    expect((await listLibrary(dir)).files).toEqual([]);
    expect((await readLibraryFile(dir, id)).ok).toBe(false);
  });

  test('rejects empty G-code and bad ids without touching outside files', async () => {
    const dir = await tempDir();
    expect((await saveLibraryFile(dir, 'x.gcode', '   ', null, null)).ok).toBe(false);
    expect((await readLibraryFile(dir, '../secret')).ok).toBe(false);
    await deleteLibraryFile(dir, '../secret');
  });
});

describe('compressed project files', () => {
  test('gzip round-trip and plain JSON fallback', () => {
    const text = JSON.stringify({ format: 'meshslice-project', data: 'A'.repeat(5000) });
    const packed = encodeProjectFile(text);
    expect(isGzipFile(packed)).toBe(true);
    expect(packed.length).toBeLessThan(text.length);
    expect(decodeProjectFile(packed)).toBe(text);
    const plain = new TextEncoder().encode(text);
    expect(decodeProjectFile(plain)).toBe(text);
  });

  test('a small project that does not compress stays plain', () => {
    const text = '{}';
    const packed = encodeProjectFile(text);
    expect(decodeProjectFile(packed)).toBe(text);
  });

  test('a project that says it unpacks to more than can be read is refused before it is unpacked', () => {
    const packed = encodeProjectFile('a'.repeat(1000));
    new DataView(packed.buffer, packed.byteOffset).setUint32(packed.length - 4, 2 ** 29 + 1, true);
    expect(() => decodeProjectFile(packed)).toThrow('too large');
    // A file that lies about its size gets no more memory than it asked for.
    new DataView(packed.buffer, packed.byteOffset).setUint32(packed.length - 4, 10, true);
    expect(decodeProjectFile(packed).length).toBeLessThanOrEqual(10);
  });
});

describe('WebSocket URL and live stream URL', () => {
  test('Moonraker WebSocket address uses ws or wss', () => {
    expect(moonrakerWsUrl('http://klipper.local:7125')).toBe('ws://klipper.local:7125/websocket');
    expect(moonrakerWsUrl('https://klipper.example/')).toBe('wss://klipper.example/websocket');
    expect(moonrakerWsUrl('klipper.local:7125/sub/')).toBe('ws://klipper.local:7125/sub/websocket');
    expect(() => moonrakerWsUrl('')).toThrow('empty');
  });

  test('live stream resolves on the printer address and refuses other schemes', () => {
    const octo: PrinterConfig = {
      id: 'o',
      name: 'O',
      kind: 'octoprint',
      url: 'http://printer.local',
      apiKey: '',
      webcamStreamUrl: '/webcam/?action=stream',
    };
    expect(webcamStreamUrlFor(octo)).toBe('http://printer.local/webcam/?action=stream');
    expect(webcamStreamUrlFor({ ...octo, webcamStreamUrl: 'https://cam.example/live.mjpg' })).toBe('https://cam.example/live.mjpg');
    expect(() => webcamStreamUrlFor({ ...octo, webcamStreamUrl: 'file:///tmp/x' })).toThrow('must start');
  });

  test('page security policy allows live camera images over http and https', async () => {
    const indexHtml = await fs.readFile(path.resolve(import.meta.dir, '..', 'index.html'), 'utf8');
    const viteConfig = await fs.readFile(path.resolve(import.meta.dir, '..', 'vite.config.ts'), 'utf8');
    for (const text of [indexHtml, viteConfig]) {
      const directive = text.match(/img-src[^;"`]*/)?.[0] ?? '';
      expect(directive).toContain('http:');
      expect(directive).toContain('https:');
    }
  });
});

describe('PrusaLink local API', () => {
  let server: ReturnType<typeof Bun.serve>;
  let base = '';
  const hits: string[] = [];
  let state = 'PRINTING';
  let uploadHeaders: Record<string, string> = {};
  let uploaded = '';
  let started = 0;
  let jobId = 7;

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        hits.push(`${req.method} ${url.pathname}${url.search}`);
        if (req.headers.get('x-api-key') !== 'pl-key') return new Response('no', { status: 401 });
        if (url.pathname === '/api/version') return Response.json({ api: '0.9.0' });
        if (url.pathname === '/api/v1/status') {
          return Response.json({
            printer: {
              state,
              temp_nozzle: 215.5,
              target_nozzle: 215,
              temp_bed: 60,
              target_bed: 60,
              status_printer: { ok: true, message: '' },
            },
            job: { id: jobId, progress: 42, time_printing: 600, time_remaining: 900 },
          });
        }
        if (url.pathname === '/api/v1/job' && req.method === 'GET') {
          if (state === 'IDLE') return new Response(null, { status: 204 });
          return Response.json({
            id: jobId,
            progress: 42,
            time_printing: 600,
            time_remaining: 900,
            file: { name: 'part.gcode', display_name: 'Part.gcode' },
          });
        }
        if (url.pathname === '/api/v1/storage') {
          return Response.json({
            storage_list: [
              { path: 'local', read_only: true, available: true },
              { path: 'usb', read_only: false, available: true },
            ],
          });
        }
        if (url.pathname === '/api/v1/files/usb/part.gcode' && req.method === 'PUT') {
          uploadHeaders = {
            overwrite: req.headers.get('overwrite') ?? '',
            printAfter: req.headers.get('print-after-upload') ?? '',
            type: req.headers.get('content-type') ?? '',
          };
          uploaded = await req.text();
          return new Response(null, { status: 201 });
        }
        if (url.pathname === '/api/v1/files/usb/part.gcode' && req.method === 'POST') {
          started++;
          state = 'PRINTING';
          return new Response(null, { status: 204 });
        }
        if (url.pathname === `/api/v1/job/${jobId}/pause` && req.method === 'PUT') {
          state = 'PAUSED';
          return new Response(null, { status: 204 });
        }
        if (url.pathname === `/api/v1/job/${jobId}/resume` && req.method === 'PUT') {
          state = 'PRINTING';
          return new Response(null, { status: 204 });
        }
        if (url.pathname === `/api/v1/job/${jobId}` && req.method === 'DELETE') {
          state = 'IDLE';
          return new Response(null, { status: 204 });
        }
        return new Response('not found', { status: 404 });
      },
    });
    base = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => server.stop(true));
  beforeEach(() => {
    hits.length = 0;
    state = 'PRINTING';
    uploadHeaders = {};
    uploaded = '';
    started = 0;
    jobId = 7;
  });

  const cfg = (over: Partial<PrinterConfig> = {}): PrinterConfig => ({
    id: 'prusa',
    name: 'Prusa',
    kind: 'prusalink',
    url: base,
    apiKey: 'pl-key',
    ...over,
  });

  test('test, status and job file reading', async () => {
    const t = await testPrinter(cfg());
    expect(t).toEqual({ ok: true, version: 'PrusaLink 0.9.0' });
    const st = await fetchPrinterStatus(cfg());
    expect(st.state).toBe('printing');
    expect(st.progress).toBe(42);
    expect(st.nozzleTemp).toBe(215.5);
    expect(st.bedTemp).toBe(60);
    expect(st.timeRemaining).toBe(900);
    expect(st.fileName).toBe('Part.gcode');
  });

  test('maps states and attention messages', () => {
    expect(mapPrusaLinkStatus({ printer: { state: 'PAUSED' } }).state).toBe('paused');
    expect(mapPrusaLinkStatus({ printer: { state: 'ATTENTION' } }).state).toBe('paused');
    const err = mapPrusaLinkStatus({
      printer: { state: 'ERROR', status_printer: { ok: false, message: 'Filament runout' } },
    });
    expect(err.state).toBe('error');
    expect(err.error).toContain('Filament runout');
    expect(mapPrusaLinkStatus({ printer: { state: 'IDLE' } }).state).toBe('idle');
    expect(mapPrusaLinkStatus({ printer: { state: 'BUSY' } })).toMatchObject({ state: 'idle', busy: true });
  });

  test('upload picks writable storage and starts the print after the upload', async () => {
    const res = await printGcode(cfg(), 'part', 'G28\n');
    expect(res.ok).toBe(true);
    expect(uploaded).toBe('G28\n');
    expect(uploadHeaders.overwrite).toBe('?1');
    expect(uploadHeaders.printAfter).toBe('');
    expect(started).toBe(1);
    expect(hits).toContain('PUT /api/v1/files/usb/part.gcode');
    expect(hits).toContain('POST /api/v1/files/usb/part.gcode');
  });

  test('pause, resume and cancel use the job id', async () => {
    expect((await runPrinterAction(cfg(), 'pause')).ok).toBe(true);
    expect((await fetchPrinterStatus(cfg())).state).toBe('paused');
    expect((await runPrinterAction(cfg(), 'resume')).ok).toBe(true);
    expect((await runPrinterAction(cfg(), 'cancel')).ok).toBe(true);
    expect(hits).toContain('PUT /api/v1/job/7/pause');
    expect(hits).toContain('PUT /api/v1/job/7/resume');
    expect(hits).toContain('DELETE /api/v1/job/7');
    // Idle has no job to control.
    const idle = await runPrinterAction(cfg(), 'pause');
    expect(idle.ok).toBe(false);
    expect(idle.error).toContain('no active job');
  });

  test('direct controls are refused with a clear message', async () => {
    const res = await runPrinterControl(cfg(), { type: 'home' });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('PrusaLink');
  });
});

describe('OctoPrint and Moonraker direct controls', () => {
  let server: ReturnType<typeof Bun.serve>;
  let base = '';
  let octoCommands: unknown = null;
  let moonScript = '';
  let moonStops = 0;

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === '/printer/emergency_stop' && req.method === 'POST') {
          moonStops++;
          return Response.json({ result: 'ok' });
        }
        if (url.pathname === '/api/printer/command' && req.method === 'POST') {
          octoCommands = await req.json();
          return Response.json({});
        }
        if (url.pathname === '/printer/gcode/script' && req.method === 'POST') {
          moonScript = url.searchParams.get('script') ?? '';
          return Response.json({ result: 'ok' });
        }
        return new Response('not found', { status: 404 });
      },
    });
    base = `http://127.0.0.1:${server.port}`;
  });
  afterAll(() => server.stop(true));
  beforeEach(() => {
    octoCommands = null;
    moonScript = '';
    moonStops = 0;
  });

  test('the Klipper emergency stop uses its own endpoint and is never queued as a script', async () => {
    const moon: PrinterConfig = { id: 'm', name: 'M', kind: 'moonraker', url: base, apiKey: '' };
    expect(await runPrinterControl(moon, { type: 'emergency-stop' })).toEqual({ ok: true });
    expect(moonStops).toBe(1);
    expect(moonScript).toBe('');
    const octo: PrinterConfig = { id: 'o', name: 'O', kind: 'octoprint', url: base, apiKey: 'k' };
    expect((await runPrinterControl(octo, { type: 'emergency-stop' })).ok).toBe(true);
    expect(octoCommands).toEqual({ commands: ['M112'] });
    expect(moonStops).toBe(1);
  });

  test('OctoPrint receives a command list and Moonraker a script', async () => {
    const octo: PrinterConfig = { id: 'o', name: 'O', kind: 'octoprint', url: base, apiKey: 'k' };
    const moon: PrinterConfig = { id: 'm', name: 'M', kind: 'moonraker', url: base, apiKey: '' };
    expect((await runPrinterControl(octo, { type: 'temperature', heater: 'nozzle', target: 210 })).ok).toBe(true);
    expect(octoCommands).toEqual({ commands: ['M104 S210'] });
    expect((await runPrinterControl(moon, { type: 'jog', axis: 'y', distance: 5, feed: 1500 })).ok).toBe(true);
    expect(moonScript).toBe('G91\nG1 Y5 F1500\nG90');
    expect((await runPrinterControl(octo, { type: 'temperature', heater: 'bed', target: 999 })).ok).toBe(false);
    expect((await runPrinterControl(moon, { type: 'home' })).error).toBeUndefined();
    expect((await runPrinterControl(moon, { type: 'calibrate', target: 'pid-nozzle' })).ok).toBe(true);
    expect(moonScript).toBe('PID_CALIBRATE HEATER=extruder TARGET=210');
    expect((await runPrinterControl(octo, { type: 'calibrate', target: 'pid-bed' })).ok).toBe(true);
    expect(octoCommands).toEqual({ commands: ['M303 E-1 S60 C5'] });
  });
});

describe('printer keychain migration', () => {
  const page = (over: Partial<PrinterConfig> = {}): PrinterConfig => ({
    id: 'p1',
    name: 'Printer',
    kind: 'octoprint',
    url: 'http://p',
    apiKey: 'old-page-key',
    obicoToken: 'old-obico',
    ...over,
  });

  test('legacy page tokens are saved once and scrubbed after success', async () => {
    const calls: unknown[] = [];
    const res = await migratePrinterSecrets([page()], {}, async (id, secrets) => {
      calls.push([id, secrets]);
      return { ok: true };
    });
    expect(res.migrated).toBe(true);
    expect(res.needsScrub).toBe(true);
    expect(calls).toEqual([['p1', { apiKey: 'old-page-key', obicoToken: 'old-obico' }]]);
    expect(res.printers[0]).toMatchObject({ apiKey: 'old-page-key', obicoToken: 'old-obico' });
  });

  test('a keychain token wins over an old page copy', async () => {
    let saved = 0;
    const res = await migratePrinterSecrets([page()], { p1: { apiKey: 'keychain-key', obicoToken: 'keychain-obico' } }, async () => {
      saved++;
      return { ok: true };
    });
    expect(saved).toBe(0);
    expect(res.migrated).toBe(true);
    expect(res.printers[0].apiKey).toBe('keychain-key');
    expect(res.printers[0].obicoToken).toBe('keychain-obico');
  });

  test('a failed save keeps page tokens and asks for no scrub', async () => {
    const noKeychain = await migratePrinterSecrets([page()], {}, undefined);
    expect(noKeychain.migrated).toBe(false);
    expect(noKeychain.needsScrub).toBe(false);
    expect(noKeychain.error).toContain('keychain');
    expect(noKeychain.printers[0].apiKey).toBe('old-page-key');
    const refused = await migratePrinterSecrets([page()], {}, async () => ({ ok: false, error: 'Keychain locked.' }));
    expect(refused.migrated).toBe(false);
    expect(refused.needsScrub).toBe(false);
    expect(refused.error).toBe('Keychain locked.');
    expect(refused.printers[0].apiKey).toBe('old-page-key');
  });

  test('keychain tokens load when the page has none', async () => {
    const res = await migratePrinterSecrets([page({ apiKey: '', obicoToken: '' })], { p1: { apiKey: 'kc' } }, undefined);
    expect(res.migrated).toBe(true);
    expect(res.needsScrub).toBe(false);
    expect(res.printers[0].apiKey).toBe('kc');
  });
});

describe('Moonraker WebSocket push hub', () => {
  test('connects, subscribes and emits an event on a status notification', async () => {
    const wss = new WebSocketServer({ port: 0 });
    const received: { method?: string }[] = [];
    wss.on('connection', (ws) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { method?: string };
        received.push(msg);
        if (msg.method === 'printer.objects.subscribe') {
          ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'notify_status_update', params: [{}, 1] }));
        }
      });
    });
    await new Promise<void>((resolve) => wss.on('listening', () => resolve()));
    const port = (wss.address() as { port: number }).port;
    const events: { printerId: string; connected?: boolean }[] = [];
    const hub = new PrinterPushHub((ev) => events.push(ev));
    try {
      hub.sync([
        {
          id: 'm1',
          name: 'Klipper',
          kind: 'moonraker',
          url: `http://127.0.0.1:${port}`,
          apiKey: 'key',
        },
      ]);
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        if (received.length > 0 && events.some((ev) => ev.printerId === 'm1' && ev.connected === undefined)) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(received.some((m) => m.method === 'printer.objects.subscribe')).toBe(true);
      expect(events.some((ev) => ev.printerId === 'm1' && ev.connected === true)).toBe(true);
      expect(events.some((ev) => ev.printerId === 'm1' && ev.connected === undefined)).toBe(true);
    } finally {
      hub.stop();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  });
});
