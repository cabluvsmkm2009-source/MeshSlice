import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { answerQuestions } from './answer';
import { confirmStart } from '../src/renderer/confirm-start';
import { useStore } from '../src/renderer/store';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { MAX_HISTORY, loadStoredState, saveStoredState, setLegacyTokenPageStorage } from '../src/renderer/persist';
import type { LibraryFile, PrinterConfig, PrinterStatus } from '../src/shared/api';
import type { PrintJob } from '../src/shared/print';

function status(state: PrinterStatus['state'], progress = 0): PrinterStatus {
  return {
    state,
    stateText: state,
    fileName: '',
    progress,
    layer: null,
    layers: null,
    nozzleTemp: state === 'offline' ? null : 210,
    nozzleTarget: 210,
    bedTemp: state === 'offline' ? null : 60,
    bedTarget: 60,
    timeElapsed: null,
    timeRemaining: null,
    ...(state === 'offline' ? { error: 'No answer' } : {}),
  };
}

describe('print farm store actions', () => {
  let statuses: Record<string, PrinterStatus> = {};
  let library: Map<string, { gcode: string; file: LibraryFile }> = new Map();
  const calls: string[] = [];
  let printResult = { ok: true as boolean, error: undefined as string | undefined };
  let controlResult = { ok: true as boolean, error: undefined as string | undefined };
  let fileSeq = 0;

  const printers = (): PrinterConfig[] => [
    { id: 'p1', name: 'One', kind: 'octoprint', url: 'http://one', apiKey: 'k', model: 'Test 1' },
    { id: 'p2', name: 'Two', kind: 'moonraker', url: 'http://two', apiKey: '', model: 'Test 1' },
  ];

  beforeEach(() => {
    calls.length = 0;
    statuses = { p1: status('idle'), p2: status('idle') };
    library = new Map();
    printResult = { ok: true, error: undefined };
    controlResult = { ok: true, error: undefined };
    fileSeq = 0;
    Object.defineProperty(globalThis, 'window', {
      value: {
        api: {
          printerStatus: async (cfg: PrinterConfig) => {
            calls.push(`status:${cfg.id}`);
            return statuses[cfg.id] ?? status('offline');
          },
          printerPrint: async (cfg: PrinterConfig, name: string, gcode: string) => {
            calls.push(`print:${cfg.id}:${name}`);
            if (printResult.ok) {
              library.set(`last_${cfg.id}`, {
                gcode,
                file: { id: `last_${cfg.id}`, name, savedAt: Date.now(), size: gcode.length, grams: null, cost: null },
              });
            }
            return printResult;
          },
          printerAction: async (cfg: PrinterConfig, action: string) => {
            calls.push(`action:${cfg.id}:${action}`);
            return { ok: true };
          },
          printerControl: async (cfg: PrinterConfig, control: { type: string }) => {
            calls.push(`control:${cfg.id}:${control.type}`);
            return controlResult;
          },
          librarySave: async (name: string, gcode: string, grams: number | null, cost: number | null) => {
            const id = `file_${++fileSeq}`;
            const file: LibraryFile = { id, name, savedAt: Date.now(), size: gcode.length, grams, cost };
            library.set(id, { gcode, file });
            calls.push(`save:${id}`);
            return { ok: true, file };
          },
          libraryRead: async (id: string) => {
            const item = library.get(id);
            if (!item) return { ok: false, error: 'Not found.' };
            calls.push(`read:${id}`);
            return { ok: true, gcode: item.gcode, file: item.file };
          },
          libraryList: async () => ({
            ok: true,
            files: [...library.values()].map((x) => x.file).filter((f) => f.id.startsWith('file_')),
          }),
          libraryDelete: async (id: string) => {
            library.delete(id);
            calls.push(`delete:${id}`);
          },
          printerWebcam: async () => ({ ok: false, error: 'No camera.' }),
        },
      },
      configurable: true,
      writable: true,
    });
    useStore.setState({
      objects: [],
      selectedIds: [],
      settings: { ...DEFAULT_SETTINGS, printerName: 'Test 1' },
      gcode: 'G28\n; total filament used [g] = 10\n; sliced_for = Test 1\n',
      sliceStats: null,
      sliceSource: null,
      busy: false,
      busyText: '',
      notice: null,
      projectName: 'farm',
      activePlateName: 'Plate 1',
      printers: printers(),
      activePrinterId: 'p1',
      printerStatuses: {},
      printQueue: [],
      autoDispatch: false,
      bedClear: {},
      printLibrary: [],
      printAlerts: {},
      printHistory: [],
      printStatus: null,
      printWatching: false,
      filamentPricePerKg: 20,
    });
  });

  afterEach(() => {
    const st = useStore.getState();
    useStore.setState({
      printStatus: st.printStatus ? { ...st.printStatus, state: 'idle' } : null,
      printHistory: st.printHistory.map((j) => (j.state === 'printing' ? { ...j, state: 'cancelled' } : j)),
      printWatching: false,
      autoDispatch: false,
    });
    useStore.getState().stopPrintWatch();
  });

  afterAll(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  test('status polling covers every printer and keeps a map for the farm view', async () => {
    statuses = { p1: status('printing', 30), p2: status('idle') };
    await useStore.getState().refreshPrinterStatus();
    expect(calls).toContain('status:p1');
    expect(calls).toContain('status:p2');
    expect(useStore.getState().printerStatuses.p1.state).toBe('printing');
    expect(useStore.getState().printerStatuses.p2.state).toBe('idle');
    expect(useStore.getState().printStatus?.state).toBe('printing');
  });

  /** Let printer p1 answer only when the returned function is called. */
  const holdFirstPrinter = () => {
    const ask = window.api.printerStatus;
    let answer = () => {};
    const wait = new Promise<void>((resolve) => (answer = resolve));
    window.api.printerStatus = async (cfg: PrinterConfig) => {
      if (cfg.id === 'p1') await wait;
      return ask(cfg);
    };
    return answer;
  };
  const moment = () => new Promise((r) => setTimeout(r, 5));

  test('a printer that does not answer holds up only itself', async () => {
    const answer = holdFirstPrinter();
    statuses = { p1: status('idle'), p2: status('printing', 10) };
    const first = useStore.getState().refreshPrinterStatus();
    await moment();
    expect(useStore.getState().printerStatuses.p2.progress).toBe(10);
    expect(useStore.getState().printerStatuses.p1).toBeUndefined();
    // The next round asks the other printer again, and leaves the slow one to its first question.
    statuses.p2 = status('printing', 11);
    const second = useStore.getState().refreshPrinterStatus();
    await moment();
    expect(useStore.getState().printerStatuses.p2.progress).toBe(11);
    expect(calls.filter((x) => x === 'status:p1').length).toBe(0);
    answer();
    await Promise.all([first, second]);
    expect(calls.filter((x) => x === 'status:p1').length).toBe(1);
    expect(useStore.getState().printerStatuses.p1.state).toBe('idle');
  });

  test('an answer of one printer does not start a job on another one that has not answered', async () => {
    statuses = { p1: status('idle'), p2: status('printing', 10) };
    await useStore.getState().refreshPrinterStatus();
    await useStore.getState().enqueueCurrent('');
    const answer = holdFirstPrinter();
    // A person starts a print on p1, but MeshSlice only knows that it was idle.
    statuses.p1 = status('printing', 1);
    useStore.setState({ autoDispatch: true, bedClear: { p1: Date.now() } });
    const round = useStore.getState().refreshPrinterStatus();
    await moment();
    expect(calls.some((x) => x.startsWith('print:'))).toBe(false);
    answer();
    await round;
    await moment();
    expect(calls.some((x) => x.startsWith('print:'))).toBe(false);
    expect(useStore.getState().bedClear.p1).toBeUndefined();
    expect(useStore.getState().printQueue.length).toBe(1);
    useStore.setState({ autoDispatch: false });
  });

  test('a non-active printer error raises a built-in watchdog alert', async () => {
    statuses = { p1: status('idle'), p2: { ...status('error'), error: 'Heater failure' } };
    await useStore.getState().refreshPrinterStatus();
    expect(useStore.getState().printAlerts.p2).toContain('Heater failure');
    expect(useStore.getState().notice?.text).toContain('Built-in check');
    statuses.p2 = status('idle');
    await useStore.getState().refreshPrinterStatus();
    expect(useStore.getState().printAlerts.p2).toBeUndefined();
  });

  test('queue saves the plate in the library and dispatches to an idle printer', async () => {
    statuses = { p1: status('printing', 50), p2: status('idle') };
    await useStore.getState().refreshPrinterStatus();
    useStore.setState({ printStatus: { ...status('idle'), state: 'idle' } });
    // The first job can use any idle printer, which is p2 while p1 is busy.
    await useStore.getState().enqueueCurrent('');
    expect(useStore.getState().printQueue.length).toBe(1);
    expect(useStore.getState().printLibrary.length).toBe(1);
    const queued = useStore.getState().printQueue[0];
    expect(queued.fileId).toBe('file_1');
    expect(calls).toContain('save:file_1');
    calls.length = 0;
    // The bed was not confirmed, so nothing starts.
    await useStore.getState().dispatchQueueJob(queued.id);
    expect(useStore.getState().printQueue.length).toBe(1);
    expect(useStore.getState().notice?.text).toContain('bed of Two is clear');
    // A confirmation for another printer does not count.
    await useStore.getState().dispatchQueueJob(queued.id, 'p1');
    expect(calls).toEqual([]);
    await useStore.getState().dispatchQueueJob(queued.id, 'p2');
    expect(useStore.getState().printQueue.length).toBe(0);
    expect(calls).toContain('read:file_1');
    expect(calls).toContain('print:p2:farm-Plate 1.gcode');
    const job = useStore.getState().printHistory[0];
    expect(job.state).toBe('printing');
    expect(job.printerId).toBe('p2');
    expect(job.fileId).toBe('file_1');
  });

  test('a queued job for a busy printer waits and a failed job returns to the queue', async () => {
    statuses = { p1: status('idle'), p2: status('idle') };
    await useStore.getState().refreshPrinterStatus();
    await useStore.getState().enqueueCurrent('p1');
    const job = useStore.getState().printQueue[0];
    statuses.p1 = status('printing', 20);
    await useStore.getState().refreshPrinterStatus();
    calls.length = 0;
    printResult = { ok: false, error: 'SD card full.' };
    await useStore.getState().dispatchQueueJob(job.id);
    expect(calls.filter((c) => c.startsWith('print:'))).toEqual([]);
    expect(useStore.getState().printQueue[0].id).toBe(job.id);
    printResult = { ok: true, error: undefined };
    await useStore.getState().dispatchQueueJob(job.id);
    // Still busy: manual start refuses and keeps it queued.
    expect(useStore.getState().printQueue.length).toBe(1);
    expect(useStore.getState().notice?.text).toContain('not idle');
  });

  const settle = async () => {
    await useStore.getState().refreshPrinterStatus();
    await new Promise((r) => setTimeout(r, 5));
  };
  const prints = () => calls.filter((c) => c.startsWith('print:')).length;

  test('auto dispatch waits for a clear bed before every job', async () => {
    statuses = { p1: status('printing', 40), p2: status('offline') };
    useStore.setState({ autoDispatch: true });
    await useStore.getState().enqueueCurrent('p1');
    await useStore.getState().enqueueCurrent('p1');
    expect(useStore.getState().printQueue.length).toBe(2);
    // A printing printer cannot be confirmed.
    useStore.getState().setBedClear('p1', true);
    expect(useStore.getState().bedClear).toEqual({});
    // The last print has just finished: it is idle, but the part is still on the bed.
    statuses.p1 = status('idle', 100);
    await settle();
    await settle();
    expect(prints()).toBe(0);
    useStore.getState().setBedClear('p1', true);
    await settle();
    expect(calls).toContain('print:p1:farm-Plate 1.gcode');
    expect(prints()).toBe(1);
    // The confirmation is used up: the second job waits again after the first one ends.
    expect(useStore.getState().bedClear).toEqual({});
    statuses.p1 = status('printing', 50);
    await settle();
    statuses.p1 = status('idle', 100);
    await settle();
    await settle();
    expect(useStore.getState().printHistory[0].state).toBe('completed');
    expect(useStore.getState().notice?.text).toContain('Bed is clear');
    expect(prints()).toBe(1);
    useStore.getState().setBedClear('p1', true);
    await settle();
    expect(prints()).toBe(2);
    expect(useStore.getState().printQueue.length).toBe(0);
  });

  test('a print that ends alerts the phone, counts its hours, and says when maintenance is due', async () => {
    const sent: { kind: string; title: string; body: string }[] = [];
    (window.api as any).alertsSend = (alert: (typeof sent)[number]) => void sent.push(alert);
    useStore.setState({ care: { p1: { hours: 24, tasks: [{ id: 'a', name: 'Clean the bed', every: 25, doneAt: 0 }] } } });
    statuses.p1 = { ...status('printing', 50), fileName: 'cube.gcode', timeElapsed: 3600 };
    await useStore.getState().refreshPrinterStatus();
    expect(sent).toEqual([]);
    // Many printers forget the time once the print has ended.
    statuses.p1 = { ...status('idle', 100), fileName: 'cube.gcode' };
    await useStore.getState().refreshPrinterStatus();
    await useStore.getState().refreshPrinterStatus();
    expect(sent).toEqual([
      { kind: 'done', title: 'Print finished on One', body: 'cube.gcode' },
      { kind: 'trouble', title: 'Maintenance is due on One', body: 'Clean the bed' },
    ]);
    expect(useStore.getState().care.p1.hours).toBe(25);
    expect(useStore.getState().care.p2).toBeUndefined();
    useStore.setState({ care: {} });
  });

  test('a print started outside the app or by hand drops the bed confirmation', async () => {
    await useStore.getState().refreshPrinterStatus();
    useStore.getState().setBedClear('p1', true);
    useStore.getState().setBedClear('p2', true);
    expect(Object.keys(useStore.getState().bedClear)).toEqual(['p1', 'p2']);
    statuses.p1 = status('printing', 5);
    await settle();
    expect(Object.keys(useStore.getState().bedClear)).toEqual(['p2']);
    await useStore.getState().enqueueCurrent('p2');
    await useStore.getState().sendLibraryFile(useStore.getState().printQueue[0].fileId, 'p2');
    expect(useStore.getState().bedClear).toEqual({});
  });

  test('retry from history sends the saved library G-code again', async () => {
    await useStore.getState().enqueueCurrent('p2');
    const queued = useStore.getState().printQueue[0];
    await useStore.getState().dispatchQueueJob(queued.id, 'p2');
    const old = useStore.getState().printHistory[0];
    useStore.setState({ printHistory: [{ ...old, state: 'error', endedAt: Date.now() }] });
    calls.length = 0;
    await useStore.getState().retryPrint(old.id);
    expect(calls).toContain(`read:${queued.fileId}`);
    expect(calls).toContain('print:p2:farm-Plate 1.gcode');
    expect(useStore.getState().printHistory.length).toBe(2);
    expect(useStore.getState().printHistory[0].fileId).toBe(queued.fileId);
  });

  test('retry without a library file gives a clear error', async () => {
    const old: PrintJob = {
      id: 'old',
      printerId: 'p1',
      printerName: 'One',
      fileName: 'old.gcode',
      startedAt: 1,
      endedAt: 2,
      state: 'error',
      grams: 1,
      cost: 0.1,
    };
    useStore.setState({ printHistory: [old] });
    await useStore.getState().retryPrint('old');
    expect(useStore.getState().notice?.kind).toBe('error');
    expect(useStore.getState().notice?.text).toContain('not in the print library');
  });

  /** A finished job of printer p2 with its file in the library. */
  const jobOfTwo = async (): Promise<PrintJob> => {
    await useStore.getState().enqueueCurrent('p2');
    const { fileId, fileName } = useStore.getState().printQueue[0];
    const job: PrintJob = {
      id: 'old',
      printerId: 'p2',
      printerName: 'Two',
      fileName,
      startedAt: 1,
      endedAt: 2,
      state: 'error',
      grams: 1,
      cost: 0.1,
      fileId,
    };
    useStore.setState({ printHistory: [job], printQueue: [] });
    calls.length = 0;
    return job;
  };

  test('retry of a job whose printer was removed sends nothing', async () => {
    await jobOfTwo();
    useStore.setState({ printers: [printers()[0]] });
    await useStore.getState().retryPrint('old');
    expect(calls.filter((c) => c.startsWith('print:'))).toEqual([]);
    expect(useStore.getState().notice?.kind).toBe('error');
    expect(useStore.getState().notice?.text).toContain('Two is no longer set up');
  });

  test('two fast clicks on Retry send the job once', async () => {
    await jobOfTwo();
    await Promise.all([useStore.getState().retryPrint('old'), useStore.getState().retryPrint('old')]);
    expect(calls.filter((c) => c.startsWith('print:'))).toEqual(['print:p2:farm-Plate 1.gcode']);
    expect(useStore.getState().busy).toBe(false);
  });

  test('a library file for a printer that was removed goes to no other printer', async () => {
    const { fileId } = await jobOfTwo();
    useStore.setState({ printers: [printers()[0]] });
    await useStore.getState().sendLibraryFile(fileId!, 'p2');
    expect(calls.filter((c) => c.startsWith('print:'))).toEqual([]);
    expect(useStore.getState().notice?.kind).toBe('error');
  });

  test('the question before a start names the printer and follows the answer', async () => {
    const asked: string[] = [];
    let reply = false;
    const stop = answerQuestions((q) => {
      asked.push(`${q.title} ${q.text}`);
      return reply;
    });
    try {
      expect(await confirmStart(printers()[1], 'a.gcode')).toBe(false);
      reply = true;
      expect(await confirmStart(printers()[1], 'a.gcode')).toBe(true);
      expect(asked[0]).toContain('Is the bed clear?');
      expect(asked[0]).toContain('"a.gcode" is sent to Two');
      // Bambu Connect starts nothing by itself.
      await confirmStart({ ...printers()[1], kind: 'bambu' }, 'a.gcode');
      expect(asked[2]).toContain('opens in Bambu Connect');
    } finally {
      stop();
    }
  });

  test('library files can be listed, sent and deleted', async () => {
    await useStore.getState().enqueueCurrent('p1');
    const fileId = useStore.getState().printQueue[0].fileId;
    useStore.setState({ printQueue: [] });
    await useStore.getState().loadLibrary();
    expect(useStore.getState().printLibrary.map((f) => f.id)).toEqual([fileId]);
    await useStore.getState().sendLibraryFile(fileId, 'p2');
    expect(calls).toContain('print:p2:farm-Plate 1.gcode');
    await useStore.getState().deleteLibraryFile(fileId);
    expect(useStore.getState().printLibrary.length).toBe(0);
    expect(calls).toContain(`delete:${fileId}`);
  });

  test('a library file used by a queued job cannot be deleted', async () => {
    await useStore.getState().enqueueCurrent('p1');
    const id = useStore.getState().printQueue[0].fileId;
    await useStore.getState().deleteLibraryFile(id);
    expect(calls).not.toContain(`delete:${id}`);
    expect(useStore.getState().notice?.kind).toBe('error');
    expect(useStore.getState().notice?.text).toContain('queued job');
  });

  test('control actions send to the chosen printer and report errors', async () => {
    await useStore.getState().printerControl({ type: 'home' }, 'p2');
    expect(calls).toContain('control:p2:home');
    expect(useStore.getState().notice?.kind).toBe('info');
    controlResult = { ok: false, error: 'PrusaLink does not offer direct G-code controls.' };
    await useStore.getState().printerControl({ type: 'home' }, 'p1');
    expect(useStore.getState().notice?.kind).toBe('error');
    expect(useStore.getState().notice?.text).toContain('PrusaLink');
  });

  test('printer actions can address a non-active printer from the farm view', async () => {
    await useStore.getState().printerAction('pause', 'p2');
    expect(calls).toContain('action:p2:pause');
    expect(calls).toContain('status:p2');
  });
});

describe('history, queue and printer persistence', () => {
  const store = new Map<string, string>();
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
  afterAll(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  test('history keeps up to 200 jobs with file ids, and queue metadata survives', () => {
    expect(MAX_HISTORY).toBe(200);
    const jobs = Array.from({ length: 230 }, (_, i) => ({
      id: `j${i}`,
      printerId: 'p1',
      printerName: 'One',
      fileName: `${i}.gcode`,
      startedAt: i,
      endedAt: null,
      state: i === 0 ? ('printing' as const) : ('completed' as const),
      grams: 1,
      cost: 0.1,
      fileId: `file_${i}`,
    }));
    saveStoredState({
      printers: [],
      activePrinterId: '',
      printHistory: jobs,
      printQueue: [
        {
          id: 'q1',
          fileName: 'a.gcode',
          printerId: 'p1',
          createdAt: 5,
          grams: 10,
          cost: 0.2,
          fileId: 'file_1',
        },
      ],
      autoDispatch: true,
    } as Parameters<typeof saveStoredState>[0]);
    const loaded = loadStoredState();
    expect(loaded.printHistory?.length).toBe(200);
    // Its printer is gone, so nobody can say how it ended.
    expect(loaded.printHistory?.[0].state).toBe('cancelled');
    expect(loaded.printHistory?.[0].fileId).toBe('file_0');
    expect(loaded.printQueue).toEqual([
      { id: 'q1', fileName: 'a.gcode', printerId: 'p1', createdAt: 5, grams: 10, cost: 0.2, fileId: 'file_1' },
    ]);
    expect(loaded.autoDispatch).toBe(true);
  });

  test('a print that ran when the app closed stays open, one for each printer', () => {
    const job = (id: string, printerId: string): PrintJob => ({
      id,
      printerId,
      printerName: printerId,
      fileName: `${id}.gcode`,
      startedAt: 1,
      endedAt: null,
      state: 'printing',
      grams: 5,
      cost: null,
    });
    saveStoredState({
      printers: [{ id: 'p1', name: 'One', kind: 'octoprint', url: 'http://one', apiKey: '' }],
      activePrinterId: 'p1',
      printHistory: [job('new', 'p1'), job('old', 'p1'), job('gone', 'p9')],
    } as Parameters<typeof saveStoredState>[0]);
    const jobs = loadStoredState().printHistory ?? [];
    expect(jobs.map((j) => [j.id, j.state, j.restored])).toEqual([
      ['new', 'printing', true],
      ['old', 'cancelled', undefined],
      ['gone', 'cancelled', undefined],
    ]);
  });

  test('the main process is asked to write saved state to disk', async () => {
    let asked = 0;
    Object.defineProperty(globalThis, 'window', { value: { api: { stateStored: () => asked++ } }, configurable: true, writable: true });
    try {
      for (let i = 0; i < 5; i++)
        saveStoredState({ printers: [], activePrinterId: String(i) } as unknown as Parameters<typeof saveStoredState>[0]);
      await new Promise((done) => setTimeout(done, 200));
      expect(asked).toBe(1);
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
  });

  test('tokens are kept in page storage only while a keychain migration failure is unresolved', () => {
    const printer = { id: 'p', name: 'P', kind: 'octoprint' as const, url: 'http://p', apiKey: 'old-key' };
    setLegacyTokenPageStorage(true);
    try {
      saveStoredState({ printers: [printer], activePrinterId: 'p' } as Parameters<typeof saveStoredState>[0]);
      expect([...store.values()].join('\n')).toContain('old-key');
    } finally {
      setLegacyTokenPageStorage(false);
    }
    saveStoredState({ printers: [printer], activePrinterId: 'p' } as Parameters<typeof saveStoredState>[0]);
    expect([...store.values()].join('\n')).not.toContain('old-key');
  });

  test('PrusaLink and the live stream URL are kept, while tokens never go to page storage', () => {
    saveStoredState({
      printers: [
        {
          id: 'p',
          name: 'Prusa',
          kind: 'prusalink',
          url: 'http://prusa.local',
          apiKey: 'secret-key',
          obicoToken: 'obico-secret',
          webcamUrl: '/cam/shot.jpg',
          webcamStreamUrl: '/webcam/?action=stream',
        },
      ],
      activePrinterId: 'p',
    } as Parameters<typeof saveStoredState>[0]);
    const raw = [...store.values()].join('\n');
    expect(raw).not.toContain('secret-key');
    expect(raw).not.toContain('obico-secret');
    const loaded = loadStoredState();
    expect(loaded.printers?.[0].kind).toBe('prusalink');
    expect(loaded.printers?.[0].webcamStreamUrl).toBe('/webcam/?action=stream');
  });
});
