import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { setKernel } from '../src/core/kernel';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { fetchPrinterStatus, printGcode, runPrinterAction, testPrinter } from '../electron/printer';
import { filamentGrams, formatDuration, jobCost } from '../src/core/printInfo';
import { printFileName, type PrintJob } from '../src/shared/print';
import type { PrinterConfig, PrinterStatus } from '../src/shared/api';
import { useStore } from '../src/renderer/store';

let server: ReturnType<typeof Bun.serve>;
let base = '';
let octoKey = 'secret-key';
let octoState: 'Printing' | 'Paused' | 'Operational' = 'Printing';
let moonState: 'printing' | 'paused' | 'standby' | 'error' = 'printing';
let moonMessage = '';
let octoEffectivePrint = true;
const hits: string[] = [];
const uploads: { name: string; fields: Record<string, string>; body: string }[] = [];
const octoCommands: unknown[] = [];

beforeAll(async () => {
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);

  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      hits.push(`${req.method} ${url.pathname}${url.search}`);
      if (url.pathname.startsWith('/api/') && req.headers.get('x-api-key') !== octoKey) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
      }
      if (url.pathname === '/api/version') {
        return Response.json({ api: '0.1', server: '1.11.2', text: '1.11.2' });
      }
      if (url.pathname === '/api/job' && req.method === 'GET') {
        return Response.json({
          job: { file: { name: 'box.gcode' } },
          progress: {
            completion: octoState === 'Operational' ? 100 : 42.5,
            printTime: 120,
            printTimeLeft: 3600,
          },
          state: octoState,
        });
      }
      if (url.pathname === '/api/printer' && req.method === 'GET') {
        return Response.json({
          temperature: { tool0: { actual: 210.2, target: 215 }, bed: { actual: 60.1, target: 60 } },
          state: {
            text: octoState === 'Operational' ? 'Operational' : octoState,
            flags: { printing: octoState === 'Printing', paused: octoState === 'Paused' },
          },
        });
      }
      if (url.pathname === '/api/files/local' && req.method === 'POST') {
        const form = await req.formData();
        const file = form.get('file') as File;
        uploads.push({
          name: file.name,
          fields: { print: String(form.get('print') ?? '') },
          body: await file.text(),
        });
        return Response.json({ done: true, effectivePrint: octoEffectivePrint }, { status: 201 });
      }
      if (url.pathname === '/api/job' && req.method === 'POST') {
        const body = (await req.json()) as { command?: string; action?: string };
        octoCommands.push(body);
        if (body.command === 'pause') octoState = body.action === 'resume' ? 'Printing' : 'Paused';
        else if (body.command === 'cancel') octoState = 'Operational';
        return Response.json({});
      }
      if (url.pathname === '/server/info') {
        return Response.json({
          result: { moonraker_version: '0.9.0', klippy_connected: true, klippy_state: 'ready' },
        });
      }
      if (url.pathname === '/printer/objects/query') {
        const frac = moonState === 'standby' ? 1 : 0.5;
        return Response.json({
          result: {
            status: {
              print_stats: {
                filename: 'part.gcode',
                state: moonState,
                print_duration: 120,
                message: moonMessage,
                info: { current_layer: 12, total_layer: 120 },
              },
              virtual_sdcard: { progress: frac },
              display_status: { progress: frac },
              extruder: { temperature: 205.4, target: 210 },
              heater_bed: { temperature: 60, target: 60 },
            },
          },
        });
      }
      if (url.pathname === '/server/files/upload' && req.method === 'POST') {
        const form = await req.formData();
        const file = form.get('file') as File;
        uploads.push({
          name: file.name,
          fields: { root: String(form.get('root') ?? '') },
          body: await file.text(),
        });
        return Response.json({ result: { item: {} } }, { status: 201 });
      }
      if (url.pathname === '/printer/print/start' && req.method === 'POST') {
        moonState = 'printing';
        return Response.json({ result: 'ok' });
      }
      if (url.pathname.startsWith('/printer/print/') && req.method === 'POST') {
        if (url.pathname.endsWith('/pause')) moonState = 'paused';
        if (url.pathname.endsWith('/resume')) moonState = 'printing';
        if (url.pathname.endsWith('/cancel')) moonState = 'standby';
        return Response.json({ result: 'ok' });
      }
      return new Response('not found', { status: 404 });
    },
  });
  base = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server.stop(true);
});

function octo(over: Partial<PrinterConfig> = {}): PrinterConfig {
  return { id: 'octo', name: 'Shop Octo', kind: 'octoprint', url: base, apiKey: octoKey, ...over };
}
function moon(over: Partial<PrinterConfig> = {}): PrinterConfig {
  return { id: 'moon', name: 'Shop Klipper', kind: 'moonraker', url: base, apiKey: '', ...over };
}

beforeEach(() => {
  hits.length = 0;
  uploads.length = 0;
  octoCommands.length = 0;
  octoKey = 'secret-key';
  octoState = 'Printing';
  moonState = 'printing';
  moonMessage = '';
  octoEffectivePrint = true;
});

describe('OctoPrint API', () => {
  test('test connection reports the version, and a wrong key gives a clear error', async () => {
    const ok = await testPrinter(octo());
    expect(ok.ok).toBe(true);
    expect(ok.version).toContain('1.11.2');
    const bad = await testPrinter(octo({ apiKey: 'wrong' }));
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('API key');
  });

  test('status reads the job, progress, temperatures and times', async () => {
    const st = await fetchPrinterStatus(octo());
    expect(st.state).toBe('printing');
    expect(st.fileName).toBe('box.gcode');
    expect(st.progress).toBe(42.5);
    expect(st.nozzleTemp).toBe(210.2);
    expect(st.nozzleTarget).toBe(215);
    expect(st.bedTemp).toBe(60.1);
    expect(st.timeElapsed).toBe(120);
    expect(st.timeRemaining).toBe(3600);
    octoState = 'Paused';
    expect((await fetchPrinterStatus(octo())).state).toBe('paused');
    octoState = 'Operational';
    expect((await fetchPrinterStatus(octo())).state).toBe('idle');
  });

  test('upload sends the G-code with print=true', async () => {
    const res = await printGcode(octo(), 'desk-Plate 1.gcode', 'G28\nG1 X1 Y1\n');
    expect(res.ok).toBe(true);
    expect(uploads.length).toBe(1);
    expect(uploads[0].name).toBe('desk-Plate 1.gcode');
    expect(uploads[0].fields.print).toBe('true');
    expect(uploads[0].body).toBe('G28\nG1 X1 Y1\n');
  });

  test('upload reports when OctoPrint did not start the print', async () => {
    octoEffectivePrint = false;
    const res = await printGcode(octo(), 'box.gcode', 'G28\n');
    expect(res.ok).toBe(false);
    expect(res.error).toContain('did not start the print');
  });

  test('pause, resume and cancel send the right commands', async () => {
    expect((await runPrinterAction(octo(), 'pause')).ok).toBe(true);
    expect((await fetchPrinterStatus(octo())).state).toBe('paused');
    expect((await runPrinterAction(octo(), 'resume')).ok).toBe(true);
    expect((await fetchPrinterStatus(octo())).state).toBe('printing');
    expect((await runPrinterAction(octo(), 'cancel')).ok).toBe(true);
    expect(octoCommands).toEqual([{ command: 'pause', action: 'pause' }, { command: 'pause', action: 'resume' }, { command: 'cancel' }]);
  });
});

describe('Moonraker API', () => {
  test('test connection reports Moonraker and Klipper', async () => {
    const res = await testPrinter(moon());
    expect(res.ok).toBe(true);
    expect(res.version).toContain('Moonraker 0.9.0');
    expect(res.version).toContain('ready');
  });

  test('status reads progress, layer, temperatures and remaining time', async () => {
    const st = await fetchPrinterStatus(moon());
    expect(st.state).toBe('printing');
    expect(st.fileName).toBe('part.gcode');
    expect(st.progress).toBe(50);
    expect(st.layer).toBe(12);
    expect(st.layers).toBe(120);
    expect(st.nozzleTemp).toBe(205.4);
    expect(st.bedTemp).toBe(60);
    expect(st.timeElapsed).toBe(120);
    expect(st.timeRemaining).toBe(120);
    expect(st.stateText).toBe('printing');
  });

  test('upload saves to gcodes, then starts the print by file name', async () => {
    const res = await printGcode(moon(), 'part', 'G28\n');
    expect(res.ok).toBe(true);
    expect(uploads[0].name).toBe('part.gcode');
    expect(uploads[0].fields.root).toBe('gcodes');
    expect(uploads[0].body).toBe('G28\n');
    expect(hits).toContain('POST /printer/print/start?filename=part.gcode');
  });

  test('pause, resume and cancel call the matching endpoints', async () => {
    expect((await runPrinterAction(moon(), 'pause')).ok).toBe(true);
    expect((await fetchPrinterStatus(moon())).state).toBe('paused');
    expect((await runPrinterAction(moon(), 'resume')).ok).toBe(true);
    expect((await runPrinterAction(moon(), 'cancel')).ok).toBe(true);
    expect((await fetchPrinterStatus(moon())).state).toBe('idle');
    expect(hits).toContain('POST /printer/print/pause');
    expect(hits).toContain('POST /printer/print/resume');
    expect(hits).toContain('POST /printer/print/cancel');
  });
});

describe('printer address that redirects', () => {
  const seen: string[] = [];
  let target: ReturnType<typeof Bun.serve>;
  let from: ReturnType<typeof Bun.serve>;
  let toLogin = false;
  beforeAll(() => {
    // Says yes to everything, as a web page in front of a printer can do.
    target = Bun.serve({
      port: 0,
      fetch(req) {
        seen.push(`${req.method} ${new URL(req.url).pathname} ${req.headers.get('x-api-key') ?? ''}`);
        return Response.json({ result: 'ok' });
      },
    });
    from = Bun.serve({
      port: 0,
      fetch(req) {
        const { pathname, search } = new URL(req.url);
        return new Response(null, {
          status: 301,
          headers: { location: toLogin ? '/login' : `http://127.0.0.1:${target.port}${pathname}${search}` },
        });
      },
    });
  });
  beforeEach(() => {
    seen.length = 0;
    toLogin = false;
  });
  afterAll(() => {
    target.stop(true);
    from.stop(true);
  });
  const moved = (kind: PrinterConfig['kind']): PrinterConfig => ({
    id: 'moved',
    name: 'Moved',
    kind,
    url: `http://127.0.0.1:${from.port}`,
    apiKey: 'secret',
  });

  for (const kind of ['octoprint', 'moonraker', 'prusalink'] as const) {
    test(`no command reports success, and the key stays: ${kind}`, async () => {
      const results = [
        await printGcode(moved(kind), 'a', 'G28'),
        await runPrinterAction(moved(kind), 'pause'),
        await runPrinterAction(moved(kind), 'cancel'),
        await testPrinter(moved(kind)),
      ];
      expect(results.map((r) => r.ok)).toEqual([false, false, false, false]);
      expect(seen).toEqual([]);
      expect((await fetchPrinterStatus(moved(kind))).state).toBe('offline');
      expect(seen).toEqual([]);
    });
  }

  test('the message gives the address to enter, without the path of the command', async () => {
    const { error } = await testPrinter(moved('octoprint'));
    expect(error).toContain(`Enter http://127.0.0.1:${target.port} in the printer settings`);
  });
  test('a login page is not offered as the address', async () => {
    toLogin = true;
    const { error } = await testPrinter(moved('octoprint'));
    expect(error).toContain('/login');
    expect(error).not.toContain('Enter ');
  });
});

describe('unreachable printer', () => {
  const dead = (kind: PrinterConfig['kind']): PrinterConfig => ({
    id: 'dead',
    name: 'Dead',
    kind,
    url: 'http://127.0.0.1:1',
    apiKey: 'x',
  });

  test('test, status, upload and actions return clear errors instead of throwing', async () => {
    const t = await testPrinter(dead('octoprint'));
    expect(t.ok).toBe(false);
    expect(t.error).toContain('Could not reach the printer');
    expect(t.error).toContain('http://127.0.0.1:1');
    const st = await fetchPrinterStatus(dead('moonraker'));
    expect(st.state).toBe('offline');
    expect(st.error).toContain('Could not reach the printer');
    expect((await printGcode(dead('octoprint'), 'a', 'G28')).ok).toBe(false);
    expect((await runPrinterAction(dead('moonraker'), 'pause')).ok).toBe(false);
  });
});

describe('filament grams, cost and time text', () => {
  test('filamentGrams uses built-in stats, then slicer comments', () => {
    expect(filamentGrams('G28', { layers: 10, filamentMm: 0, filamentCm3: 10, timeSec: 60, extrudedMm: 0, travelMm: 0 }, 1.75)).toBe(12.4);
    expect(filamentGrams('; total filament used [g] = 12.34\n', null, 1.75)).toBe(12.34);
    expect(filamentGrams('; filament used [g] = 7.5\n', null, 1.75)).toBe(7.5);
    expect(filamentGrams('; filament used [mm] = 1000.0\n', null, 1.75)).toBe(2.98);
    expect(filamentGrams('G28\n', null, 1.75)).toBeNull();
  });

  test('jobCost and formatDuration', () => {
    expect(jobCost(100, 20)).toBe(2);
    expect(jobCost(250, 24)).toBe(6);
    expect(jobCost(null, 20)).toBeNull();
    expect(formatDuration(45)).toBe('45 s');
    expect(formatDuration(750)).toBe('12 min 30 s');
    expect(formatDuration(3900)).toBe('1 h 05 min');
    expect(formatDuration(null)).toBe('-');
  });

  test('printFileName makes a safe .gcode name', () => {
    expect(printFileName('Desk', 'Plate 1')).toBe('Desk-Plate 1.gcode');
    expect(printFileName('a/b', 'c:d')).toBe('a_b-c_d.gcode');
    expect(printFileName('', '')).toBe('meshslice-plate.gcode');
    expect(printFileName('x', 'y.gcode')).toBe('x-y.gcode');
  });
});

function status(state: PrinterStatus['state'], progress: number, fileName = 'box.gcode'): PrinterStatus {
  const offline = state === 'offline';
  return {
    state,
    stateText: state,
    fileName,
    progress,
    layer: null,
    layers: null,
    nozzleTemp: offline ? null : 210,
    nozzleTarget: offline ? null : 215,
    bedTemp: offline ? null : 60,
    bedTarget: offline ? null : 60,
    timeElapsed: offline ? null : 60,
    timeRemaining: offline ? null : 120,
    error: offline ? 'Could not reach the printer.' : undefined,
  };
}

describe('store print actions', () => {
  let apiStatus: PrinterStatus;
  let printResult: { ok: boolean; error?: string };
  const calls: string[] = [];
  const printer = (): PrinterConfig => ({
    id: 'p1',
    name: 'Shop',
    kind: 'octoprint',
    url: 'http://127.0.0.1:9',
    apiKey: 'k',
  });

  afterAll(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  beforeEach(() => {
    calls.length = 0;
    apiStatus = status('printing', 40);
    printResult = { ok: true };
    Object.defineProperty(globalThis, 'window', {
      value: {
        api: {
          printerTest: async (cfg: PrinterConfig) => {
            calls.push('test');
            return cfg.url.includes('dead') ? { ok: false, error: 'Nope.' } : { ok: true, version: 'OctoPrint 1.11.2' };
          },
          printerStatus: async () => {
            calls.push('status');
            return apiStatus;
          },
          printerPrint: async (_cfg: PrinterConfig, name: string) => {
            calls.push(`print:${name}`);
            return printResult;
          },
          printerAction: async (_cfg: PrinterConfig, action: string) => {
            calls.push(`action:${action}`);
            return { ok: true };
          },
          secretsSave: async (id: string, secrets: { apiKey?: string; obicoToken?: string }) => {
            calls.push(`secret:${id}:${secrets.apiKey ?? 'unchanged'}:${secrets.obicoToken ?? 'unchanged'}`);
            return { ok: true };
          },
          secretsDelete: async (id: string) => {
            calls.push(`secret-delete:${id}`);
          },
          setDirty: () => {},
          onSlicerProgress: () => () => {},
        },
      },
      configurable: true,
      writable: true,
    });
    useStore.setState({
      objects: [],
      selectedIds: [],
      settings: { ...DEFAULT_SETTINGS },
      gcode: null,
      sliceStats: null,
      sliceSource: null,
      busy: false,
      busyText: '',
      notice: null,
      projectName: 'desk',
      activePlateName: 'Plate 1',
      printers: [],
      activePrinterId: '',
      filamentPricePerKg: 20,
      printHistory: [],
      printStatus: null,
      printWatching: false,
    });
  });

  afterEach(() => {
    const st = useStore.getState();
    useStore.setState({
      printStatus: st.printStatus ? { ...st.printStatus, state: 'idle' } : null,
      printHistory: st.printHistory.map((j) => (j.state === 'printing' ? { ...j, state: 'cancelled' } : j)),
      printWatching: false,
    });
    useStore.getState().stopPrintWatch();
  });

  test('sendPrint needs a printer and sliced G-code', async () => {
    await useStore.getState().sendPrint();
    expect(useStore.getState().notice?.kind).toBe('error');
    expect(useStore.getState().notice?.text).toContain('Add a printer');
    expect(useStore.getState().printHistory.length).toBe(0);

    useStore.setState({ printers: [printer()], activePrinterId: 'p1' });
    await useStore.getState().sendPrint();
    expect(useStore.getState().notice?.text).toContain('Slice the plate first');
    expect(calls.length).toBe(0);
  });

  test('sendPrint uploads the plate, adds a history job with grams and cost, and starts watching', async () => {
    useStore.setState({
      printers: [printer()],
      activePrinterId: 'p1',
      gcode: 'G28\n; total filament used [g] = 25\n',
    });
    await useStore.getState().sendPrint();
    const st = useStore.getState();
    expect(calls).toContain('print:desk-Plate 1.gcode');
    expect(st.busy).toBe(false);
    expect(st.printWatching).toBe(true);
    expect(st.printHistory.length).toBe(1);
    const job = st.printHistory[0];
    expect(job.state).toBe('printing');
    expect(job.printerName).toBe('Shop');
    expect(job.grams).toBe(25);
    expect(job.cost).toBe(0.5);
    expect(st.notice?.text).toContain('Sent');
    await new Promise((r) => setTimeout(r, 0));
    expect(useStore.getState().printStatus?.state).toBe('printing');
  });

  test('sendPrint shows an upload error and keeps history empty', async () => {
    printResult = { ok: false, error: 'The API key was refused.' };
    useStore.setState({
      printers: [printer()],
      activePrinterId: 'p1',
      gcode: 'G28\n',
    });
    await useStore.getState().sendPrint();
    const st = useStore.getState();
    expect(st.busy).toBe(false);
    expect(st.printHistory.length).toBe(0);
    expect(st.notice?.kind).toBe('error');
    expect(st.notice?.text).toContain('API key');
  });

  const openJob = (): PrintJob => ({
    id: 'j1',
    printerId: 'p1',
    printerName: 'Shop',
    fileName: 'desk-Plate 1.gcode',
    startedAt: Date.now() - 60_000,
    endedAt: null,
    state: 'printing',
    grams: 10,
    cost: 0.2,
  });

  test('a finished print marks the job as completed', async () => {
    useStore.setState({
      printers: [printer()],
      activePrinterId: 'p1',
      printStatus: status('printing', 90),
      printHistory: [openJob()],
      printWatching: true,
    });
    apiStatus = status('idle', 100, 'desk-Plate 1.gcode');
    await useStore.getState().refreshPrinterStatus();
    const st = useStore.getState();
    expect(st.printHistory[0].state).toBe('completed');
    expect(st.printHistory[0].endedAt).not.toBeNull();
    expect(st.notice?.kind).toBe('info');
    expect(st.notice?.text).toContain('Print finished');
  });

  test('a print stopped early marks the job as cancelled', async () => {
    useStore.setState({
      printers: [printer()],
      activePrinterId: 'p1',
      printStatus: status('printing', 40),
      printHistory: [openJob()],
      printWatching: true,
    });
    apiStatus = status('idle', 35, 'desk-Plate 1.gcode');
    await useStore.getState().refreshPrinterStatus();
    expect(useStore.getState().printHistory[0].state).toBe('cancelled');
    expect(useStore.getState().notice?.text).toContain('Print stopped');
  });

  test('an error state marks the job as error', async () => {
    useStore.setState({
      printers: [printer()],
      activePrinterId: 'p1',
      printStatus: status('printing', 40),
      printHistory: [openJob()],
      printWatching: true,
    });
    apiStatus = status('error', 40);
    await useStore.getState().refreshPrinterStatus();
    expect(useStore.getState().printHistory[0].state).toBe('error');
    expect(useStore.getState().notice?.kind).toBe('error');
  });

  test('an offline printer does not end the open job and asks to reconnect', async () => {
    useStore.setState({
      printers: [printer()],
      activePrinterId: 'p1',
      printStatus: status('printing', 40),
      printHistory: [openJob()],
      printWatching: true,
    });
    apiStatus = status('offline', 0);
    await useStore.getState().refreshPrinterStatus();
    expect(useStore.getState().printHistory[0].state).toBe('printing');
    expect(useStore.getState().printStatus?.state).toBe('offline');
    expect(useStore.getState().notice?.text).toContain('Lost connection');
    expect(useStore.getState().printWatching).toBe(true);

    // The printer comes back: the next background poll reads it again.
    apiStatus = status('printing', 45);
    await useStore.getState().refreshPrinterStatus();
    expect(useStore.getState().printStatus?.state).toBe('printing');
    expect(useStore.getState().printStatus?.progress).toBe(45);
  });

  test('printerAction sends the command and reads status again', async () => {
    useStore.setState({ printers: [printer()], activePrinterId: 'p1', printStatus: status('printing', 40) });
    apiStatus = status('paused', 40);
    await useStore.getState().printerAction('pause');
    expect(calls).toContain('action:pause');
    expect(useStore.getState().printStatus?.state).toBe('paused');
  });

  test('a job stays linked to its printer after the printer is renamed', async () => {
    useStore.setState({
      printers: [{ ...printer(), name: 'Shop 2' }],
      activePrinterId: 'p1',
      printStatus: status('printing', 50),
      printHistory: [{ ...openJob(), printerName: 'Old name' }],
      printWatching: true,
    });
    apiStatus = status('idle', 100, 'desk-Plate 1.gcode');
    await useStore.getState().refreshPrinterStatus();
    expect(useStore.getState().printHistory[0].state).toBe('completed');
  });

  test('a job of another printer with the same name is not touched', async () => {
    useStore.setState({
      printers: [printer()],
      activePrinterId: 'p1',
      printStatus: null,
      printHistory: [{ ...openJob(), id: 'j2', printerId: 'p2', printerName: 'Shop', startedAt: Date.now() - 60000 }],
      printWatching: true,
    });
    apiStatus = status('idle', 30, 'desk-Plate 1.gcode');
    await useStore.getState().refreshPrinterStatus();
    expect(useStore.getState().printHistory[0].state).toBe('printing');
  });

  test('overlapping status reads run once and finish the job once', async () => {
    useStore.setState({
      printers: [printer()],
      activePrinterId: 'p1',
      printStatus: status('printing', 95),
      printHistory: [openJob()],
      printWatching: true,
    });
    apiStatus = status('idle', 100, 'desk-Plate 1.gcode');
    const refresh = useStore.getState().refreshPrinterStatus;
    await Promise.all([refresh(), refresh()]);
    expect(calls.filter((c) => c === 'status').length).toBe(1);
    expect(useStore.getState().printHistory[0].state).toBe('completed');
  });

  test('testPrinter passes errors back as a result', async () => {
    const res = await useStore.getState().testPrinter({ ...printer(), url: 'http://dead' });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('Nope.');
    const ok = await useStore.getState().testPrinter(printer());
    expect(ok.ok).toBe(true);
  });

  test('savePrinter, setActivePrinter and removePrinter keep the list in order', () => {
    const p2 = { ...printer(), id: 'p2', name: 'Second' };
    useStore.getState().savePrinter(printer());
    useStore.getState().savePrinter(p2);
    expect(useStore.getState().printers.length).toBe(2);
    expect(useStore.getState().activePrinterId).toBe('p2');
    useStore.getState().setActivePrinter('p1');
    expect(useStore.getState().activePrinterId).toBe('p1');
    useStore.getState().removePrinter('p1');
    expect(useStore.getState().printers.length).toBe(1);
    expect(useStore.getState().activePrinterId).toBe('p2');
  });

  test('saving a printer sends its tokens to the OS keychain and removing it deletes them', async () => {
    useStore.getState().savePrinter({ ...printer(), apiKey: 'octo-key', obicoToken: 'obico-key' });
    expect(useStore.getState().printWatching).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toContain('secret:p1:octo-key:obico-key');
    useStore.getState().removePrinter('p1');
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toContain('secret-delete:p1');
    expect(useStore.getState().printWatching).toBe(false);
  });

  test('a key the window never had is not sent as cleared, and a key that a person clears is', async () => {
    const bare = { ...printer(), apiKey: '', obicoToken: '' };
    useStore.setState({ printers: [bare] });
    useStore.getState().savePrinter({ ...bare, name: 'Renamed' });
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toContain('secret:p1:unchanged:unchanged');
    useStore.getState().savePrinter({ ...bare, apiKey: 'typed' });
    useStore.getState().savePrinter(bare);
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.filter((x) => x.startsWith('secret:'))).toEqual([
      'secret:p1:unchanged:unchanged',
      'secret:p1:typed:unchanged',
      'secret:p1::unchanged',
    ]);
  });

  test('an idle read keeps the background watch going', async () => {
    apiStatus = status('idle', 0);
    useStore.getState().savePrinter(printer());
    await new Promise((r) => setTimeout(r, 0));
    await useStore.getState().refreshPrinterStatus();
    expect(useStore.getState().printStatus?.state).toBe('idle');
    expect(useStore.getState().printWatching).toBe(true);
  });
});
