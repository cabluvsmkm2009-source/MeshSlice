import { answerQuestions } from './answer';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'manifold-3d';
import { clearRecovery, keepFailedRecovery, readRecovery, recoveryPath, saveRecovery } from '../electron/recovery';
import { getKernel, setKernel } from '../src/core/kernel';
import { serializeProject } from '../src/core/project';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { makeRecoveryText, parseRecoveryText, recoveryTimeText } from '../src/shared/recovery';
import { attachRecoveryAutosave, cancelRecoverySave, flushRecoverySave, scheduleRecoverySave, useStore } from '../src/renderer/store';

let tmp = '';

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'meshslice-recovery-test-'));
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A real project file with one object and custom settings, made with the kernel. */
function projectFixture(): string {
  const cube = getKernel().Manifold.cube([10, 10, 10], true);
  return serializeProject(
    [
      {
        id: 'a',
        name: 'Part',
        color: '#6ea8fe',
        position: [10, 20, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
        visible: true,
        manifold: cube,
      },
    ],
    { ...DEFAULT_SETTINGS, bedX: 310, layerHeight: 0.28 },
    { activePlate: { id: 'p1', name: 'Main' }, otherPlates: [] },
  );
}

describe('recovery file (main process)', () => {
  test('saves, replaces, reads and clears the copy', async () => {
    const dir = path.join(tmp, 'data');
    expect(await readRecovery(dir)).toBeNull();
    expect(await saveRecovery(dir, '')).toBe(false);
    expect(await saveRecovery(dir, 'first copy')).toBe(true);
    expect(await readRecovery(dir)).toBe('first copy');
    expect(fs.existsSync(recoveryPath(dir))).toBe(true);
    expect(await saveRecovery(dir, 'second copy')).toBe(true);
    expect(await readRecovery(dir)).toBe('second copy');
    expect(fs.existsSync(`${recoveryPath(dir)}.tmp`)).toBe(false);
    await clearRecovery(dir);
    expect(await readRecovery(dir)).toBeNull();
    await clearRecovery(dir); // clearing twice is safe
  });

  test('a clear that comes after a save wins, and later saves still work', async () => {
    const dir = path.join(tmp, 'order');
    const first = saveRecovery(dir, 'first copy');
    const clear = clearRecovery(dir);
    await Promise.all([first, clear]);
    expect(await readRecovery(dir)).toBeNull();

    const a = saveRecovery(dir, 'one');
    const b = clearRecovery(dir);
    const c = saveRecovery(dir, 'two');
    await Promise.all([a, b, c]);
    expect(await readRecovery(dir)).toBe('two');
    await clearRecovery(dir);
  });

  test('a copy that could not be opened moves aside, and later saves and clears leave it', async () => {
    const dir = path.join(tmp, 'failed');
    await saveRecovery(dir, 'the only copy');
    const kept = await keepFailedRecovery(dir);
    expect(await readRecovery(dir)).toBeNull();
    await saveRecovery(dir, 'new work');
    await clearRecovery(dir);
    expect(fs.readFileSync(kept, 'utf8')).toBe('the only copy');
  });

  test('saving into a path that is a file fails cleanly', async () => {
    const file = path.join(tmp, 'blocker');
    fs.writeFileSync(file, 'x');
    expect(await saveRecovery(file, 'copy')).toBe(false);
    expect(await readRecovery(file)).toBeNull();
  });
});

describe('recovery text wrapper', () => {
  test('wraps a project file and reads it back', () => {
    const project = JSON.stringify({ format: 'meshslice-project', version: 2, savedAt: '2026-01-02T03:04:05.000Z', objects: [{}, {}] });
    const text = makeRecoveryText('desk', project);
    const info = parseRecoveryText(text);
    expect(info).not.toBeNull();
    expect(info!.projectName).toBe('desk');
    expect(info!.objectCount).toBe(2);
    expect(info!.content).toBe(project);
    expect(Number.isFinite(Date.parse(info!.savedAt))).toBe(true);
    expect(parseRecoveryText(makeRecoveryText('', project))!.projectName).toBe('project');
  });

  test('object count includes objects on the other plates', () => {
    const project = JSON.stringify({
      format: 'meshslice-project',
      version: 2,
      savedAt: '2026-01-02T03:04:05.000Z',
      objects: [],
      plates: [
        { id: 'p1', name: 'Plate 1', objects: [{}] },
        { id: 'p2', name: 'Plate 2', objects: [{}, {}] },
      ],
    });
    const info = parseRecoveryText(makeRecoveryText('desk', project));
    expect(info!.objectCount).toBe(3);
  });

  test('damaged or unknown copies give null', () => {
    expect(parseRecoveryText('not json')).toBeNull();
    expect(parseRecoveryText('{}')).toBeNull();
    expect(parseRecoveryText(JSON.stringify({ format: 'something-else', project: '{}' }))).toBeNull();
    expect(parseRecoveryText(JSON.stringify({ format: 'meshslice-recovery', project: JSON.stringify({ format: 'nope' }) }))).toBeNull();
    expect(
      parseRecoveryText(
        JSON.stringify({ format: 'meshslice-recovery', project: JSON.stringify({ format: 'meshslice-project', objects: 'no' }) }),
      ),
    ).toBeNull();
  });

  test('recoveryTimeText handles bad and valid dates', () => {
    expect(recoveryTimeText('')).toBe('');
    expect(recoveryTimeText('not a date')).toBe('');
    expect(recoveryTimeText('2026-01-02T03:04:05.000Z').length).toBeGreaterThan(0);
  });
});

describe('store recovery actions', () => {
  let peek: { name: string; path: string; content: string } | null;
  let cleared = 0;
  let kept = 0;
  let keepFails = false;
  let saves: string[] = [];
  let saveOk = true;
  let savedProjectContent = '';
  let saveReturn: string | null;
  let confirmResult: boolean;
  let stopAnswers = () => {};
  afterAll(() => stopAnswers());
  let openedProject: { name: string; path: string; content: string } | null;

  const resetStore = (): void => {
    useStore.setState({
      objects: [],
      selectedIds: [],
      selectedId: null,
      settings: { ...DEFAULT_SETTINGS },
      otherPlates: [],
      activePlateId: 'plate_1',
      activePlateName: 'Plate 1',
      recentProjects: [],
      preview: null,
      previewLayer: 0,
      gcode: null,
      sliceStats: null,
      sliceSource: null,
      mode: 'model',
      busy: false,
      busyText: '',
      notice: null,
      past: [],
      future: [],
      projectName: 'project',
      dirty: false,
      recovery: null,
    });
  };

  beforeEach(() => {
    peek = null;
    cleared = 0;
    kept = 0;
    keepFails = false;
    saves = [];
    saveOk = true;
    savedProjectContent = '';
    saveReturn = '/tmp/desk.meshslice';
    confirmResult = true;
    openedProject = null;
    stopAnswers();
    stopAnswers = answerQuestions(() => confirmResult);
    Object.defineProperty(globalThis, 'window', {
      value: {
        api: {
          recoveryPeek: async () => peek,
          recoveryClear: async () => {
            cleared++;
          },
          recoveryKeepFailed: async () => {
            if (keepFails) throw new Error('The disk is full.');
            kept++;
            return '/data/recovery-failed-1.meshslice';
          },
          recoverySave: async (content: string) => {
            if (saveOk) saves.push(content);
            return saveOk;
          },
          setDirty: () => {},
          saveProject: async (_name: string, content: string) => {
            savedProjectContent = content;
            return saveReturn;
          },
          openProject: async () => openedProject,
          openProjectPath: async () => openedProject,
        },
      },
      configurable: true,
      writable: true,
    });
    resetStore();
    cancelRecoverySave();
  });

  afterAll(() => {
    cancelRecoverySave();
    delete (globalThis as { window?: unknown }).window;
  });

  test('checkRecovery shows the prompt for a valid copy', async () => {
    peek = { name: 'recovery.meshslice', path: '/tmp/recovery.meshslice', content: makeRecoveryText('desk', projectFixture()) };
    await useStore.getState().checkRecovery();
    const st = useStore.getState();
    expect(st.recovery).not.toBeNull();
    expect(st.recovery!.projectName).toBe('desk');
    expect(st.recovery!.objectCount).toBe(1);
    expect(st.notice).toBeNull();
    expect(st.dirty).toBe(false);
  });

  test('checkRecovery ignores a missing copy, and keeps a damaged one and says where', async () => {
    peek = null;
    await useStore.getState().checkRecovery();
    expect(useStore.getState().recovery).toBeNull();
    expect(cleared).toBe(0);

    peek = { name: 'recovery.meshslice', path: '/tmp/recovery.meshslice', content: 'garbage' };
    await useStore.getState().checkRecovery();
    expect(useStore.getState().recovery).toBeNull();
    expect(cleared).toBe(0);
    expect(kept).toBe(1);
    expect(useStore.getState().notice?.text).toContain('/data/recovery-failed-1.meshslice');
  });

  test('checkRecovery does not replace work that is already open', async () => {
    useStore.setState({ dirty: true });
    peek = { name: 'recovery.meshslice', path: '/tmp/recovery.meshslice', content: makeRecoveryText('desk', projectFixture()) };
    await useStore.getState().checkRecovery();
    expect(useStore.getState().recovery).toBeNull();
    expect(cleared).toBe(0);
  });

  test('recoverUnsaved restores objects, plate and settings and keeps the work marked unsaved', async () => {
    peek = { name: 'recovery.meshslice', path: '/tmp/recovery.meshslice', content: makeRecoveryText('desk', projectFixture()) };
    await useStore.getState().checkRecovery();
    await useStore.getState().recoverUnsaved();
    const st = useStore.getState();
    expect(st.recovery).toBeNull();
    expect(st.objects.length).toBe(1);
    expect(st.objects[0].name).toBe('Part');
    expect(st.objects[0].position).toEqual([10, 20, 0]);
    expect(st.settings.bedX).toBe(310);
    expect(st.settings.layerHeight).toBe(0.28);
    expect(st.activePlateName).toBe('Main');
    expect(st.projectName).toBe('desk');
    expect(st.dirty).toBe(true);
    expect(st.past.length).toBe(0);
    expect(st.selectedId).toBe('a');
    expect(st.notice?.kind).toBe('info');
    expect(st.notice?.text).toContain('Recovered unsaved work');
    expect(st.recentProjects).toEqual([]);
    // The copy stays on disk until the project is saved or thrown away.
    expect(cleared).toBe(0);
  });

  test('a copy that cannot be restored shows an error and keeps the copy', async () => {
    const badInner = JSON.stringify({
      format: 'meshslice-project',
      version: 2,
      savedAt: '2026-01-02T03:04:05.000Z',
      settings: {},
      objects: [{ name: 'Bad', stl: '@@@' }],
    });
    const content = JSON.stringify({
      format: 'meshslice-recovery',
      version: 1,
      savedAt: '2026-01-02T03:04:05.000Z',
      projectName: 'desk',
      project: badInner,
    });
    peek = { name: 'recovery.meshslice', path: '/tmp/recovery.meshslice', content };
    await useStore.getState().checkRecovery();
    expect(useStore.getState().recovery).not.toBeNull();
    await useStore.getState().recoverUnsaved();
    const st = useStore.getState();
    expect(st.recovery).toBeNull();
    expect(st.notice?.kind).toBe('error');
    expect(st.notice?.text).toContain('Could not recover the unsaved work');
    expect(st.notice?.text).toContain('/data/recovery-failed-1.meshslice');
    expect(st.settings.bedX).toBe(DEFAULT_SETTINGS.bedX);
    expect(cleared).toBe(0);
    expect(kept).toBe(1);
  });

  test('a copy that can neither be restored nor moved is not deleted either', async () => {
    keepFails = true;
    peek = { name: 'recovery.meshslice', path: '/tmp/recovery.meshslice', content: 'garbage' };
    await useStore.getState().checkRecovery();
    expect(cleared).toBe(0);
    expect(useStore.getState().notice?.kind).toBe('error');
    expect(useStore.getState().notice?.text).toContain('The copy is kept at /tmp/recovery.meshslice');
  });

  test('discardRecovery closes the prompt and deletes the copy', async () => {
    peek = { name: 'recovery.meshslice', path: '/tmp/recovery.meshslice', content: makeRecoveryText('desk', projectFixture()) };
    await useStore.getState().checkRecovery();
    await useStore.getState().discardRecovery();
    expect(useStore.getState().recovery).toBeNull();
    expect(cleared).toBe(1);
  });

  test('background save writes a recovery copy only while there are unsaved changes', async () => {
    useStore.setState({ projectName: 'desk', dirty: true, settings: { ...DEFAULT_SETTINGS, bedX: 315 } });
    await flushRecoverySave();
    expect(saves.length).toBe(1);
    const info = parseRecoveryText(saves[0]);
    expect(info).not.toBeNull();
    expect(info!.projectName).toBe('desk');
    expect(info!.objectCount).toBe(0);
    expect((JSON.parse(info!.content) as { settings: { bedX: number } }).settings.bedX).toBe(315);

    // With no unsaved changes there is nothing to save.
    useStore.setState({ dirty: false });
    await flushRecoverySave();
    expect(saves.length).toBe(1);
  });

  test('a pending recovery save can be cancelled or written at once', async () => {
    useStore.setState({ dirty: true, settings: { ...DEFAULT_SETTINGS, bedX: 320 } });
    scheduleRecoverySave();
    cancelRecoverySave();
    await sleep(30);
    expect(saves.length).toBe(0);

    scheduleRecoverySave();
    await flushRecoverySave();
    await sleep(30);
    expect(saves.length).toBe(1);
    cancelRecoverySave();
  });

  test('the autosave subscription writes after a quiet time and only for unsaved changes', async () => {
    const stop = attachRecoveryAutosave(15);
    try {
      // A change while the work is clean does nothing.
      useStore.setState({ settings: { ...DEFAULT_SETTINGS, bedX: 340 } });
      await sleep(40);
      expect(saves.length).toBe(0);
      // An unsaved change schedules a copy; a later change inside the delay waits.
      useStore.setState({ dirty: true, settings: { ...DEFAULT_SETTINGS, bedX: 341 } });
      await sleep(5);
      useStore.setState({ settings: { ...DEFAULT_SETTINGS, bedX: 342 } });
      await sleep(60);
      expect(saves.length).toBe(1);
      const info = parseRecoveryText(saves[0]);
      expect((JSON.parse(info!.content) as { settings: { bedX: number } }).settings.bedX).toBe(342);
      // Marking the work saved cancels a pending copy.
      useStore.setState({ settings: { ...DEFAULT_SETTINGS, bedX: 343 } });
      useStore.setState({ dirty: false });
      await sleep(40);
      expect(saves.length).toBe(1);
    } finally {
      stop();
      cancelRecoverySave();
    }
  });

  test('work without a pause gets a copy too', async () => {
    const stop = attachRecoveryAutosave(60, 100);
    try {
      for (let i = 0; i < 20; i++) {
        useStore.setState({ dirty: true, settings: { ...DEFAULT_SETTINGS, bedX: 300 + i } });
        await sleep(10);
      }
      expect(saves.length).toBeGreaterThan(0);
    } finally {
      stop();
      cancelRecoverySave();
    }
  });

  test('a failed recovery save shows one error notice and a later success resets the warning', async () => {
    saveOk = false;
    useStore.setState({ dirty: true, settings: { ...DEFAULT_SETTINGS, bedX: 350 } });
    await flushRecoverySave();
    expect(saves.length).toBe(0);
    expect(useStore.getState().notice?.kind).toBe('error');
    expect(useStore.getState().notice?.text).toContain('crash recovery copy');
    saveOk = true;
    useStore.setState({ dirty: true, settings: { ...DEFAULT_SETTINGS, bedX: 351 } });
    await flushRecoverySave();
    expect(saves.length).toBe(1);
    expect((JSON.parse(parseRecoveryText(saves[0])!.content) as { settings: { bedX: number } }).settings.bedX).toBe(351);
  });

  test('saveProject writes the project, marks work saved and deletes the recovery copy', async () => {
    useStore.setState({
      projectName: 'desk',
      dirty: true,
      objects: [],
      settings: { ...DEFAULT_SETTINGS, bedX: 300 },
    });
    await useStore.getState().saveProject();
    const st = useStore.getState();
    expect(savedProjectContent).toContain('meshslice-project');
    expect(st.dirty).toBe(false);
    expect(st.projectName).toBe('desk');
    expect(st.notice?.text).toContain('Saved project');
    expect(cleared).toBe(1);
  });

  test('a cancelled save keeps the work unsaved and keeps the recovery copy', async () => {
    saveReturn = null;
    useStore.setState({ dirty: true, settings: { ...DEFAULT_SETTINGS, bedX: 300 } });
    await useStore.getState().saveProject();
    expect(useStore.getState().dirty).toBe(true);
    expect(cleared).toBe(0);
  });

  test('an opened project keeps the slicer of this computer on every plate', async () => {
    const mine = { engine: 'prusaslicer' as const, externalPath: '/opt/prusa-slicer' };
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, engine: 'orca', externalPath: '/elsewhere/orca-slicer' } });
    useStore.getState().addShape('box');
    useStore.getState().addPlate();
    useStore.getState().addShape('box');
    saveReturn = '/two.meshslice';
    await useStore.getState().saveProject();
    openedProject = { name: 'two.meshslice', path: '/two.meshslice', content: savedProjectContent };
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, ...mine }, dirty: false });
    await useStore.getState().openProject();
    expect(useStore.getState().settings).toMatchObject(mine);
    expect(useStore.getState().otherPlates).toHaveLength(1);
    useStore.getState().switchPlate(useStore.getState().otherPlates[0].id);
    expect(useStore.getState().settings).toMatchObject(mine);
  });

  test('openProject loads the chosen project and deletes the old recovery copy', async () => {
    openedProject = { name: 'other.meshslice', path: '/tmp/other.meshslice', content: projectFixture() };
    useStore.setState({ dirty: true, recovery: parseRecoveryText(makeRecoveryText('desk', projectFixture())) });
    await useStore.getState().openProject();
    const st = useStore.getState();
    expect(st.objects.length).toBe(1);
    expect(st.projectName).toBe('other');
    expect(st.dirty).toBe(false);
    expect(st.recovery).toBeNull();
    expect(st.recentProjects).toContain('/tmp/other.meshslice');
    expect(cleared).toBe(1);
  });
});
