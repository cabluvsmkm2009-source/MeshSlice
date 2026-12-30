// What happens to prints and queued jobs when the app closes or crashes and starts again.
import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { useStore } from '../src/renderer/store';
import { stopPrintTimer } from '../src/renderer/store-print-runtime';
import { storedPart } from '../src/renderer/store-stored';
import { isOtherFile } from '../src/core/machineMatch';
import type { PrinterConfig, PrinterStatus } from '../src/shared/api';
import type { PrintJob, QueueJob } from '../src/shared/print';

const printer: PrinterConfig = {
  id: 'p1',
  name: 'One',
  kind: 'octoprint',
  url: 'http://one',
  apiKey: 'k',
  model: 'Test 1',
  spoolId: 's1',
  autoClear: 'file',
};
const status = (state: PrinterStatus['state'], progress: number, fileName: string): PrinterStatus => ({
  state,
  stateText: state,
  fileName,
  progress,
  layer: null,
  layers: null,
  nozzleTemp: 200,
  nozzleTarget: 200,
  bedTemp: 60,
  bedTarget: 0,
  timeElapsed: null,
  timeRemaining: null,
});
const restored: PrintJob = {
  id: 'j1',
  printerId: 'p1',
  printerName: 'One',
  fileName: 'my part-plate 1.gcode',
  startedAt: Date.now() - 60_000,
  endedAt: null,
  state: 'printing',
  grams: 20,
  cost: null,
  localSpoolId: 's1',
  restored: true,
};
const queued: QueueJob = {
  id: 'q1',
  fileName: 'next.gcode',
  printerId: '',
  createdAt: 1,
  grams: 1,
  cost: null,
  fileId: 'f1',
  madeFor: 'Test 1',
};

let now: PrinterStatus;
let answer: (r: { ok: boolean; error?: string }) => void;
const left = () => useStore.getState().spools[0].remainingGrams;
const job = () => useStore.getState().printHistory.find((j) => j.id === 'j1')!;

beforeEach(() => {
  Object.defineProperty(globalThis, 'window', {
    value: {
      api: {
        printerStatus: async () => now,
        libraryRead: async () => ({ ok: true, gcode: 'G1 X1\n; sliced_for = Test 1\n' }),
        printerPrint: () => new Promise((done) => (answer = done)),
      },
    },
    configurable: true,
    writable: true,
  });
  useStore.setState({
    printers: [printer],
    activePrinterId: 'p1',
    printStatus: null,
    printerStatuses: {},
    printHistory: [restored],
    printQueue: [],
    sendingJob: null,
    spools: [{ id: 's1', name: 'PLA', material: 'PLA', color: '#fff', totalGrams: 1000, remainingGrams: 1000 }],
    autoDispatch: true,
    bedClear: {},
    clearing: {},
    notice: null,
    printAlerts: {},
  } as never);
});

afterAll(() => {
  // A sent job starts the polling timer, which must not run on into other test files.
  stopPrintTimer();
  useStore.setState({
    printers: [],
    printHistory: [],
    printQueue: [],
    spools: [],
    autoDispatch: false,
    printerStatuses: {},
    printStatus: null,
    bedClear: {},
    notice: null,
  } as never);
  delete (globalThis as { window?: unknown }).window;
});

describe('a print that ran when the app closed', () => {
  test('goes on, then ends as usual', async () => {
    now = status('printing', 50, 'my_part-plate_1.gcode');
    await useStore.getState().refreshPrinterStatus();
    expect(job()).toMatchObject({ state: 'printing' });
    expect(job().restored).toBeUndefined();
    now = status('idle', 100, 'my_part-plate_1.gcode');
    await useStore.getState().refreshPrinterStatus();
    expect(job().state).toBe('completed');
    expect(left()).toBe(980);
    // It was seen running, so the printer may clear its bed.
    expect(useStore.getState().bedClear.p1).toBeDefined();
  });

  test('that finished meanwhile is counted, but the bed is not cleared by the printer', async () => {
    now = status('idle', 100, 'my part-plate 1.gcode');
    await useStore.getState().refreshPrinterStatus();
    expect(job().state).toBe('completed');
    expect(left()).toBe(980);
    // Somebody may have been at the printer since.
    expect(useStore.getState().clearing.p1).toBeUndefined();
    expect(useStore.getState().bedClear.p1).toBeUndefined();
  });

  test('stays open while the printer cannot be reached', async () => {
    now = status('offline', 0, '');
    await useStore.getState().refreshPrinterStatus();
    expect(job()).toMatchObject({ state: 'printing', restored: true });
  });

  test('is closed without counting filament when the printer has another file now', async () => {
    for (const other of [status('printing', 30, 'vase.gcode'), status('idle', 100, 'vase.gcode')]) {
      useStore.setState({ printHistory: [restored], printStatus: null, printerStatuses: {}, notice: null } as never);
      now = other;
      await useStore.getState().refreshPrinterStatus();
      expect(job().state).toBe('cancelled');
      expect(left()).toBe(1000);
      expect(useStore.getState().notice).toBeNull();
    }
  });

  test('file names are compared as printers write them', () => {
    expect(isOtherFile('my part-plate 1.gcode', 'usb/My_part-plate_1.gcode')).toBe(false);
    expect(isOtherFile('my part-plate 1.gcode', 'MYPART~1.GCO')).toBe(false);
    expect(isOtherFile('my part-plate 1.gcode', '')).toBe(false);
    expect(isOtherFile('my part-plate 1.gcode', 'vase.gcode')).toBe(true);
  });
});

describe('a print that was just sent', () => {
  const fresh = (startedAt: number): PrintJob => ({ ...restored, restored: undefined, startedAt });

  test('is not ended by a status that was read before it started', async () => {
    useStore.setState({ printHistory: [], printStatus: null } as never);
    // One slow printer holds up the answers of all, so a job can start in between.
    (globalThis as any).window.api.printerStatus = async () => {
      useStore.setState({ printHistory: [fresh(Date.now())], printStatus: status('printing', 0, 'my part-plate 1.gcode') } as never);
      return status('idle', 100, 'my part-plate 1.gcode');
    };
    await useStore.getState().refreshPrinterStatus();
    expect(job().state).toBe('printing');
    expect(left()).toBe(1000);
    expect(useStore.getState().bedClear.p1).toBeUndefined();
  });

  test('gets some seconds before the printer must show it', async () => {
    for (const progress of [0, 100]) {
      useStore.setState({
        printHistory: [fresh(Date.now() - 1000)],
        printStatus: status('printing', 0, 'x'),
        printerStatuses: {},
      } as never);
      now = status('idle', progress, 'my part-plate 1.gcode');
      await useStore.getState().refreshPrinterStatus();
      expect(job().state).toBe('printing');
      useStore.setState({ printHistory: [fresh(Date.now() - 9000)] } as never);
      await useStore.getState().refreshPrinterStatus();
      expect(job().state).toBe(progress === 100 ? 'completed' : 'cancelled');
    }
  });
});

test('a queued job is never lost while it is being sent', async () => {
  now = status('idle', 0, '');
  useStore.setState({ printHistory: [], printQueue: [queued], printerStatuses: { p1: now }, bedClear: { p1: Date.now() } } as never);
  const sending = useStore.getState().dispatchQueueJob('q1', 'p1');
  await new Promise((done) => setTimeout(done, 20));
  // The queue does not show it, but what is saved holds it with a reason, so it never starts by itself.
  expect(useStore.getState().printQueue).toEqual([]);
  expect(storedPart(useStore.getState()).printQueue).toEqual([{ ...queued, error: expect.stringContaining('Check the printer') }]);
  answer({ ok: true });
  await sending;
  expect(storedPart(useStore.getState()).printQueue).toEqual([]);
  expect(useStore.getState().printHistory[0]).toMatchObject({ fileName: 'next.gcode', state: 'printing' });

  useStore.setState({ printHistory: [], printQueue: [queued], printerStatuses: { p1: now } } as never);
  const refused = useStore.getState().dispatchQueueJob('q1', 'p1');
  await new Promise((done) => setTimeout(done, 20));
  answer({ ok: false, error: 'Refused' });
  await refused;
  expect(storedPart(useStore.getState()).printQueue).toEqual([{ ...queued, error: 'Refused' }]);
});
