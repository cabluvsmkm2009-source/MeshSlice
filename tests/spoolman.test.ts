import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { listSpoolmanSpools, spoolmanBaseUrl, testSpoolman, useSpoolman } from '../electron/spoolman';
import { fetchPrinterStatus as fetchStatusFromPrinter } from '../electron/printer';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { loadStoredState, saveStoredState } from '../src/renderer/persist';
import { useStore } from '../src/renderer/store';
import type { PrinterConfig, PrinterStatus } from '../src/shared/api';
import type { PrintJob } from '../src/shared/print';

const OCTO_KEY = 'octo-key';
let base = '';
let spoolmanBreak = false;
let serverMissing = false;
const useCalls: { id: string; body: Record<string, unknown> }[] = [];
const hits: string[] = [];
let spools: {
  id: number;
  remaining_weight: number | null;
  used_weight: number;
  filament: { name: string; material: string; color_hex: string | null; weight: number; vendor: { name: string } | null };
}[] = [];

function resetSpools(): void {
  spools = [
    {
      id: 3,
      remaining_weight: 712.5,
      used_weight: 287.5,
      filament: { name: 'Galaxy Black', material: 'PLA', color_hex: '1a2b3c', weight: 1000, vendor: { name: 'Prusament' } },
    },
    {
      id: 4,
      remaining_weight: null,
      used_weight: 250,
      filament: { name: 'Clear PETG', material: 'PETG', color_hex: null, weight: 1000, vendor: null },
    },
  ];
}

const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    hits.push(`${req.method} ${url.pathname}${url.search}`);
    if (url.pathname.startsWith('/api/v1/')) {
      if (url.pathname === '/api/v1/info') {
        if (serverMissing) return Response.json({ detail: 'Not found.' }, { status: 404 });
        return Response.json({ version: '0.27.0' });
      }
      if (url.pathname === '/api/v1/spool' && req.method === 'GET') {
        if (serverMissing) return Response.json({ detail: 'Not found.' }, { status: 404 });
        return Response.json(spools);
      }
      const useMatch = url.pathname.match(/^\/api\/v1\/spool\/(\d+)\/use$/);
      if (useMatch && req.method === 'PUT') {
        const id = useMatch[1];
        const body = (await req.json()) as Record<string, unknown>;
        useCalls.push({ id, body });
        const sp = spools.find((s) => String(s.id) === id);
        if (!sp) return Response.json({ message: 'Spool not found' }, { status: 404 });
        if (typeof body.use_weight !== 'number' || typeof body.use_length === 'number') {
          return Response.json({ message: 'Either use_weight or use_length must be specified.' }, { status: 400 });
        }
        sp.remaining_weight = Math.max(0, (sp.remaining_weight ?? 0) - body.use_weight);
        return Response.json(sp);
      }
      const oneMatch = url.pathname.match(/^\/api\/v1\/spool\/(\d+)$/);
      if (oneMatch && req.method === 'GET') {
        if (spoolmanBreak) return Response.json({ message: 'Server error' }, { status: 500 });
        const sp = spools.find((s) => String(s.id) === oneMatch[1]);
        if (!sp) return Response.json({ message: 'Spool not found' }, { status: 404 });
        return Response.json(sp);
      }
      return new Response('not found', { status: 404 });
    }
    // Local OctoPrint stand-in for the linked printer status.
    if (url.pathname.startsWith('/api/')) {
      if (req.headers.get('x-api-key') !== OCTO_KEY) return new Response('Unauthorized', { status: 401 });
      if (url.pathname === '/api/version') return Response.json({ text: '1.11.2' });
      if (url.pathname === '/api/job') {
        return Response.json({
          job: { file: { name: 'desk-Plate 1.gcode' } },
          progress: { completion: 40, printTime: 60, printTimeLeft: 120 },
          state: 'Printing',
        });
      }
      if (url.pathname === '/api/printer') {
        return Response.json({
          temperature: { tool0: { actual: 210, target: 215 }, bed: { actual: 60, target: 60 } },
          state: { text: 'Printing', flags: { printing: true } },
        });
      }
    }
    return new Response('not found', { status: 404 });
  },
});
base = `http://127.0.0.1:${server.port}`;

afterAll(() => {
  server.stop(true);
  delete (globalThis as { window?: unknown }).window;
});

beforeEach(() => {
  hits.length = 0;
  useCalls.length = 0;
  spoolmanBreak = false;
  serverMissing = false;
  resetSpools();
});

const octo = (over: Partial<PrinterConfig> = {}): PrinterConfig => ({
  id: 'p1',
  name: 'Shop',
  kind: 'octoprint',
  url: base,
  apiKey: OCTO_KEY,
  ...over,
});
const linked = (over: Partial<PrinterConfig> = {}): PrinterConfig =>
  octo({ spoolmanUrl: base, spoolmanSpoolId: '3', ...over });

describe('Spoolman API', () => {
  test('test connection reads the version and explains an unreachable server or a wrong address', async () => {
    expect(await testSpoolman(base)).toEqual({ ok: true, version: 'Spoolman 0.27.0' });
    expect(spoolmanBaseUrl('')).toBe('http://spoolman.local:7912');
    expect(spoolmanBaseUrl(' spoolman.local:7912 ')).toBe('http://spoolman.local:7912');
    // A pasted API address still works: /api/v1 is dropped.
    expect(spoolmanBaseUrl('http://host:7912/api/v1/')).toBe('http://host:7912');
    expect(await testSpoolman(`${base}/api/v1`)).toEqual({ ok: true, version: 'Spoolman 0.27.0' });
    const dead = await testSpoolman('http://127.0.0.1:1');
    expect(dead.ok).toBe(false);
    expect(dead.error).toContain('Could not reach Spoolman at http://127.0.0.1:1');
    serverMissing = true;
    const wrong = await listSpoolmanSpools(base);
    expect(wrong.ok).toBe(false);
    expect(wrong.error).toContain('A Spoolman address has no /api/v1 at the end.');
    const wrongInfo = await testSpoolman(base);
    expect(wrongInfo.ok).toBe(false);
    expect(wrongInfo.error).toContain('A Spoolman address has no /api/v1 at the end.');
  });

  test('lists the spools with remaining weight, computed weight fallback, color and name', async () => {
    const res = await listSpoolmanSpools(base);
    expect(res.ok).toBe(true);
    expect(res.spools).toEqual([
      { id: '3', name: 'Galaxy Black · Prusament', material: 'PLA', colorHex: '1A2B3C', remainingWeight: 712.5 },
      { id: '4', name: 'Clear PETG', material: 'PETG', colorHex: '', remainingWeight: 750 },
    ]);
    expect(hits).toContain('GET /api/v1/spool');
  });

  test('a linked spool shows in the printer status, and a Spoolman problem never takes the printer offline', async () => {
    const st = await fetchStatusFromPrinter(linked());
    expect(st.state).toBe('printing');
    expect(st.spoolman).toEqual({
      spoolId: '3',
      name: 'Galaxy Black · Prusament',
      colorHex: '1A2B3C',
      remainingWeight: 712.5,
    });
    expect(hits).toContain('GET /api/v1/spool/3');

    spoolmanBreak = true;
    const broken = await fetchStatusFromPrinter(linked());
    expect(broken.state).toBe('printing');
    expect(broken.spoolman?.error).toContain('Spoolman answered with status 500');

    spoolmanBreak = false;
    const missing = await fetchStatusFromPrinter(linked({ spoolmanSpoolId: '99' }));
    expect(missing.state).toBe('printing');
    expect(missing.spoolman?.error).toContain('Spoolman could not find that spool');

    // A printer without a Spoolman link does not call Spoolman.
    hits.length = 0;
    const plain = await fetchStatusFromPrinter(octo());
    expect(plain.spoolman).toBeUndefined();
    expect(hits.some((h) => h.startsWith('/api/v1'))).toBe(false);
  });

  test('use subtracts the weight from the spool and reports clear errors', async () => {
    const res = await useSpoolman(base, '3', 12.345);
    expect(res.ok).toBe(true);
    expect(res.remainingWeight).toBeCloseTo(700.15, 2);
    expect(useCalls).toEqual([{ id: '3', body: { use_weight: 12.35 } }]);

    const zero = await useSpoolman(base, '3', 0);
    expect(zero.ok).toBe(false);
    expect(zero.error).toBe('There is no filament weight to subtract.');
    const noSpool = await useSpoolman(base, '', 5);
    expect(noSpool.ok).toBe(false);
    expect(noSpool.error).toBe('No Spoolman spool is linked to this printer.');
    const missing = await useSpoolman(base, '99', 5);
    expect(missing.ok).toBe(false);
    expect(missing.error).toContain('Spoolman could not find that spool');
    // A broken server answer gives the message from Spoolman.
    const dead = await useSpoolman('http://127.0.0.1:1', '3', 5);
    expect(dead.ok).toBe(false);
    expect(dead.error).toContain('Could not reach Spoolman at http://127.0.0.1:1');
  });

});

function baseStatus(over: Partial<PrinterStatus> = {}): PrinterStatus {
  return {
    state: 'printing',
    stateText: 'printing',
    fileName: 'desk-Plate 1.gcode',
    progress: 40,
    layer: null,
    layers: null,
    nozzleTemp: 210,
    nozzleTarget: 215,
    bedTemp: 60,
    bedTarget: 60,
    timeElapsed: 60,
    timeRemaining: 120,
    ...over,
  };
}

describe('store Spoolman actions', () => {
  let apiStatus: PrinterStatus;
  let printResult: { ok: boolean; error?: string };
  let spoolmanTestResult: { ok: boolean; version?: string; error?: string };
  let spoolmanUseResult: { ok: boolean; remainingWeight?: number | null; error?: string };
  let spoolmanSpoolsResult: { ok: boolean; spools?: unknown[]; error?: string };
  const calls: string[] = [];
  const printer = (over: Partial<PrinterConfig> = {}): PrinterConfig => ({
    id: 'p1',
    name: 'Shop',
    kind: 'octoprint',
    url: 'http://127.0.0.1:9',
    apiKey: 'k',
    spoolmanUrl: base,
    spoolmanSpoolId: '3',
    ...over,
  });

  beforeEach(() => {
    calls.length = 0;
    apiStatus = baseStatus();
    printResult = { ok: true };
    spoolmanTestResult = { ok: true, version: 'Spoolman 0.27.0' };
    spoolmanUseResult = { ok: true, remainingWeight: 700.5 };
    spoolmanSpoolsResult = { ok: true, spools: [] };
    Object.defineProperty(globalThis, 'window', {
      value: {
        api: {
          printerTest: async () => {
            calls.push('printerTest');
            return { ok: true, version: 'OctoPrint 1.11.2' };
          },
          obicoTest: async () => {
            calls.push('obicoTest');
            return { ok: true, version: 'Obico 1.0.0' };
          },
          spoolmanTest: async (url: string) => {
            calls.push(`spoolmanTest:${url}`);
            return spoolmanTestResult;
          },
          spoolmanSpools: async (url: string) => {
            calls.push(`spoolmanSpools:${url}`);
            return spoolmanSpoolsResult;
          },
          spoolmanUse: async (url: string, id: string, grams: number) => {
            calls.push(`spoolmanUse:${url}:${id}:${grams}`);
            return spoolmanUseResult;
          },
          printerStatus: async () => {
            calls.push('status');
            return apiStatus;
          },
          printerPrint: async (_cfg: PrinterConfig, name: string) => {
            calls.push(`print:${name}`);
            return printResult;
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

  const openJob = (over: Partial<PrintJob> = {}): PrintJob => ({
    id: 'j1',
    printerId: 'p1',
    printerName: 'Shop',
    fileName: 'desk-Plate 1.gcode',
    startedAt: Date.now() - 60_000,
    endedAt: null,
    state: 'printing',
    grams: 12,
    cost: 0.24,
    ...over,
  });

  test('testPrinter checks Spoolman too, and asks for a spool when a server is typed', async () => {
    const ok = await useStore.getState().testPrinter(printer());
    expect(ok).toEqual({ ok: true, version: 'OctoPrint 1.11.2 · Spoolman 0.27.0' });
    expect(calls).toContain(`spoolmanTest:${base}`);

    calls.length = 0;
    const incomplete = await useStore.getState().testPrinter(printer({ spoolmanSpoolId: '' }));
    expect(incomplete).toEqual({
      ok: false,
      error: 'Pick a Spoolman spool from the list, or clear the Spoolman server address.',
    });
    expect(calls.length).toBe(0);

    spoolmanTestResult = { ok: false, error: 'Could not reach Spoolman at http://spoolman.local:7912.' };
    const bad = await useStore.getState().testPrinter(printer());
    expect(bad.ok).toBe(false);
    expect(bad.error).toBe('The printer answers, but Spoolman failed: Could not reach Spoolman at http://spoolman.local:7912.');

    // A spool id without a server address uses the default Spoolman address (checked with '').
    calls.length = 0;
    spoolmanTestResult = { ok: true, version: 'Spoolman 0.27.0' };
    const defaultServer = await useStore.getState().testPrinter(printer({ spoolmanUrl: '' }));
    expect(defaultServer.ok).toBe(true);
    expect(calls).toContain('spoolmanTest:');
  });

  test('a finished print subtracts the filament from the linked spool once and says what is left', async () => {
    useStore.setState({
      printers: [printer()],
      activePrinterId: 'p1',
      printStatus: baseStatus(),
      printHistory: [openJob({ spoolId: '3' })],
      printWatching: true,
    });
    apiStatus = baseStatus({ state: 'idle', progress: 100 });
    await useStore.getState().refreshPrinterStatus();
    let st = useStore.getState();
    expect(calls).toContain(`spoolmanUse:${base}:3:12`);
    expect(st.printHistory[0].state).toBe('completed');
    expect(st.printHistory[0].spoolDeducted).toBe(true);
    expect(st.printHistory[0].spoolId).toBe('3');
    expect(st.notice?.kind).toBe('info');
    expect(st.notice?.text).toContain('Print finished');
    expect(st.notice?.text).toContain('Spoolman: used 12.0 g from spool #3, 700.5 g left.');

    // The next poll does not subtract again.
    await useStore.getState().refreshPrinterStatus();
    expect(calls.filter((c) => c.startsWith('spoolmanUse')).length).toBe(1);
  });

  test('a Spoolman error after a finished print is shown and the job still counts as finished', async () => {
    spoolmanUseResult = { ok: false, error: 'Could not reach Spoolman at http://spoolman.local:7912.' };
    useStore.setState({
      printers: [printer()],
      activePrinterId: 'p1',
      printStatus: baseStatus(),
      printHistory: [openJob({ spoolId: '3' })],
      printWatching: true,
    });
    apiStatus = baseStatus({ state: 'idle', progress: 100 });
    await useStore.getState().refreshPrinterStatus();
    const st = useStore.getState();
    expect(st.printHistory[0].state).toBe('completed');
    expect(st.printHistory[0].spoolDeducted).toBeUndefined();
    expect(st.notice?.kind).toBe('error');
    expect(st.notice?.text).toContain('Spoolman: Could not reach Spoolman');
    expect(st.notice?.text).toContain('The use of 12.0 g was not subtracted.');
  });

  test('a cancelled print, or a job without weight or spool, does not touch Spoolman', async () => {
    useStore.setState({
      printers: [printer()],
      activePrinterId: 'p1',
      printStatus: baseStatus(),
      printHistory: [openJob()],
      printWatching: true,
    });
    apiStatus = baseStatus({ state: 'idle', progress: 35 });
    await useStore.getState().refreshPrinterStatus();
    expect(useStore.getState().printHistory[0].state).toBe('cancelled');
    expect(calls.some((c) => c.startsWith('spoolmanUse'))).toBe(false);

    // A completed print with no weight known: nothing to subtract.
    useStore.setState({
      printers: [printer({ spoolmanSpoolId: '' })],
      activePrinterId: 'p1',
      printStatus: baseStatus(),
      printHistory: [openJob({ id: 'j2', grams: null })],
      printWatching: true,
    });
    apiStatus = baseStatus({ state: 'idle', progress: 100 });
    await useStore.getState().refreshPrinterStatus();
    expect(useStore.getState().printHistory[0].state).toBe('completed');
    expect(calls.some((c) => c.startsWith('spoolmanUse'))).toBe(false);

    // A job sent without a spool is not charged to a spool linked later.
    useStore.setState({
      printers: [printer({ spoolmanSpoolId: '3' })],
      activePrinterId: 'p1',
      printStatus: baseStatus(),
      printHistory: [openJob({ id: 'j3', grams: 8 })],
      printWatching: true,
    });
    await useStore.getState().refreshPrinterStatus();
    expect(useStore.getState().printHistory[0].state).toBe('completed');
    expect(calls.some((c) => c.startsWith('spoolmanUse'))).toBe(false);
  });

  test('Use filament subtracts a manual amount from the linked spool and updates the status', async () => {
    useStore.setState({ printers: [printer()], activePrinterId: 'p1', printStatus: baseStatus() });
    spoolmanUseResult = { ok: true, remainingWeight: 707.5 };
    await useStore.getState().spoolmanUse(5);
    expect(calls).toContain(`spoolmanUse:${base}:3:5`);
    expect(calls).toContain('status');
    expect(useStore.getState().notice?.kind).toBe('info');
    expect(useStore.getState().notice?.text).toBe('Spoolman: used 5.0 g from spool #3. 707.5 g left.');

    spoolmanUseResult = { ok: false, error: 'Spoolman answered with status 500: down' };
    await useStore.getState().spoolmanUse(5);
    expect(useStore.getState().notice?.kind).toBe('error');
    expect(useStore.getState().notice?.text).toBe('Spoolman answered with status 500: down');

    // No linked spool: nothing is sent.
    calls.length = 0;
    useStore.setState({ printers: [printer({ spoolmanSpoolId: '' })] });
    await useStore.getState().spoolmanUse(5);
    expect(calls.length).toBe(0);
  });

  test('sendPrint remembers the linked spool on the job', async () => {
    useStore.setState({
      printers: [printer()],
      activePrinterId: 'p1',
      gcode: 'G28\n; total filament used [g] = 25\n',
      printStatus: baseStatus(),
    });
    await useStore.getState().sendPrint();
    const st = useStore.getState();
    expect(st.printHistory[0].spoolId).toBe('3');
    expect(st.notice?.text).toContain('Sent');
  });

  test('spoolmanSpools passes answers and errors back as a result', async () => {
    const ok = await useStore.getState().spoolmanSpools(base);
    expect(ok).toEqual({ ok: true, spools: [] });
    expect(calls).toContain(`spoolmanSpools:${base}`);
    Object.defineProperty(globalThis, 'window', {
      value: {
        api: {
          spoolmanSpools: async () => {
            throw new Error('boom');
          },
        },
      },
      configurable: true,
      writable: true,
    });
    expect(await useStore.getState().spoolmanSpools(base)).toEqual({ ok: false, error: 'boom' });
  });
});

describe('Spoolman link is kept between starts', () => {
  const store = new Map<string, string>();
  const hadLocal = 'localStorage' in globalThis;
  const savedLocal = (globalThis as { localStorage?: unknown }).localStorage;

  beforeEach(() => {
    store.clear();
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    if (hadLocal) Object.defineProperty(globalThis, 'localStorage', { value: savedLocal, configurable: true, writable: true });
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  test('the Spoolman server and spool id come back trimmed, and the job spool flag is kept', () => {
    const printers = [
      {
        id: 'p1',
        name: 'Shop',
        kind: 'octoprint',
        url: 'http://octo.local',
        apiKey: 'k',
        spoolmanUrl: ' http://spoolman.local:7912 ',
        spoolmanSpoolId: ' 3 ',
      },
      { id: 'p2', name: 'Plain', kind: 'moonraker', url: 'http://klipper.local', apiKey: '', spoolmanSpoolId: 5 },
    ];
    saveStoredState({
      printers,
      printHistory: [
        {
          id: 'j1',
          printerId: 'p1',
          printerName: 'Shop',
          fileName: 'a.gcode',
          startedAt: 1,
          endedAt: 2,
          state: 'completed',
          grams: 12,
          cost: 0.2,
          spoolId: ' 3 ',
          spoolDeducted: true,
        },
        {
          id: 'j2',
          printerId: 'p1',
          printerName: 'Shop',
          fileName: 'b.gcode',
          startedAt: 1,
          endedAt: null,
          state: 'cancelled',
          grams: 5,
          cost: 0.1,
          spoolDeducted: 'yes',
        },
      ],
    } as unknown as Parameters<typeof saveStoredState>[0]);
    const loaded = loadStoredState();
    expect(loaded.printers![0]).toMatchObject({ spoolmanUrl: 'http://spoolman.local:7912', spoolmanSpoolId: '3' });
    expect(loaded.printers![1].spoolmanSpoolId).toBeUndefined();
    expect(loaded.printers![1].spoolmanUrl).toBeUndefined();
    expect(loaded.printHistory![0].spoolId).toBe('3');
    expect(loaded.printHistory![0].spoolDeducted).toBe(true);
    expect(loaded.printHistory![1].spoolDeducted).toBeUndefined();
  });
});
