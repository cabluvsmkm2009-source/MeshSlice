// The goal of the printers stage: three simulated printers of different brands work through one
// queue without a mistake, and a phone can watch and stop them. The app's own printer code, store
// and phone server run here; only the printers are simulated.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { bambuNet, syncBambuPrinters } from '../electron/bambu';
import { PhoneServer } from '../electron/phone';
import { clearPrinterBed, fetchPrinterStatus, printGcode, runPrinterAction } from '../electron/printer';
import { useStore } from '../src/renderer/store';
import { sendPhoneState } from '../src/renderer/store-phone';
import type { FailureCheckResult, LibraryFile, PrinterAction, PrinterConfig } from '../src/shared/api';
import type { QueueJob } from '../src/shared/print';
import { BambuSim } from './sim/bambu-sim';
import { startHttpSim } from './sim/http-sim';
import { SimMachine } from './sim/machine';

const MODELS = { octo: 'Ender 3', moon: 'Voron 2.4', bambu: 'Bambu Lab A1 0.4 nozzle' };
const files = new Map<string, string>();
const gcodeFor = (model: string) => `; printer_model = ${model}\n; printer_settings_id = ${model}\nG28\n`;
const st = () => useStore.getState();
const step = () => st().refreshPrinterStatus();

let machines: Record<keyof typeof MODELS, SimMachine>;
let printers: PrinterConfig[];
let stops: (() => void)[] = [];
let phone: PhoneServer;
let dir = '';
let check: FailureCheckResult = { ok: true, score: 0 };
const savedNet = { ...bambuNet };

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-queue-'));
});
afterAll(async () => {
  useStore.setState({
    printers: [],
    printQueue: [],
    printHistory: [],
    autoDispatch: false,
    bedClear: {},
    clearing: {},
    phone: null,
    spools: [],
    failureNotes: {},
    printAlerts: {},
  });
  await step();
  cleanup();
  Object.assign(bambuNet, savedNet);
  delete (globalThis as { window?: unknown }).window;
  await fs.rm(dir, { recursive: true, force: true });
});
function cleanup() {
  for (const s of stops.splice(0)) s();
}

beforeEach(async () => {
  cleanup();
  files.clear();
  check = { ok: true, score: 0 };
  machines = {
    octo: new SimMachine(MODELS.octo, true),
    moon: new SimMachine(MODELS.moon, true),
    bambu: new SimMachine(MODELS.bambu, true),
  };
  const octo = await startHttpSim('octoprint', machines.octo);
  const moon = await startHttpSim('moonraker', machines.moon);
  const bambu = await new BambuSim(machines.bambu).start();
  Object.assign(bambuNet, bambu.ports, { startMs: 1500, replyMs: 1000 });
  printers = [
    { id: 'octo', name: 'Octo', kind: 'octoprint', url: octo.url, apiKey: 'k', model: MODELS.octo },
    { id: 'moon', name: 'Moon', kind: 'moonraker', url: moon.url, apiKey: '', model: MODELS.moon },
    {
      id: 'bambu',
      name: 'Bambu',
      kind: 'bambu',
      url: '127.0.0.1',
      apiKey: bambu.code,
      serial: bambu.serial,
      model: MODELS.bambu,
      bambuMode: 'developer',
    },
  ];
  phone = new PhoneServer({
    file: path.join(dir, 'phone.json'),
    codec: { available: () => false, encrypt: (t) => t, decrypt: (t) => t },
    act: runPrinterAction,
    camera: async () => ({ ok: false }),
    changed: () => undefined,
    port: 0,
  });
  stops = [octo.stop, moon.stop, () => syncBambuPrinters([]), () => bambu.stop(), () => phone.stop()];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      api: {
        printerStatus: fetchPrinterStatus,
        printerPrint: printGcode,
        printerAction: runPrinterAction,
        printerClearBed: clearPrinterBed,
        printerWebcam: async () => ({ ok: false }),
        failureCheck: async () => ({ ...check, dataUrl: `frame ${Math.random()}` }),
        libraryRead: async (id: string) => ({ ok: true, gcode: files.get(id), file: { id } as LibraryFile }),
        outcomesSave: async () => ({ ok: true }),
        phoneInfo: async () => phone.info(),
        phoneSync: (s: Parameters<PhoneServer['sync']>[0]) => phone.sync(s),
      },
    },
  });
  useStore.setState({
    printers,
    activePrinterId: 'octo',
    printerStatuses: {},
    printStatus: null,
    printQueue: [],
    printHistory: [],
    printAlerts: {},
    autoDispatch: false,
    bedClear: {},
    clearing: {},
    spools: [],
    failureNotes: {},
    phone: null,
    notice: null,
    busy: false,
    printWatching: false,
  });
  await step();
});

function enqueue(name: string, model: string, printerId = '', grams = 10): void {
  files.set(name, gcodeFor(model));
  const job: QueueJob = {
    id: name,
    fileName: `${name}.gcode`,
    printerId,
    createdAt: Date.now(),
    grams,
    cost: null,
    fileId: name,
    madeFor: model,
  };
  useStore.setState((s) => ({ printQueue: [...s.printQueue, job] }));
}
const mistakes = () => Object.values(machines).flatMap((m) => m.mistakes);
const prints = () => Object.fromEntries(Object.entries(machines).map(([k, m]) => [k, m.prints]));
/** Wait for a start that the status check began but did not wait for. */
async function settle(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(10);
}

describe('three printers of different brands share a queue', () => {
  test('nine jobs run on the right printers, and a person clears each bed', async () => {
    const order: (keyof typeof MODELS)[] = ['bambu', 'octo', 'octo', 'moon', 'bambu', 'moon', 'octo', 'bambu', 'moon'];
    order.forEach((k, i) => enqueue(`job${i}`, MODELS[k]));
    st().setAutoDispatch(true);
    // A job on its way to a printer is neither in the queue nor in the history.
    const working = () =>
      st().printQueue.length > 0 || Object.keys(st().sending).length > 0 || st().printHistory.some((j) => j.state === 'printing');
    for (let round = 0; round < 80 && working(); round++) {
      for (const [id, m] of Object.entries(machines)) {
        const status = st().printerStatuses[id];
        const open = st().printHistory.some((j) => j.printerId === id && j.state === 'printing');
        if (m.state !== 'printing' && !open && status?.state === 'idle' && !st().bedClear[id]) {
          m.clearByHand();
          st().setBedClear(id, true);
        }
        m.advance(25);
      }
      const queued = st().printQueue.length;
      await step();
      if (Object.keys(st().bedClear).length > 0 && queued > 0)
        await settle(() => st().printQueue.length < queued || Object.keys(st().bedClear).length === 0);
      await Bun.sleep(15);
    }
    expect(mistakes()).toEqual([]);
    expect(st().printQueue).toEqual([]);
    expect(prints()).toEqual({
      octo: ['job1.gcode', 'job2.gcode', 'job6.gcode'],
      moon: ['job3.gcode', 'job5.gcode', 'job8.gcode'],
      bambu: ['job0.gcode', 'job4.gcode', 'job7.gcode'],
    });
    expect(st().printHistory.map((j) => j.state)).toEqual(Array(9).fill('completed'));
  }, 30_000);

  test('nothing starts on a bed that nobody cleared, nor on the wrong printer', async () => {
    enqueue('a', MODELS.octo);
    enqueue('b', MODELS.moon, 'octo');
    st().setAutoDispatch(true);
    await step();
    expect(prints()).toEqual({ octo: [], moon: [], bambu: [] });
    await st().dispatchQueueJob('b', 'octo');
    expect(st().notice?.text).toContain('sliced for Voron 2.4');
    useStore.setState({ printLibrary: [] });
    files.set('x', gcodeFor(MODELS.moon));
    await st().sendLibraryFile('x', 'octo');
    expect(st().notice?.text).toContain('sliced for Voron 2.4');
    expect(prints()).toEqual({ octo: [], moon: [], bambu: [] });
  });

  test('each brand clears its own bed, but not after a stopped print', async () => {
    useStore.setState({
      printers: printers.map((p) => ({ ...p, autoClear: 'gcode' as const, clearGcode: 'G28\nG1 Y200', clearBedTemp: 35, clearWaitSec: 0 })),
    });
    (['octo', 'moon', 'bambu'] as const).forEach((k) => [1, 2].forEach((n) => enqueue(`${k}${n}`, MODELS[k])));
    st().setAutoDispatch(true);
    for (const id of Object.keys(machines)) st().setBedClear(id, true);
    for (let round = 0; round < 400 && st().printHistory.filter((j) => j.state === 'completed').length < 6; round++) {
      for (const m of Object.values(machines)) m.advance(20);
      await step();
      await Bun.sleep(30);
    }
    // A job that was not started says why.
    expect(st().printQueue.map((q) => `${q.id}: ${q.error ?? st().notice?.text}`)).toEqual([]);
    expect(mistakes()).toEqual([]);
    expect(prints()).toEqual({
      octo: ['octo1.gcode', 'octo2.gcode'],
      moon: ['moon1.gcode', 'moon2.gcode'],
      bambu: ['bambu1.gcode', 'bambu2.gcode'],
    });
    expect(machines.moon.lines.slice(0, 2)).toEqual(['G28', 'G1 Y200']);

    // Stopped on the printer: the part may still be there, so the next job waits for a person.
    for (let i = 0; i < 10; i++) {
      for (const m of Object.values(machines)) m.advance(20);
      await step();
      await Bun.sleep(20);
    }
    enqueue('last1', MODELS.moon);
    enqueue('last2', MODELS.moon);
    await step();
    await settle(() => machines.moon.prints.length === 3);
    machines.moon.advance(20);
    await step();
    machines.moon.stop();
    for (let i = 0; i < 6; i++) {
      machines.moon.advance(20);
      await step();
      await Bun.sleep(10);
    }
    expect(machines.moon.prints.length).toBe(3);
    expect(st().printQueue.map((q) => q.id)).toEqual(['last2']);
    expect(mistakes()).toEqual([]);
  }, 30_000);

  test('a phone sees all three printers and stops them', async () => {
    (['octo', 'moon', 'bambu'] as const).forEach((k) => machines[k].start(`${k}.gcode`, gcodeFor(MODELS[k])));
    await phone.set(true);
    await st().loadPhone();
    for (const m of Object.values(machines)) m.advance(40);
    await Bun.sleep(30);
    await step();
    sendPhoneState(st());
    const { port, key } = phone as unknown as { port: number; key: string };
    const ask = (p: string, method = 'GET') =>
      fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { Authorization: `Bearer ${key}` } });
    const seen = (await (await ask('/api/state')).json()) as { printers: { id: string; state: string; progress: number }[] };
    expect(seen.printers.map((p) => [p.id, p.state, p.progress])).toEqual([
      ['octo', 'printing', 40],
      ['moon', 'printing', 40],
      ['bambu', 'printing', 40],
    ]);
    const act = async (id: string, action: PrinterAction) => (await ask(`/api/action?printer=${id}&do=${action}`, 'POST')).status;
    expect(await act('moon', 'pause')).toBe(200);
    expect(await act('bambu', 'pause')).toBe(200);
    expect([machines.octo.state, machines.moon.state, machines.bambu.state]).toEqual(['printing', 'paused', 'paused']);
    for (const id of ['octo', 'moon', 'bambu']) expect(await act(id, 'cancel')).toBe(200);
    expect(Object.values(machines).map((m) => m.state)).toEqual(['stopped', 'stopped', 'stopped']);
  });

  test('filament comes off the right spool, also for a stopped print, and a short spool holds the queue', async () => {
    const spool = (id: string, left: number) => ({ id, name: id, material: 'PLA', colorHex: '', totalGrams: 1000, remainingGrams: left });
    for (const s of [spool('A', 100), spool('B', 100), spool('C', 15)]) expect(st().saveSpool(s)).toBe(true);
    st().setPrinterSpool('octo', 'A');
    st().setPrinterSpool('moon', 'B');
    st().setPrinterSpool('bambu', 'C');
    enqueue('o', MODELS.octo, '', 20);
    enqueue('m', MODELS.moon, '', 20);
    enqueue('b', MODELS.bambu, '', 20);
    for (const id of ['octo', 'moon', 'bambu']) st().setBedClear(id, true);
    st().setAutoDispatch(true);
    for (let i = 0; i < 6; i++) {
      await step();
      await Bun.sleep(20);
    }
    expect(prints()).toEqual({ octo: ['o.gcode'], moon: ['m.gcode'], bambu: [] });
    machines.octo.advance(100);
    machines.moon.advance(25);
    await step();
    machines.moon.stop();
    await step();
    const left = Object.fromEntries(st().spools.map((s) => [s.id, s.remainingGrams]));
    expect(left).toEqual({ A: 80, B: 95, C: 15 });
    await step();
    expect(Object.fromEntries(st().spools.map((s) => [s.id, s.remainingGrams]))).toEqual(left);
    expect(
      st()
        .printHistory.map((j) => j.usedGrams)
        .sort(),
    ).toEqual([20, 5]);
  });

  test('a failed print is paused once, and a person can go on', async () => {
    useStore.setState({ printers: printers.map((p) => (p.id === 'bambu' ? { ...p, failureWatch: true } : p)) });
    machines.bambu.start('x.gcode', gcodeFor(MODELS.bambu));
    machines.octo.start('y.gcode', gcodeFor(MODELS.octo));
    await Bun.sleep(30);
    const real = Date.now;
    let ahead = 0;
    Date.now = () => real() + ahead;
    const look = async (n: number) => {
      for (let i = 0; i < n; i++) {
        ahead += 11_000;
        machines.bambu.advance(1);
        machines.octo.advance(1);
        await Bun.sleep(10);
        await step();
        await Bun.sleep(15);
      }
    };
    try {
      await look(4);
      expect(st().failureNotes.bambu?.tone).toBe('ok');
      check = { ok: true, score: 0.9 };
      await look(4);
      await settle(() => machines.bambu.state === 'paused');
      expect(machines.bambu.state).toBe('paused');
      expect(machines.octo.state).toBe('printing');
      await step();
      expect(st().failureNotes.bambu).toMatchObject({ tone: 'fail', text: expect.stringContaining('paused') });
      await st().resumeIgnoringFailure('bambu');
      await look(6);
      expect(machines.bambu.state).toBe('printing');
      check = { ok: false, error: 'No picture.' };
      await look(4);
      expect(st().failureNotes.bambu).toMatchObject({ tone: 'warn', text: expect.stringContaining('not watching') });
    } finally {
      Date.now = real;
    }
  }, 20_000);
});
