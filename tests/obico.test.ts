import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { fetchPrinterStatus, listObicoPrinters, runObicoAction, testObico } from '../electron/printer';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { loadStoredState, saveStoredState } from '../src/renderer/persist';
import { useStore } from '../src/renderer/store';
import type { PrinterConfig, PrinterStatus } from '../src/shared/api';

const TOKEN = 'obico-token';
const OCTO_KEY = 'octo-key';
let base = '';
let obicoPrinter: Record<string, unknown>;
let obicoSucceed = true;
let obicoBreak = false;
const hits: string[] = [];

function defaultObicoPrinter(): Record<string, unknown> {
  return {
    id: 7,
    name: 'Farm One',
    agent_connected: true,
    watching_enabled: true,
    not_watching_reason: '',
    normalized_p: 0.12,
    current_print: {
      id: 41,
      filename: 'desk-Plate 1.gcode',
      started_at: '2026-12-23T10:00:00Z',
      alerted_at: null,
      alert_acknowledged_at: null,
      alert_muted_at: null,
      paused_at: null,
    },
  };
}

const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    hits.push(`${req.method} ${url.pathname}${url.search}`);
    if (url.pathname.startsWith('/api/v1/')) {
      if (req.headers.get('authorization') !== `Bearer ${TOKEN}`) {
        return Response.json({ detail: 'Invalid token.' }, { status: 401 });
      }
      if (url.pathname === '/api/v1/version/') return Response.json({ version: '1.0.0' });
      if (url.pathname === '/api/v1/printers/' && req.method === 'GET') {
        return Response.json([
          { id: 7, name: 'Farm One', agent_connected: true },
          { id: 8, name: ' Farm Two ', agent_connected: false },
        ]);
      }
      if (url.pathname === '/api/v1/printers/7/' && req.method === 'GET') {
        if (obicoBreak) return Response.json({ detail: 'Server error' }, { status: 500 });
        return Response.json(obicoPrinter);
      }
      if (url.pathname === '/api/v1/printers/9/' && req.method === 'GET') {
        return Response.json({ detail: 'Not found.' }, { status: 404 });
      }
      if (url.pathname === '/api/v1/printers/7/mute_current_print/' && req.method === 'POST') {
        const cur = obicoPrinter.current_print as Record<string, unknown> | null;
        if (cur && url.searchParams.get('mute_alert') === 'true') cur.alert_muted_at = '2026-12-23T10:05:00Z';
        return Response.json({ succeeded: obicoSucceed, printer: obicoPrinter });
      }
      if (url.pathname === '/api/v1/printers/7/acknowledge_alert/' && req.method === 'POST') {
        const cur = obicoPrinter.current_print as Record<string, unknown> | null;
        if (cur) cur.alert_acknowledged_at = '2026-12-23T10:06:00Z';
        return Response.json({ succeeded: obicoSucceed, printer: obicoPrinter });
      }
      return new Response('not found', { status: 404 });
    }
    // Local OctoPrint stand-in for the linked printer status.
    if (url.pathname.startsWith('/api/')) {
      if (req.headers.get('x-api-key') !== OCTO_KEY) return new Response('Unauthorized', { status: 401 });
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
      if (url.pathname === '/api/version') return Response.json({ text: '1.11.2' });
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
  obicoPrinter = defaultObicoPrinter();
  obicoSucceed = true;
  obicoBreak = false;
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
  octo({ obicoUrl: base, obicoToken: TOKEN, obicoPrinterId: '7', ...over });

describe('Obico API', () => {
  test('test connection reads the version and explains a bad token or address', async () => {
    const ok = await testObico(base, TOKEN);
    expect(ok).toEqual({ ok: true, version: 'Obico 1.0.0' });
    const bad = await testObico(base, 'wrong');
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('The Obico API token was refused.');
    const empty = await testObico(base, '  ');
    expect(empty.ok).toBe(false);
    expect(empty.error).toBe('Add the Obico API token first.');
    const dead = await testObico('http://127.0.0.1:1', TOKEN);
    expect(dead.ok).toBe(false);
    expect(dead.error).toContain('Could not reach Obico at http://127.0.0.1:1');
  });

  test('lists the printers in the account with their plugin connection state', async () => {
    const res = await listObicoPrinters(base, TOKEN);
    expect(res.ok).toBe(true);
    expect(res.printers).toEqual([
      { id: '7', name: 'Farm One', agentConnected: true },
      { id: '8', name: 'Farm Two', agentConnected: false },
    ]);
    expect((await listObicoPrinters(base, 'wrong')).error).toContain('token was refused');
    expect(hits).toContain('GET /api/v1/printers/');
  });

  test('a linked printer shows the Obico failure detection state next to the printer status', async () => {
    const st = await fetchPrinterStatus(linked());
    expect(st.state).toBe('printing');
    expect(st.fileName).toBe('desk-Plate 1.gcode');
    expect(st.obico).toEqual({
      watching: true,
      notWatchingReason: '',
      risk: 0.12,
      alerted: false,
      pausedByObico: false,
      muted: false,
      agentConnected: true,
      printing: true,
      error: undefined,
    });

    // An unacknowledged alert is shown as alerted.
    const cur = obicoPrinter.current_print as Record<string, unknown>;
    cur.alerted_at = '2026-12-23T10:02:00Z';
    expect((await fetchPrinterStatus(linked())).obico?.alerted).toBe(true);
    // Acknowledging it clears the alert.
    cur.alert_acknowledged_at = '2026-12-23T10:03:00Z';
    expect((await fetchPrinterStatus(linked())).obico?.alerted).toBe(false);
    // A newer alert in the same print shows again, even when the old acknowledgement is still saved.
    cur.alerted_at = '2026-12-23T10:07:00Z';
    expect((await fetchPrinterStatus(linked())).obico?.alerted).toBe(true);

    // Muting alerts stops the watching state for this print.
    cur.alert_muted_at = '2026-12-23T10:04:00Z';
    const muted = (await fetchPrinterStatus(linked())).obico!;
    expect(muted.alerted).toBe(false);
    expect(muted.muted).toBe(true);
    expect(muted.watching).toBe(false);

    // A pause made by Obico is marked, and the printer state stays paused.
    cur.paused_at = '2026-12-23T10:05:00Z';
    expect((await fetchPrinterStatus(linked())).obico?.pausedByObico).toBe(true);

    // When nothing prints, Obico gives the reason it is not watching.
    obicoPrinter = {
      ...defaultObicoPrinter(),
      current_print: null,
      not_watching_reason: 'Printer is not actively printing',
    };
    const idle = (await fetchPrinterStatus(linked())).obico!;
    expect(idle.printing).toBe(false);
    expect(idle.watching).toBe(false);
    expect(idle.notWatchingReason).toBe('Printer is not actively printing');

    // Disconnected plugin and detection off in Obico.
    obicoPrinter = {
      ...defaultObicoPrinter(),
      agent_connected: false,
      watching_enabled: false,
      not_watching_reason: 'AI failure detection is disabled',
    };
    const off = (await fetchPrinterStatus(linked())).obico!;
    expect(off.agentConnected).toBe(false);
    expect(off.watching).toBe(false);
    expect(off.notWatchingReason).toBe('AI failure detection is disabled');
  });

  test('an Obico problem never takes the printer status offline', async () => {
    obicoBreak = true;
    const st = await fetchPrinterStatus(linked());
    expect(st.state).toBe('printing');
    expect(st.obico?.error).toContain('Obico answered with status 500');
    const missing = await fetchPrinterStatus(linked({ obicoPrinterId: '9' }));
    expect(missing.state).toBe('printing');
    expect(missing.obico?.error).toContain('Obico could not find that printer');
    // A printer without an Obico link does not call Obico at all.
    hits.length = 0;
    const plain = await fetchPrinterStatus(octo());
    expect(plain.obico).toBeUndefined();
    expect(hits.some((h) => h.startsWith('/api/v1'))).toBe(false);
    // A wrong token is reported in the Obico part only.
    const badToken = await fetchPrinterStatus(linked({ obicoToken: 'wrong' }));
    expect(badToken.state).toBe('printing');
    expect(badToken.obico?.error).toContain('token was refused');
  });

  test('acknowledge and mute send the Obico commands and report a refused command', async () => {
    (obicoPrinter.current_print as Record<string, unknown>).alerted_at = '2026-12-23T10:02:00Z';
    expect((await runObicoAction(linked(), 'mute')).ok).toBe(true);
    expect(hits).toContain('POST /api/v1/printers/7/mute_current_print/?mute_alert=true');
    expect((obicoPrinter.current_print as Record<string, unknown>).alert_muted_at).toBeTruthy();
    expect((await runObicoAction(linked(), 'acknowledge')).ok).toBe(true);
    expect(hits).toContain('POST /api/v1/printers/7/acknowledge_alert/');

    obicoSucceed = false;
    const refused = await runObicoAction(linked(), 'acknowledge');
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain('Obico could not send the command');

    const noPrinter = await runObicoAction(linked({ obicoPrinterId: '' }), 'mute');
    expect(noPrinter.ok).toBe(false);
    expect(noPrinter.error).toContain('Pick an Obico printer');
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

describe('store Obico actions', () => {
  let apiStatus: PrinterStatus;
  let obicoTestResult: { ok: boolean; version?: string; error?: string };
  let obicoActionResult: { ok: boolean; error?: string };
  const calls: string[] = [];
  const printer = (): PrinterConfig => linked({ url: 'http://127.0.0.1:9' });

  beforeEach(() => {
    calls.length = 0;
    apiStatus = baseStatus();
    obicoTestResult = { ok: true, version: 'Obico 1.0.0' };
    obicoActionResult = { ok: true };
    Object.defineProperty(globalThis, 'window', {
      value: {
        api: {
          printerTest: async () => {
            calls.push('printerTest');
            return { ok: true, version: 'OctoPrint 1.11.2' };
          },
          obicoTest: async (url: string, token: string) => {
            calls.push(`obicoTest:${url}:${token}`);
            return obicoTestResult;
          },
          obicoPrinters: async () => ({ ok: true, printers: [] }),
          obicoAction: async (_cfg: PrinterConfig, action: string) => {
            calls.push(`obicoAction:${action}`);
            return obicoActionResult;
          },
          printerStatus: async () => {
            calls.push('status');
            return apiStatus;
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

  test('testPrinter checks the Obico link too when a token is set', async () => {
    const cfg = { ...printer(), obicoUrl: 'http://obico.local', obicoToken: 'tok' };
    const ok = await useStore.getState().testPrinter(cfg);
    expect(ok.ok).toBe(true);
    expect(ok.version).toBe('OctoPrint 1.11.2 · Obico 1.0.0');
    expect(calls).toContain('obicoTest:http://obico.local:tok');

    calls.length = 0;
    const plain = await useStore.getState().testPrinter({ ...cfg, obicoToken: undefined });
    expect(plain.version).toBe('OctoPrint 1.11.2');
    expect(calls.some((c) => c.startsWith('obicoTest'))).toBe(false);

    obicoTestResult = { ok: false, error: 'The Obico API token was refused.' };
    const bad = await useStore.getState().testPrinter(cfg);
    expect(bad.ok).toBe(false);
    expect(bad.error).toBe('The printer answers, but Obico failed: The Obico API token was refused.');

    // A token without a picked printer is refused, as Save does.
    calls.length = 0;
    const incomplete = await useStore.getState().testPrinter({ ...cfg, obicoPrinterId: '' });
    expect(incomplete).toEqual({ ok: false, error: 'Pick an Obico printer from the list, or clear the Obico token.' });
    expect(calls.length).toBe(0);
  });

  test('a new Obico failure alert shows one notice, and a second poll does not repeat it', async () => {
    useStore.setState({ printers: [printer()], activePrinterId: 'p1', printStatus: baseStatus() });
    const obico = (alerted: boolean): PrinterStatus['obico'] => ({
      watching: !alerted,
      notWatchingReason: '',
      risk: 0.9,
      alerted,
      pausedByObico: false,
      muted: false,
      agentConnected: true,
      printing: true,
    });
    apiStatus = baseStatus({ obico: obico(true) });
    await useStore.getState().refreshPrinterStatus();
    expect(useStore.getState().notice?.kind).toBe('error');
    expect(useStore.getState().notice?.text).toContain('Obico detected a possible print failure on Shop.');
    expect(useStore.getState().printStatus?.obico?.alerted).toBe(true);

    // The next poll still sees the alert: no new notice.
    useStore.setState({ notice: null });
    await useStore.getState().refreshPrinterStatus();
    expect(useStore.getState().notice).toBeNull();

    // Acknowledged: the alert goes away, and a later alert tells the user again.
    apiStatus = baseStatus({ obico: obico(false) });
    await useStore.getState().refreshPrinterStatus();
    expect(useStore.getState().printStatus?.obico?.alerted).toBe(false);
    apiStatus = baseStatus({ obico: obico(true) });
    await useStore.getState().refreshPrinterStatus();
    expect(useStore.getState().notice?.text).toContain('Obico detected a possible print failure');
  });

  test('a print paused by Obico shows a notice', async () => {
    // The alert was already shown on the poll before Obico paused the print.
    useStore.setState({
      printers: [printer()],
      activePrinterId: 'p1',
      printStatus: baseStatus({
        obico: {
          watching: false,
          notWatchingReason: '',
          risk: 0.95,
          alerted: true,
          pausedByObico: false,
          muted: false,
          agentConnected: true,
          printing: true,
        },
      }),
    });
    apiStatus = baseStatus({
      state: 'paused',
      obico: {
        watching: false,
        notWatchingReason: '',
        risk: 0.95,
        alerted: true,
        pausedByObico: true,
        muted: false,
        agentConnected: true,
        printing: true,
      },
    });
    await useStore.getState().refreshPrinterStatus();
    expect(useStore.getState().notice?.text).toContain('Obico paused the print on Shop');
    expect(useStore.getState().printStatus?.state).toBe('paused');
  });

  test('obicoAction sends mute and acknowledge, then reads the status again', async () => {
    useStore.setState({ printers: [printer()], activePrinterId: 'p1', printStatus: baseStatus() });
    await useStore.getState().obicoAction('mute');
    expect(calls).toContain('obicoAction:mute');
    expect(calls).toContain('status');
    expect(useStore.getState().notice?.text).toBe('Alerts are muted for the rest of this print.');
    await useStore.getState().obicoAction('acknowledge');
    expect(calls).toContain('obicoAction:acknowledge');
    expect(useStore.getState().notice?.text).toBe('The Obico alert was acknowledged.');

    obicoActionResult = { ok: false, error: 'Obico could not send the command. The printer may not be printing, or the print ended.' };
    await useStore.getState().obicoAction('mute');
    expect(useStore.getState().notice?.kind).toBe('error');
    expect(useStore.getState().notice?.text).toContain('Obico could not send the command');
  });

  test('obicoPrinters passes errors back as a result', async () => {
    const res = await useStore.getState().obicoPrinters('http://obico.local', 'tok');
    expect(res.ok).toBe(true);
    Object.defineProperty(globalThis, 'window', {
      value: {
        api: {
          obicoPrinters: async () => {
            throw new Error('boom');
          },
        },
      },
      configurable: true,
      writable: true,
    });
    const err = await useStore.getState().obicoPrinters('http://obico.local', 'tok');
    expect(err).toEqual({ ok: false, error: 'boom' });
  });
});

describe('Obico link is kept between starts', () => {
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

  test('the Obico server and printer id come back trimmed, and tokens stay out of page storage', () => {
    const printers = [
      {
        id: 'p1',
        name: 'Shop',
        kind: 'octoprint',
        url: 'http://octo.local',
        apiKey: 'k',
        obicoUrl: ' https://app.obico.io ',
        obicoToken: ' tok ',
        obicoPrinterId: ' 7 ',
      },
      { id: 'p2', name: 'Plain', kind: 'moonraker', url: 'http://klipper.local', apiKey: '', obicoToken: 42, obicoPrinterId: null },
    ];
    saveStoredState({ printers } as unknown as Parameters<typeof saveStoredState>[0]);
    const loaded = loadStoredState().printers!;
    expect(loaded[0]).toMatchObject({
      obicoUrl: 'https://app.obico.io',
      obicoPrinterId: '7',
      apiKey: '',
    });
    expect(loaded[0].obicoToken).toBeUndefined();
    expect(loaded[1].obicoToken).toBeUndefined();
    expect(loaded[1].obicoPrinterId).toBeUndefined();
    expect(loaded[1].obicoUrl).toBeUndefined();
    // The raw page storage holds no token text.
    const raw = localStorage.getItem('meshslice:state:v1') ?? '';
    expect(raw).not.toContain('"tok"');
    expect(raw).not.toContain('"obicoToken"');
    expect(raw).not.toContain('"apiKey":"k"');
  });
});
