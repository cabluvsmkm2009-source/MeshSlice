// The app waits for a slicer, a printer or the disk. What a person changes meanwhile must count.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { answerQuestions } from './answer';
import { setKernel } from '../src/core/kernel';
import { gcodeMachine } from '../src/core/machineMatch';
import { PRINTER_PRESETS } from '../src/core/presets';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { possiblyBusyPrinters, sendingText } from '../src/renderer/print-status';
import { cancelRecoverySave } from '../src/renderer/recovery';
import { useStore } from '../src/renderer/store';
import { storedPart } from '../src/renderer/store-stored';
import { stopPrintTimer } from '../src/renderer/store-print-runtime';
import type { PrinterConfig, PrinterStatus } from '../src/shared/api';
import type { QueueJob } from '../src/shared/print';

const st = () => useStore.getState();
const moment = () => new Promise((r) => setTimeout(r, 10));
const status = (state: PrinterStatus['state'], busy = false): PrinterStatus => ({
  state,
  stateText: state,
  fileName: '',
  progress: 10,
  layer: null,
  layers: null,
  nozzleTemp: null,
  nozzleTarget: null,
  bedTemp: null,
  bedTarget: null,
  timeElapsed: null,
  timeRemaining: null,
  ...(busy ? { busy } : {}),
});
const labelOf = (id: string) => PRINTER_PRESETS.find((p) => p.id === id)!.label;
const H2D = labelOf('bambu-h2d');
const MINI = labelOf('bambu-a1-mini');
const printer: PrinterConfig = { id: 'p1', name: 'One', kind: 'octoprint', url: 'http://one', apiKey: 'k', model: MINI };

let api: Record<string, unknown> = {};
let printed: string[] = [];

beforeAll(async () => {
  const wasm = await Module({ locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm') });
  wasm.setup();
  setKernel(wasm);
});

beforeEach(() => {
  printed = [];
  api = {
    printerStatus: async () => status('idle'),
    printerPrint: async (_p: PrinterConfig, name: string) => {
      printed.push(name);
      return { ok: true };
    },
    libraryRead: async () => ({ ok: true, gcode: `G28\n; sliced_for = ${MINI}\n` }),
  };
  Object.defineProperty(globalThis, 'window', { value: { api }, configurable: true, writable: true });
  useStore.setState({
    objects: [],
    otherPlates: [],
    activePlateId: 'plate_1',
    activePlateName: 'Plate 1',
    plateSlices: {},
    selectedId: null,
    selectedIds: [],
    tool: null,
    busy: false,
    notice: null,
    gcode: null,
    preview: null,
    mode: 'model',
    settings: { ...DEFAULT_SETTINGS, engine: 'builtin' },
    projectName: 'desk',
    dirty: false,
    printers: [printer],
    activePrinterId: 'p1',
    printStatus: null,
    printerStatuses: {},
    seenBusy: {},
    printHistory: [],
    printQueue: [],
    sending: {},
    autoDispatch: false,
    bedClear: {},
    clearing: {},
    printAlerts: {},
  });
});

afterAll(() => {
  stopPrintTimer();
  cancelRecoverySave();
  useStore.setState({
    objects: [],
    otherPlates: [],
    plateSlices: {},
    gcode: null,
    preview: null,
    mode: 'model',
    printers: [],
    activePrinterId: '',
    printHistory: [],
    printQueue: [],
    printerStatuses: {},
    seenBusy: {},
    printStatus: null,
    autoDispatch: false,
    bedClear: {},
    dirty: false,
    notice: null,
  });
  delete (globalThis as { window?: unknown }).window;
});

describe('the printer changes while a slice runs', () => {
  /** An external slicer that finishes only after the printer was changed. */
  const sliceAndChange = async (slice: () => Promise<unknown>) => {
    st().applyPrinterPreset('bambu-h2d');
    st().addShape('box');
    useStore.setState((s) => ({ settings: { ...s.settings, engine: 'orca', externalPath: '/opt/orca' } }));
    api.runSlicer = async () => {
      st().applyPrinterPreset('bambu-a1-mini');
      return { ok: true, gcode: 'G28\nG1 X100 Y100 Z0.2 E0 F3000\nG1 X120 Y100 E1\n' };
    };
    await slice();
  };

  test('the finished file does not show, print or queue', async () => {
    await sliceAndChange(() => st().sliceNow());
    expect(st().gcode).toBeNull();
    expect(st().busy).toBe(false);
    expect(st().notice?.text).toContain('Slice again');
    await st().sendPrint();
    await st().enqueueCurrent('');
    expect(printed).toEqual([]);
    expect(st().printQueue).toEqual([]);
  });

  test('slicing all plates labels each one with the printer it was sliced for, and the other printer refuses it', async () => {
    await sliceAndChange(() => st().sliceAllPlates());
    const files = Object.values(st().plateSlices).map((s) => s.gcode ?? '');
    expect(files.map(gcodeMachine)).toEqual([H2D]);
    useStore.setState({ gcode: files[0] });
    await st().sendPrint();
    expect(printed).toEqual([]);
    expect(st().notice?.text).toContain(`sliced for ${H2D}`);
  });
});

describe('the plate changes while a slice runs', () => {
  const CUBE = 'G28\nG1 X100 Y100 Z0.2 E0 F3000\nG1 X120 Y100 E1\n';
  /** Set up one plate for an external slicer that finishes only after the change. */
  const during = (change: () => unknown) => {
    st().addShape('box');
    useStore.setState((s) => ({ settings: { ...s.settings, engine: 'orca', externalPath: '/opt/orca' } }));
    api.runSlicer = async () => {
      await change();
      return { ok: true, gcode: CUBE };
    };
  };
  const old = () => {
    expect(st().gcode).toBeNull();
    expect(st().preview).toBeNull();
    expect(st().mode).toBe('model');
    expect(st().busy).toBe(false);
    expect(st().notice?.text).toContain('Slice again');
  };

  test('a new setting makes the slice old', async () => {
    during(() => st().setSettings({ layerHeight: 0.12 }));
    await st().sliceNow();
    old();
  });
  test('an undo makes the slice old', async () => {
    during(() => st().undo());
    st().setSettings({ layerHeight: 0.12 });
    await st().sliceNow();
    old();
  });
  test('a moved model makes the slice old', async () => {
    during(() =>
      useStore.setState((s) => ({ objects: s.objects.map((o) => ({ ...o, position: [5, 5, 0] as [number, number, number] })) })),
    );
    await st().sliceNow();
    old();
  });
  test('a quick preview becomes old too', async () => {
    during(() => st().setSettings({ layerHeight: 0.12 }));
    useStore.setState((s) => ({ settings: { ...s.settings, engine: 'builtin' } }));
    await st().sliceNow('orca');
    old();
  });
  test('without a change the slice shows', async () => {
    during(() => {});
    await st().sliceNow();
    expect(st().gcode).toContain('G1 X120');
    expect(st().mode).toBe('preview');
  });
  test('a change that was taken back leaves the slice valid', async () => {
    during(() => {
      st().setSettings({ layerHeight: 0.12 });
      st().undo();
    });
    await st().sliceNow();
    expect(st().gcode).toContain('G1 X120');
  });
  test('slicing all plates says which plate is old, and exports nothing', async () => {
    let exported = 0;
    api.saveFiles = async () => {
      exported++;
      return { count: 1, folder: '/tmp' };
    };
    during(() => st().setSettings({ layerHeight: 0.12 }));
    await st().exportAllPlates();
    expect(st().gcode).toBeNull();
    expect(st().mode).toBe('model');
    expect(st().notice?.kind).toBe('error');
    expect(st().notice?.text).toContain('Sliced 0 of 1');
    expect(st().notice?.text).toContain('Plate 1 changed');
    expect(exported).toBe(0);
  });
});

describe('Emergency stop', () => {
  const shown = () => possiblyBusyPrinters(st()).map((p) => p.id);
  const look = async (s: PrinterStatus) => {
    api.printerStatus = async () => s;
    await st().refreshPrinterStatus();
  };

  test('stays while a busy printer does not answer, and goes when the printer says it is idle', async () => {
    await look(status('printing'));
    expect(shown()).toEqual(['p1']);
    await look(status('offline'));
    await look(status('offline'));
    expect(shown()).toEqual(['p1']);
    await look(status('idle'));
    expect(shown()).toEqual([]);
    await look(status('offline'));
    expect(shown()).toEqual([]);
  });

  test('shows after a job was sent, also when the first check fails', async () => {
    await look(status('idle'));
    api.printerStatus = async () => status('offline');
    useStore.setState({ gcode: 'G28\n; sliced_for = Test 1\n', printers: [{ ...printer, model: 'Test 1' }] });
    await st().sendPrint();
    expect(printed.length).toBe(1);
    expect(shown()).toEqual(['p1']);
  });

  test('goes after an emergency stop that drops the connection of the printer', async () => {
    await look(status('printing'));
    api.printerControl = async () => ({ ok: true });
    api.printerStatus = async () => status('offline');
    await st().printerControl({ type: 'emergency-stop' }, 'p1');
    expect(shown()).toEqual([]);
  });

  test('shows after a restart while the printer of an open job does not answer', async () => {
    const job = { id: 'j', printerId: 'p1', printerName: 'One', fileName: 'a.gcode', startedAt: 1, endedAt: null, grams: null, cost: null };
    useStore.setState({ printHistory: [{ ...job, state: 'printing', restored: true }], printerStatuses: {}, seenBusy: {} });
    expect(shown()).toEqual(['p1']);
    await look(status('offline'));
    expect(shown()).toEqual(['p1']);
    api.printerControl = async () => ({ ok: true });
    await st().printerControl({ type: 'emergency-stop' }, 'p1');
    expect(shown()).toEqual([]);
  });

  test('shows while the printer clears its bed by itself', async () => {
    await look(status('idle'));
    useStore.setState({ clearing: { p1: { phase: 'cooling', until: 0 } } });
    expect(shown()).toEqual([]);
    useStore.setState({ clearing: { p1: { phase: 'clearing', until: 0 } } });
    expect(shown()).toEqual(['p1']);
  });

  test('does not wait for a camera that does not answer', async () => {
    let shot = (_: { ok: boolean }) => {};
    api.printerWebcam = () => new Promise((done) => (shot = done));
    api.printerStatus = async () => status('printing');
    const round = st().refreshPrinterStatus();
    await moment();
    expect(shown()).toEqual(['p1']);
    shot({ ok: false });
    await round;
  });
});

describe('a queued job that is about to be sent', () => {
  const queued: QueueJob = {
    id: 'q1',
    fileName: 'a.gcode',
    printerId: '',
    createdAt: 1,
    grams: null,
    cost: null,
    fileId: 'f1',
    madeFor: MINI,
  };
  /** Start the job, and change something at the last moment before it is sent. */
  const changeBeforeSending = async (when: 'libraryRead' | 'queueSending', change: () => void, start: () => Promise<void>) => {
    const real = api[when] as ((...a: unknown[]) => unknown) | undefined;
    api[when] = async (...a: unknown[]) => {
      await moment();
      change();
      return real?.(...a);
    };
    useStore.setState({ printQueue: [queued], printerStatuses: { p1: status('idle') }, bedClear: { p1: Date.now() } });
    await start();
  };
  const now = () => st().dispatchQueueJob('q1');
  const auto = () => {
    useStore.setState({ autoDispatch: true });
    return st().dispatchQueueJob();
  };

  for (const when of ['libraryRead', 'queueSending'] as const) {
    test(`does not start when it is removed (${when})`, async () => {
      await changeBeforeSending(when, () => st().removeQueueJob('q1'), now);
      expect(printed).toEqual([]);
      expect(st().printQueue).toEqual([]);
      expect(st().printHistory).toEqual([]);
    });
    test(`waits in the queue when Bed is clear is taken back (${when})`, async () => {
      await changeBeforeSending(when, () => st().setBedClear('p1', false), auto);
      expect(printed).toEqual([]);
      expect(st().printQueue).toEqual([queued]);
      expect(st().sending).toEqual({});
    });
  }
  test('what is being sent now is said in one line', () => {
    const printers = [printer, { ...printer, id: 'p2', name: 'Two' }];
    const line = (sending: Record<string, { fileName: string }>) => sendingText({ printers, sending });
    expect(line({})).toBe('');
    expect(line({ p2: { fileName: 'a.gcode' } })).toBe('Sending "a.gcode" to Two');
    expect(line({ p1: { fileName: 'a.gcode' }, p2: { fileName: 'b.gcode' } })).toBe('Sending files to One and Two');
    // Removed while it gets a file.
    expect(line({ gone: { fileName: 'a.gcode' } })).toBe('Sending "a.gcode" to a printer');
  });

  test('an update asks before it cuts off a file that is on its way', async () => {
    let installs = 0;
    api.updateInstall = async () => {
      installs++;
      return { ok: true };
    };
    useStore.setState({ downloadedUpdate: { filePath: '/x', version: '9.9.9' }, sending: { p1: { fileName: 'a.gcode' } } });
    let yes = false;
    const stop = answerQuestions((q) => {
      expect(q.text).toContain('Sending "a.gcode" to One is not finished');
      return yes;
    });
    await st().installDownloadedUpdate();
    expect(installs).toBe(0);
    yes = true;
    await st().installDownloadedUpdate();
    expect(installs).toBe(1);
    stop();
    useStore.setState({ downloadedUpdate: null });
  });

  describe('while another file is on its way', () => {
    const two = { ...printer, id: 'p2', name: 'Two' };
    /** Answers of the printers, to give later. */
    let answers: Record<string, (res: { ok: boolean; error?: string }) => void>;
    const to = (id: string, printerId: string): QueueJob => ({ ...queued, id, fileName: `${id}.gcode`, printerId });

    beforeEach(() => {
      answers = {};
      api.printerPrint = (p: PrinterConfig, name: string) => {
        printed.push(`${p.id}:${name}`);
        return new Promise((done) => (answers[p.id] = done));
      };
      useStore.setState({
        printers: [printer, two],
        gcode: `G28\n; sliced_for = ${MINI}\n`,
        printerStatuses: { p1: status('idle'), p2: status('idle') },
        bedClear: { p1: Date.now(), p2: Date.now() },
      });
    });

    test('a queued job starts on another printer at once', async () => {
      useStore.setState({ printQueue: [to('q1', 'p1'), to('q2', 'p2')] });
      const both = [st().dispatchQueueJob('q1'), st().dispatchQueueJob('q2')];
      await moment();
      expect(printed.sort()).toEqual(['p1:q1.gcode', 'p2:q2.gcode']);
      expect(Object.keys(st().sending).sort()).toEqual(['p1', 'p2']);
      // If the app ends now, both come back with a reason.
      expect(storedPart(st()).printQueue?.map((q) => [q.id, !!q.error])).toEqual([
        ['q1', true],
        ['q2', true],
      ]);
      answers.p2({ ok: true });
      await both[1];
      expect(Object.keys(st().sending)).toEqual(['p1']);
      answers.p1({ ok: false, error: 'Refused' });
      await both[0];
      expect(st().sending).toEqual({});
      expect(st().printQueue).toEqual([{ ...to('q1', 'p1'), error: 'Refused' }]);
      expect(st().printHistory.map((j) => j.fileName)).toEqual(['q2.gcode']);
    });

    test('the same printer gets one file at a time, and a person hears why', async () => {
      useStore.setState({ printQueue: [to('q1', 'p1'), to('q2', 'p1')] });
      const first = st().dispatchQueueJob('q1');
      await moment();
      useStore.setState({ notice: null, bedClear: { p1: Date.now() } });
      // A start by itself waits for the next look at the printers and needs no message.
      await st().dispatchQueueJob(undefined, undefined, 'p1');
      expect(st().notice).toBeNull();
      await st().dispatchQueueJob('q2');
      expect(printed).toEqual(['p1:q1.gcode']);
      expect(st().notice?.text).toContain('"q1.gcode" is still being sent to One');
      expect(st().notice?.text).toContain('"q2.gcode" was not started');
      answers.p1({ ok: true });
      await first;
      expect(st().printQueue.map((q) => q.id)).toEqual(['q2']);
    });

    test('two printers that become free together never take the same job', async () => {
      useStore.setState({ autoDispatch: true, printQueue: [to('q1', ''), to('q2', '')] });
      const both = [st().dispatchQueueJob(undefined, undefined, 'p1'), st().dispatchQueueJob(undefined, undefined, 'p2')];
      await moment();
      expect(printed.sort()).toEqual(['p1:q1.gcode', 'p2:q2.gcode']);
      answers.p1({ ok: true });
      answers.p2({ ok: true });
      await Promise.all(both);
    });

    test('two clicks on Start now send the job once', async () => {
      useStore.setState({ printQueue: [to('q1', '')] });
      const both = [st().dispatchQueueJob('q1'), st().dispatchQueueJob('q1')];
      await moment();
      expect(printed).toEqual(['p1:q1.gcode']);
      answers.p1({ ok: true });
      await Promise.all(both);
    });

    test('a direct send leaves the window free, and another printer can get a file too', async () => {
      const first = st().sendPrint();
      await moment();
      expect(st().busy).toBe(false);
      expect(st().sending.p1?.fileName).toContain('desk');
      await st().sendPrint();
      expect(st().notice?.text).toContain('is still being sent to One');
      const second = st().sendLibraryFile('f1', 'p2');
      await moment();
      expect(printed.map((x) => x.slice(0, 2))).toEqual(['p1', 'p2']);
      answers.p1({ ok: false, error: 'Refused' });
      await first;
      answers.p2({ ok: true });
      await second;
      // The good news of one printer must not hide the bad news of the other.
      expect(st().notice?.kind).toBe('error');
      expect(st().notice?.text).toContain('Refused');
      expect(st().notice?.text).toContain('Two');
      expect(st().sending).toEqual({});
    });

    test('a queued job does not start on a printer that gets a direct send', async () => {
      useStore.setState({ autoDispatch: true, printQueue: [to('q1', 'p1')] });
      const direct = st().sendLibraryFile('f1', 'p1');
      await st().dispatchQueueJob(undefined, undefined, 'p1');
      await st().dispatchQueueJob('q1', 'p1');
      expect(printed.filter((x) => x.includes('q1'))).toEqual([]);
      expect(st().printQueue.map((q) => q.id)).toEqual(['q1']);
      answers.p1({ ok: true });
      await direct;
    });

    test('a file is not sent to a printer that was removed meanwhile', async () => {
      api.librarySave = async () => {
        st().removePrinter('p1');
        return { ok: false, error: 'x' };
      };
      await st().sendPrint();
      expect(printed).toEqual([]);
      expect(st().notice?.text).toContain('no longer set up');
    });
  });
  test('waits when automatic starts are turned off', async () => {
    await changeBeforeSending('libraryRead', () => st().setAutoDispatch(false), auto);
    expect(printed).toEqual([]);
    expect(st().printQueue).toEqual([queued]);
  });
  test('waits when the printer has begun something else', async () => {
    await changeBeforeSending('queueSending', () => useStore.setState({ printerStatuses: { p1: status('printing') } }), now);
    expect(printed).toEqual([]);
    expect(st().printQueue).toEqual([queued]);
    expect(st().notice?.text).toContain('not idle');
  });
  test('starts when nothing changed, and when the person confirmed the bed for this start', async () => {
    await changeBeforeSending('queueSending', () => {}, now);
    expect(printed).toEqual(['a.gcode']);
    useStore.setState({ printHistory: [] });
    await changeBeforeSending(
      'queueSending',
      () => useStore.setState({ bedClear: {} }),
      () => st().dispatchQueueJob('q1', 'p1'),
    );
    expect(printed).toEqual(['a.gcode', 'a.gcode']);
  });
});

describe('an edit while the project is saved', () => {
  let cleared = 0;
  const saveWith = async (change: () => void) => {
    cleared = 0;
    api.recoveryClear = async () => {
      cleared++;
    };
    api.saveProject = async () => {
      await moment();
      change();
      return '/tmp/chair.meshslice';
    };
    useStore.setState({ dirty: true });
    await st().saveProject();
  };

  test('stays unsaved work, and its recovery copy stays', async () => {
    await saveWith(() => st().setSettings({ bedX: 333 }));
    expect(st().dirty).toBe(true);
    expect(cleared).toBe(0);
    expect(st().settings.bedX).toBe(333);
    expect(st().projectName).toBe('chair');
    expect(st().notice?.text).toContain('Saved project');
    expect(st().notice?.text).toContain('Save again');
  });
  test('another project that was opened meanwhile keeps its name and its state', async () => {
    await saveWith(() => useStore.setState({ objects: [], projectName: 'lamp', dirty: false }));
    expect(st().projectName).toBe('lamp');
    expect(st().dirty).toBe(false);
  });
  test('without an edit the work is saved', async () => {
    await saveWith(() => {});
    expect(st().dirty).toBe(false);
    expect(cleared).toBe(1);
    expect(st().projectName).toBe('chair');
  });
});
