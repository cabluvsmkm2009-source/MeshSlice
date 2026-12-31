// Live check of the whole path with simulated printers of three brands: import and repair, slice, queue,
// send, watch and stop. Then the things that go wrong: bad files, a lost connection, a cut upload, a full
// disk and a crash of the app in the middle of a print. No real printer is used.
// Run: bun run path-check       (--no-build uses the files already built; MESHSLICE_APP checks a packaged app)
//   --slicer <program>          slice with this OrcaSlicer instead of the built-in slicer
//   --download-orca             get OrcaSlicer through the setup window first, as a new user does (about 400 MB)
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveElectron } from './electron-path';
import { PACKAGED_APP, appProgram, buildFirst, connectCdp, electronArgs, freePort, poll, sleep, stopElectron, type CdpEvent } from './cdp';
import { startHttpSim, type HttpSim } from '../tests/sim/http-sim';
import { writeFileSafe } from '../electron/safe-write';
import { SimMachine } from '../tests/sim/machine';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const slicerAt = process.argv.indexOf('--slicer');
const slicer = slicerAt >= 0 ? path.resolve(process.argv[slicerAt + 1] ?? '') : '';
const downloadOrca = process.argv.includes('--download-orca');

const MODELS = { octo: 'Ender 3', moon: 'Voron 2.4', prusa: 'Prusa MK4' } as const;
type Id = keyof typeof MODELS;
const IDS = Object.keys(MODELS) as Id[];
const KIND = { octo: 'octoprint', moon: 'moonraker', prusa: 'prusalink' } as const;

const failures: string[] = [];
function check(ok: boolean, label: string, detail: unknown = ''): void {
  const text = typeof detail === 'string' ? detail : JSON.stringify(detail);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${text && !ok ? `: ${text}` : ''}`);
  if (!ok) failures.push(label);
}

// ---- The app ----

let child: ChildProcess | null = null;
let cdp: Awaited<ReturnType<typeof connectCdp>> | null = null;
let cdpPort = 0;
const crashes: string[] = [];
// A page error thrown on purpose below can reach this event after the list is cleared.
const onPurposeFault = 'a fault in the page, key=secret123';
const onEvent: CdpEvent = (method, params) => {
  if (method === 'Runtime.exceptionThrown') {
    const text = params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text ?? 'exception';
    if (!text.includes(onPurposeFault)) crashes.push(text);
  }
};
const evaluate = <T>(expr: string): Promise<T> => {
  if (!cdp) throw new Error('The app is not running.');
  return cdp.evaluate<T>(expr);
};
/** Read or change the store: the text runs with st = the current state. */
const store = <T>(body: string): Promise<T> => evaluate<T>(`(async () => { const st = window.__store.getState(); ${body} })()`);
const notice = () => store<string>(`return st.notice ? st.notice.kind + ': ' + st.notice.text : ''`);

/** Wait for the app window to show its store and top bar. The error tells how long it waited and what was missing. */
async function waitForPage(timeoutMs: number, name: string): Promise<void> {
  const from = Date.now();
  const ready = await poll(
    () => evaluate<boolean>(`typeof window.__store === 'function' && !!document.querySelector('.topbar')`),
    timeoutMs,
  );
  if (ready) return;
  const seen = await evaluate<{ store: boolean; topbar: boolean; title: string }>(
    `({ store: typeof window.__store === 'function', topbar: !!document.querySelector('.topbar'), title: document.title })`,
  ).catch(() => null);
  const waited = ((Date.now() - from) / 1000).toFixed(1);
  const detail = seen
    ? `store ${seen.store ? 'ready' : 'missing'}, top bar ${seen.topbar ? 'ready' : 'missing'}, title ${JSON.stringify(seen.title)}`
    : 'the page gave no answer';
  throw new Error(`${name} did not finish loading after ${waited} s (${detail}).`);
}

/** Record every question; answer it at once unless the check wants to read and click it (window.__holdAsk). */
async function watchQuestions(): Promise<void> {
  await evaluate(
    `window.__asked = []; window.__holdAsk = false; window.__store.subscribe((s, prev) => { if (s.question && s.question !== prev.question) { window.__asked.push(s.question.title); if (!window.__holdAsk) setTimeout(() => s.question.answer(true), 0); } }); true`,
  );
}

async function startApp(userData: string, extra: string[] = []): Promise<void> {
  cdpPort = await freePort();
  child = spawn(await appProgram(), [...electronArgs(cdpPort, userData), ...extra], { cwd: root, stdio: 'ignore' });
  cdp = await connectCdp(cdpPort, 90_000, onEvent);
  await waitForPage(60_000, 'The app window');
  await cdp.send('Runtime.enable');
  await watchQuestions();
}

/** End the app without any warning, as a crash or a power cut does. */
async function killApp(): Promise<void> {
  const proc = child;
  child = null;
  cdp?.close();
  cdp = null;
  if (!proc || proc.exitCode !== null) return;
  const gone = new Promise<void>((done) => proc.once('close', () => done()));
  proc.kill('SIGKILL');
  await gone;
  await sleep(500); // The helper processes notice it a moment later.
}

// ---- Models ----

/** A closed box as STL text, optionally with triangles left out or cut short. */
function boxStl(size: [number, number, number], skip: number[] = []): string {
  const [x, y, z] = size;
  const v = [
    [0, 0, 0],
    [x, 0, 0],
    [x, y, 0],
    [0, y, 0],
    [0, 0, z],
    [x, 0, z],
    [x, y, z],
    [0, y, z],
  ];
  const f = [
    [0, 2, 1],
    [0, 3, 2],
    [4, 5, 6],
    [4, 6, 7],
    [0, 1, 5],
    [0, 5, 4],
    [1, 2, 6],
    [1, 6, 5],
    [2, 3, 7],
    [2, 7, 6],
    [3, 0, 4],
    [3, 4, 7],
  ];
  const tri = (t: number[]) => `facet normal 0 0 0\nouter loop\n${t.map((i) => `vertex ${v[i].join(' ')}`).join('\n')}\nendloop\nendfacet`;
  return `solid box\n${f
    .filter((_, i) => !skip.includes(i))
    .map(tri)
    .join('\n')}\nendsolid box\n`;
}
const importText = (name: string, text: string) =>
  store<{ objects: number; notice: string }>(`
    await st.importFiles([{ name: ${JSON.stringify(name)}, ext: ${JSON.stringify(name.split('.').pop())}, data: new TextEncoder().encode(${JSON.stringify(text)}) }]);
    const now = window.__store.getState();
    return { objects: now.objects.length, notice: now.notice ? now.notice.kind + ': ' + now.notice.text : '' };`);

// ---- Printers ----

const machines = {} as Record<Id, SimMachine>;
const sims = {} as Record<Id, HttpSim>;
const mistakes = () => IDS.flatMap((id) => machines[id].mistakes);
const refresh = () => store<void>(`await st.refreshPrinterStatus()`);
type Job = { id: string; printerId: string; state: string; fileName: string; usedGrams?: number };
const history = () => store<Job[]>(`return st.printHistory`);
const queue = () => store<{ id: string; fileName: string; error?: string }[]>(`return st.printQueue`);
const grams = () => store<number>(`return st.spools[0].remainingGrams`);
/** Refresh until something is true, at most 20 seconds. */
async function until(done: () => boolean | Promise<boolean>): Promise<boolean> {
  return !!(await poll(async () => {
    await refresh();
    return done();
  }, 20_000));
}

/** Slice the plate for one printer model and put it in the queue for any idle printer. */
async function enqueue(id: Id, plate: string): Promise<{ gcode: number; notice: string }> {
  return store(`
    st.setSettings({ printerName: ${JSON.stringify(MODELS[id])} });
    window.__store.setState({ projectName: ${JSON.stringify(plate)} });
    await window.__store.getState().sliceNow();
    const s = window.__store.getState();
    const sliced = s.gcode ? s.gcode.length : 0;
    const why = s.notice ? s.notice.text : '';
    if (sliced) await s.enqueueCurrent('');
    const n = window.__store.getState().notice;
    return { gcode: sliced, notice: sliced ? (n ? n.text : '') : why };`);
}

async function setUpOrca(): Promise<void> {
  const offered = await poll(
    () =>
      evaluate<string>(
        `[...document.querySelectorAll('[aria-label="Set up slicing"] button')].map((b) => b.textContent.trim()).find((t) => t.startsWith('Download OrcaSlicer')) ?? ''`,
      ),
    15_000,
  );
  check(
    !!offered,
    'the setup window offers the OrcaSlicer download',
    await evaluate(`document.querySelector('[aria-label="Set up slicing"]')?.innerText ?? 'no window'`),
  );
  if (!offered) return;
  const from = Date.now();
  await evaluate(
    `[...document.querySelectorAll('[aria-label="Set up slicing"] button')].find((b) => b.textContent.trim().startsWith('Download OrcaSlicer')).click()`,
  );
  const end = await poll(
    () =>
      store<{ path: string; notice: string } | false>(
        `return st.busy ? false : { path: st.settings.externalPath, notice: st.notice ? st.notice.text : '' }`,
      ),
    15 * 60_000,
  );
  check(!!end?.path, 'OrcaSlicer downloads and unpacks from the setup window', end?.notice ?? 'too slow');
  console.log(`      ${Math.round((Date.now() - from) / 1000)} s, ${end?.path ?? ''}`);
  await evaluate(
    `[...document.querySelectorAll('[aria-label="Set up slicing"] button')].find((b) => b.textContent.trim().startsWith('Use OrcaSlicer')).click()`,
  );
}

// ---- Checks ----

/** A ball of 499,000 triangles: far more than one call can take as arguments in Electron. */
async function checkDetailedModel(): Promise<void> {
  const r = await store<{ objects: number; gcode: string; notice: string }>(`
    const n = 500, r = 20, count = 2 * n * (n - 1);
    const stl = new DataView(new ArrayBuffer(84 + count * 50));
    stl.setUint32(80, count, true);
    let t = 0;
    const at = (i, j) => {
      const a = Math.PI * i / n, b = 2 * Math.PI * (j % n) / n, s = i === 0 || i === n ? 0 : Math.sin(a);
      return [r * s * Math.cos(b), r * s * Math.sin(b), r - r * Math.cos(a)];
    };
    const add = (...p) => { p.flat().forEach((v, k) => stl.setFloat32(84 + t * 50 + 12 + k * 4, v, true)); t++; };
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      if (i < n - 1) add(at(i, j), at(i + 1, j + 1), at(i + 1, j));
      if (i > 0) add(at(i, j), at(i, j + 1), at(i + 1, j + 1));
    }
    await st.importFiles([{ name: 'detailed.stl', ext: 'stl', data: new Uint8Array(stl.buffer) }]);
    await window.__store.getState().sliceNow();
    const now = window.__store.getState();
    const result = { objects: now.objects.length, gcode: (now.gcode ?? '').slice(0, 2000), notice: now.notice ? now.notice.text : '' };
    st.removeMany(now.objects.map((o) => o.id));
    return result;`);
  check(r.objects === 1 && r.gcode.includes('OrcaSlicer'), 'a model of 499,000 triangles slices with OrcaSlicer', r);
}

async function checkPath(): Promise<void> {
  console.log('\nThe whole path');
  if (downloadOrca) await setUpOrca();
  else await store(`st.finishSetup('builtin')`);
  if (slicer) await store(`st.setSettings({ engine: 'orca', externalPath: ${JSON.stringify(slicer)} })`);

  const bad = [
    ['noise.stl', 'this is not a model'],
    ['empty.stl', ''],
    ['cut.stl', boxStl([20, 20, 5]).slice(0, 700)],
    ['noise.3mf', 'PK not a zip'],
    ['noise.step', 'ISO-10303-21; broken'],
    ['noise.obj', 'v 1 2\nf 9 9 9'],
  ];
  for (const [name, text] of bad) {
    const r = await importText(name, text);
    check(r.objects === 0 && r.notice.startsWith('error:') && r.notice.includes(name), `a bad file gives a clear message: ${name}`, r);
  }

  if (slicer || downloadOrca) await checkDetailedModel();

  const fixed = await importText('cracked.stl', boxStl([20, 20, 5], [3]));
  check(fixed.objects === 1 && /repair|clos|fill/i.test(fixed.notice), 'a cracked model is imported and repaired', fixed);

  for (const id of IDS) {
    machines[id] = new SimMachine(MODELS[id]);
    sims[id] = await startHttpSim(KIND[id], machines[id]);
  }
  await store(
    `window.__store.setState({ spools: [{ id: 'spool1', name: 'Test PLA', material: 'PLA', color: '#ffffff', totalGrams: 1000, remainingGrams: 1000 }] })`,
  );
  for (const id of IDS) {
    await store(
      `st.savePrinter(${JSON.stringify({ id, name: id, kind: KIND[id], url: sims[id].url, apiKey: 'test', model: MODELS[id], ...(id === 'octo' ? { spoolId: 'spool1' } : {}) })})`,
    );
  }
  const statuses = () => store<Record<string, { state: string; progress: number }>>(`return st.printerStatuses`);
  const idle = await until(async () => {
    const now = await statuses();
    return IDS.every((id) => now[id]?.state === 'idle');
  });
  check(idle, 'three printers of different brands connect', await statuses());

  for (const id of IDS) {
    const r = await enqueue(id, `first ${id}`);
    check(r.gcode > 0 && r.notice.startsWith('Added'), `slice and queue for ${MODELS[id]}`, r);
  }
  if (slicer || downloadOrca) {
    const by = await store<string>(`return ((st.gcode ?? '').match(/generated by (\\S+)/) ?? ['', 'the built-in slicer'])[1]`);
    check(by === 'OrcaSlicer', 'the files come from OrcaSlicer', by);
  }
  await store(`st.setAutoDispatch(true)`);
  await refresh();
  check(
    IDS.every((id) => machines[id].prints.length === 0),
    'nothing starts before the beds are confirmed',
  );
  for (const id of IDS) await store(`st.setBedClear('${id}', true)`);
  check(
    await until(() => IDS.every((id) => machines[id].prints.length === 1)),
    'each job starts on the right printer',
    IDS.map((id) => machines[id].prints),
  );

  machines.octo.advance(40);
  machines.moon.advance(40);
  const shown = await until(async () => {
    const now = await statuses();
    return Math.round(now.octo.progress) === 40 && Math.round(now.moon.progress) === 40;
  });
  check(shown, 'progress is shown', await statuses());
  await store(`st.setActivePrinter('prusa')`);
  await store(`await st.printerAction('pause')`);
  check(machines.prusa.state === 'paused', 'pause reaches the printer', machines.prusa.state);
  await store(`await st.printerAction('cancel')`);
  check(machines.prusa.state === 'stopped', 'stop reaches the printer', machines.prusa.state);
  check(
    await until(async () => (await history()).some((j) => j.printerId === 'prusa' && j.state === 'cancelled')),
    'the stopped print is in the history',
  );
}

/** Whether the page storage on the disk holds a text. Chromium stores plain text in one or two bytes a letter. */
async function onDisk(userData: string, text: string): Promise<boolean> {
  const dir = path.join(userData, 'Local Storage');
  const files = (await fs.readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile());
  const data = await Promise.all(files.map((e) => fs.readFile(path.join(e.parentPath, e.name)).catch(() => Buffer.alloc(0))));
  return data.some((d) => d.includes(Buffer.from(text, 'latin1')) || d.includes(Buffer.from(text, 'utf16le')));
}

async function checkFaults(userData: string): Promise<void> {
  console.log('\nLost connection');
  sims.moon.offline(true);
  // The first refresh can join a status check that began before the connection was lost.
  check(await until(async () => (await notice()).includes('Lost connection to moon')), 'a lost printer is reported', await notice());
  check(
    (await history()).some((j) => j.printerId === 'moon' && j.state === 'printing'),
    'its print stays open',
  );
  machines.moon.advance(100); // The printer goes on alone and finishes.
  sims.moon.offline(false);
  check(
    await until(async () => (await history()).some((j) => j.printerId === 'moon' && j.state === 'completed')),
    'the finished print is noticed when the printer is back',
    await history(),
  );

  console.log('\nCut upload');
  machines.moon.clearByHand();
  await enqueue('moon', 'second moon');
  sims.moon.cutNextUpload();
  await refresh();
  await store(`st.setBedClear('moon', true)`);
  const back = await until(async () => (await queue()).some((q) => !!q.error));
  check(back && machines.moon.prints.length === 1, 'the job goes back to the queue with the reason', await queue());
  await refresh();
  check(machines.moon.prints.length === 1, 'it is not sent again by itself');

  console.log('\nCrash in the middle of a print');
  const before = await grams();
  // The copy of unsaved work follows 2.5 s after the last change. Chromium writes earlier changes within 5 s by itself,
  // and that write must not take the next job along.
  await sleep(6500);
  await enqueue('prusa', 'waiting prusa');
  // Killed as soon as the job is on the disk. The app must write it at once; Chromium alone takes about 5 s.
  const queued = await queue();
  const lastJob = queued[queued.length - 1].id;
  check(!!(await poll(() => onDisk(userData, lastJob), 3000)), 'a queued job is on the disk within 3 s', lastJob);
  await killApp();
  machines.octo.advance(20);
  await startApp(userData);
  const jobs = await history();
  check((await queue()).length === queued.length, 'the queue is still there', { before: queued.length, after: (await queue()).length });
  check(
    jobs.some((j) => j.printerId === 'octo' && j.state === 'printing'),
    'the running print is still open, not marked as stopped',
    jobs,
  );
  check(
    !!(await poll(() => evaluate<boolean>(`!!document.querySelector('[aria-label="Recover unsaved work"]')`), 5000)),
    'the unsaved plate is offered again',
  );
  await store(`await st.recoverUnsaved()`);
  check((await store<number>(`return st.objects.length`)) === 1, 'the plate comes back');
  await refresh();
  const total = IDS.map((id) => machines[id].prints.length).join();
  machines.octo.advance(100);
  check(
    await until(async () => (await history()).some((j) => j.printerId === 'octo' && j.state === 'completed')),
    'the print is finished in the history',
    await history(),
  );
  check((await grams()) < before, 'its filament is taken off the spool', { before, after: await grams() });
  await refresh();
  check(IDS.map((id) => machines[id].prints.length).join() === total, 'no queued job starts on a bed nobody confirmed after the crash');
  check(mistakes().length === 0, 'no printer got a wrong start', mistakes());
}

/** A crash while a file is on its way to the printer: the job must not disappear, and must not start twice. */
async function checkCrashWhileSending(userData: string): Promise<void> {
  console.log('\nCrash while a file is being sent');
  machines.prusa.clearByHand();
  await store(`st.setAutoDispatch(false)`);
  const name = 'waiting prusa';
  const job = (await queue()).find((q) => q.fileName.startsWith(name));
  if (!job) return check(false, 'the job to send is in the queue', await queue());
  sims.prusa.stall(true);
  await store(`void st.dispatchQueueJob('${job.id}', 'prusa')`);
  await until(async () => store<boolean>(`return !!st.sendingJob`));
  await killApp();
  sims.prusa.stall(false);
  await startApp(userData);
  const q = (await queue()).find((x) => x.id === job.id);
  check(!!q?.error, 'the job is still in the queue, marked to check the printer first', await queue());
  await store(`st.setAutoDispatch(true)`);
  await refresh();
  await store(`st.setBedClear('prusa', true)`);
  await refresh();
  await sleep(500);
  check(machines.prusa.prints.length === 1, 'it does not start by itself');
}

/** The X asks: close, or keep in the taskbar. Opened again, a hidden window comes back and one on screen asks if it should be replaced. */
async function checkSecondCopy(tmp: string): Promise<void> {
  console.log('\nOpened a second time');
  const data = path.join(tmp, 'second');
  const LOST = 'Your settings are not being saved';
  const asked = () => evaluate<string[]>(`window.__asked`);
  const names = () => store<string[]>(`return st.printers.map((p) => p.name)`);
  const inspect = await freePort();
  await startApp(data, [`--inspect=${inspect}`]);
  const main = await connectCdp(inspect, 20_000, undefined, 'node');
  const electron = `(globalThis.process.mainModule ?? { require }).require('electron')`;
  const windows = () => main.evaluate<boolean[]>(`${electron}.BrowserWindow.getAllWindows().map((w) => w.isVisible())`);
  const windowIds = () => main.evaluate<string>(`${electron}.BrowserWindow.getAllWindows().map((w) => w.webContents.id).join(',')`);
  const closeWindow = () => main.evaluate(`${electron}.BrowserWindow.getAllWindows()[0].close(); true`);
  const question = () =>
    evaluate<{ title: string; text: string; buttons: string[] } | null>(
      `(() => { const q = window.__store.getState().question; if (!q || !document.querySelector('.question-card')) return null; return { title: q.title, text: q.text, buttons: [...document.querySelectorAll('.question-card button')].map((b) => b.textContent.trim()) }; })()`,
    );
  const click = (label: string) =>
    evaluate<boolean>(
      `(() => { const b = [...document.querySelectorAll('.question-card button')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); if (!b) return false; b.click(); return true; })()`,
    );
  const launchSecond = async () => {
    const second = spawn(await appProgram(), electronArgs(await freePort(), data), { cwd: root, stdio: 'ignore' });
    const ended = await poll(async () => second.exitCode !== null, 30_000);
    if (!ended) second.kill('SIGKILL');
    return !!ended;
  };
  const KEEP = process.platform === 'darwin' ? 'Keep in menu bar' : 'Send to taskbar';
  const OPEN_NEW = 'Close it and open a new one';
  const REOPEN_TITLE = 'MeshSlice Studio is already open';
  try {
    await store(`st.finishSetup('builtin')`);
    await store(
      `st.savePrinter(${JSON.stringify({ id: 'octo', name: 'kept printer', kind: 'octoprint', url: sims.octo.url, apiKey: 'test', model: MODELS.octo })})`,
    );
    await sleep(500);

    // The X asks: close, or send to the taskbar. With unsaved work it says so and offers Close without saving too.
    await evaluate(`window.__holdAsk = true; window.api.setDirty(true); true`);
    await sleep(200);
    // Two clicks on the X: the answer must count for the question that is on screen.
    await closeWindow();
    await poll(question, 10_000);
    await closeWindow();
    await sleep(500);
    const dirtyAsk = await poll(question, 10_000);
    check(!!dirtyAsk && dirtyAsk.title === 'Close MeshSlice Studio?', 'closing the window with unsaved work asks', dirtyAsk);
    check(
      !!dirtyAsk && ['Cancel', 'Close without saving', KEEP].every((label) => dirtyAsk.buttons.includes(label)),
      `the close question offers Cancel, Close without saving and ${KEEP}`,
      dirtyAsk?.buttons,
    );
    check(!!dirtyAsk && dirtyAsk.text.includes('unsaved changes'), 'the close question names the unsaved changes', dirtyAsk?.text);
    check(await click('Cancel'), 'Cancel works', await question());
    check(!!(await poll(async () => (await windows()).join() === 'true', 5000)), 'Cancel keeps the window open', await windows());

    // With unsaved work, the taskbar keeps the window and its page.
    await closeWindow();
    await poll(question, 10_000);
    await closeWindow();
    await sleep(500);
    check(await click(KEEP), `${KEEP} can be picked with unsaved work, after two clicks on the X`);
    check(
      !!(await poll(async () => (await windows()).join() === 'false', 5000)),
      'unsaved work stays in the hidden window',
      await windows(),
    );
    await main.evaluate(`${electron}.BrowserWindow.getAllWindows()[0].show(); true`);

    // Changed while the question is open: Close must not drop work that the question did not name.
    await evaluate(`window.api.setDirty(false); true`);
    await sleep(200);
    await closeWindow();
    await poll(question, 10_000);
    await evaluate(`window.api.setDirty(true); true`);
    await sleep(200);
    await click('Close');
    const late = await poll(async () => ((await question())?.text.includes('unsaved changes') ? question() : null), 5000);
    check(!!late, 'a change made while the question is open is asked about', await question());
    await click('Cancel');

    // Saved and clean: the X asks about close or the taskbar.
    await evaluate(`window.api.setDirty(false); window.__store.setState({ dirty: false }); true`);
    await sleep(200);
    await closeWindow();
    const closeAsk = await poll(question, 10_000);
    check(!!closeAsk && closeAsk.title === 'Close MeshSlice Studio?', 'closing the clean window asks: close, or keep it', closeAsk);
    check(
      !!closeAsk && ['Cancel', 'Close', KEEP].every((label) => closeAsk.buttons.includes(label)),
      `the close question offers Cancel, Close and ${KEEP}`,
      closeAsk?.buttons,
    );
    check(await click(KEEP), `the button ${KEEP} works`, await question());
    check(!!(await poll(async () => (await windows()).join() === 'false', 5000)), 'it sends the window to the taskbar', await windows());

    // Opened again while hidden: the window only comes back.
    check(await launchSecond(), 'a second copy closes by itself');
    check(!!(await poll(async () => (await windows()).join() === 'true', 5000)), 'the window that was hidden comes back', await windows());
    await sleep(1000);
    check((await question()) === null, 'it comes back without a question', await question());

    // Opened again while on screen: it asks if the window should be replaced.
    check(await launchSecond(), 'another copy closes by itself');
    const reopenAsk = await poll(question, 10_000);
    check(!!reopenAsk && reopenAsk.title === REOPEN_TITLE, 'the app says it is already open', reopenAsk);
    check(
      !!reopenAsk && reopenAsk.text.includes('close the previous window') && reopenAsk.buttons.includes('Keep the open window'),
      'it asks whether to close the previous window',
      reopenAsk,
    );
    const firstId = await windowIds();
    check(await click('Keep the open window'), 'Keep the open window works', await question());
    await sleep(300);
    check((await windows()).join() === 'true' && (await windowIds()) === firstId, 'the open window stays', {
      windows: await windows(),
      ids: await windowIds(),
    });

    // Opened again, answer yes: the old window closes and a new one opens.
    check(await launchSecond(), 'one more copy closes by itself');
    const askAgain = await poll(question, 10_000);
    check(!!askAgain && askAgain.title === REOPEN_TITLE, 'the app asks again', askAgain);
    await evaluate(
      `[...document.querySelectorAll('.question-card button')].find((x) => x.textContent.trim() === ${JSON.stringify(OPEN_NEW)})?.click(); true`,
    ).catch(() => undefined);
    const replaced = await poll(async () => {
      const ids = await windowIds().catch(() => '');
      const seen = await windows().catch(() => [] as boolean[]);
      return ids !== firstId && ids !== '' && seen.join() === 'true';
    }, 20_000);
    check(!!replaced, 'the old window closes and a new one opens', {
      ids: await windowIds().catch(() => 'gone'),
      windows: await windows().catch(() => []),
    });
    cdp?.close();
    cdp = await connectCdp(cdpPort, 30_000, onEvent);
    await waitForPage(30_000, 'The new window');
    await cdp.send('Runtime.enable');
    await watchQuestions();
    check((await names()).join() === 'kept printer', 'the new window has the saved printer', await names());
    check((await windows()).length === 1, 'only one window is open', await windows());
    await sleep(3000);
    check(!(await asked()).includes(LOST), 'no warning while the settings are saved', await asked());

    // Close in the close question ends the app.
    await evaluate(`window.__holdAsk = true; true`);
    await closeWindow();
    const finalAsk = await poll(question, 10_000);
    check(!!finalAsk && finalAsk.title === 'Close MeshSlice Studio?', 'closing the window asks again', finalAsk);
    main.close(); // An app with a debugger attached waits for it before it ends.
    await evaluate(
      `[...document.querySelectorAll('.question-card button')].find((x) => x.textContent.trim() === 'Close')?.click(); true`,
    ).catch(() => undefined);
    check(!!(await poll(async () => child?.exitCode !== null, 15_000)), 'Close ends the app');
  } finally {
    main.close();
  }
  await killApp();

  // An older version that is still open does not know the rule of one copy.
  const program = PACKAGED_APP ? await resolveElectron() : await appProgram();
  const args = electronArgs(await freePort(), data).filter((a) => a !== '.');
  const holder = spawn(program, [path.join(root, 'scripts/storage-holder.cjs'), ...args], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  let said = '';
  holder.stdout?.on('data', (d: Buffer) => (said += d.toString()));
  try {
    check(!!(await poll(async () => said.includes('holding'), 30_000)), 'an older copy holds the settings', said);
    await startApp(data);
    const warned = await poll(async () => (await asked()).includes(LOST), 40_000);
    check(!!warned, 'the app says that it cannot save the settings', { asked: await asked(), printers: await names() });
    await killApp();
  } finally {
    await stopElectron(holder);
  }
  await sleep(500);
  await startApp(data);
  check((await names()).join() === 'kept printer', 'the printer is back after the older copy is closed', await names());
  await sleep(3000);
  check(!(await asked()).includes(LOST), 'and the warning is gone', await asked());
  await killApp();
}

/** The page of the window ends by itself, twice. And a slice that takes long is canceled. */
async function checkWindowCrash(tmp: string): Promise<void> {
  console.log('\nThe window crashes');
  const data = path.join(tmp, 'crash');
  const inspect = await freePort();
  await startApp(data, [`--inspect=${inspect}`]);
  const main = await connectCdp(inspect, 20_000, undefined, 'node');
  const electron = `(globalThis.process.mainModule ?? { require }).require('electron')`;
  const crash = () => main.evaluate(`${electron}.BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer(); true`);
  const join = async () => {
    cdp?.close();
    cdp = await connectCdp(cdpPort, 30_000, onEvent);
    return !!(await poll(() => evaluate<boolean>(`typeof window.__store === 'function' && !!document.querySelector('.topbar')`), 30_000));
  };
  const log = () => fs.readFile(path.join(data, 'logs', 'problems.log'), 'utf8').catch(() => '');
  try {
    await store(`st.finishSetup('builtin')`);
    await store(`st.addShape('sphere')`);

    if (slicer) await store(`st.setSettings({ engine: 'orca', externalPath: ${JSON.stringify(slicer)} })`);
    // A fine sphere takes a while. Cancel must stop it at once, and the next slice must work.
    await store(
      `st.updateTransform(st.objects[0].id, { scale: [4, 4, 4] }); st.dropToBed(st.objects[0].id); st.setSettings({ layerHeight: 0.04, infillDensity: 100 })`,
    );
    // Programs that run from the slicer's file, without this check itself, which has the file as an argument.
    const running = () =>
      spawnSync('ps', ['-axo', 'command'], { encoding: 'utf8' })
        .stdout.split('\n')
        .filter((line) => line.startsWith(slicer)).length;
    const watch = !!slicer && process.platform !== 'win32';
    await store(`window.__slice = st.sliceNow()`);
    if (watch) check(!!(await poll(async () => running() > 0, 10_000)), 'the slicer program runs');
    const clicked = await poll(
      () =>
        evaluate<boolean>(
          `(() => { const b = document.querySelector('.busy-overlay button'); if (!b) return false; b.click(); return true; })()`,
        ),
      5000,
    );
    const ended = await poll(() => store<boolean>(`return !st.busy`), 2000);
    check(!!clicked && !!ended && (await notice()) === 'info: Slicing was canceled.', 'Cancel stops a slice', await notice());
    if (watch) check(!!(await poll(async () => running() === 0, 3000)), 'and ends the slicer program');
    await store(`st.setSettings({ layerHeight: 0.3, infillDensity: 10 })`);
    await store(`await st.sliceNow()`);
    const by = await store<string>(`return st.gcode ? (st.gcode.match(/generated by (\\S+)/) ?? ['', 'the built-in slicer'])[1] : ''`);
    check(!!by && (!slicer || by === 'OrcaSlicer'), `the plate can be sliced again with ${by || 'no slicer'}`, await notice());

    await evaluate(`setTimeout(() => { throw new Error('${onPurposeFault}'); }, 0); true`);
    const logged = await poll(async () => (await log()).includes('a fault in the page'), 5000);
    check(!!logged && !(await log()).includes('secret123'), 'an error in the page is in the problem log, without keys', await log());
    crashes.length = 0; // That one was on purpose.

    check(
      !!(await poll(async () => !!(await fs.stat(path.join(data, 'recovery.meshslice')).catch(() => null)), 20_000)),
      'there is a copy of the unsaved work',
    );
    await crash();
    await sleep(1500);
    check(await join(), 'the window is loaded again by itself');
    check(!!(await poll(async () => (await notice()).includes('loaded again'), 5000)), 'it says what happened', await notice());
    check(!!(await poll(() => store<boolean>(`return !!st.recovery`), 5000)), 'it offers the unsaved work');
    await store(`await st.recoverUnsaved()`);
    check((await store<number>(`return st.objects.length`)) === 1, 'the unsaved work is back');

    // Again at once: it asks, so a page that always crashes does not load for ever.
    await main.evaluate(
      `globalThis.__boxes = []; ${electron}.dialog.showMessageBox = (w, o) => { globalThis.__boxes.push(o.message); return new Promise((r) => (globalThis.__press = r)); }; true`,
    );
    await crash();
    const boxes = () => main.evaluate<string[]>(`globalThis.__boxes`);
    check(!!(await poll(async () => (await boxes()).length === 1, 5000)), 'after a second crash it asks first', await boxes());
    await main.evaluate(`globalThis.__press({ response: 0 }); true`);
    await sleep(1500);
    check(await join(), 'Load it again works');
  } finally {
    main.close();
    await killApp();
  }
}

/** Unsaved work that cannot be opened after a crash stays on the disk. */
async function checkDamagedRecovery(tmp: string): Promise<void> {
  console.log('\nDamaged unsaved work');
  const data = path.join(tmp, 'damaged');
  await fs.mkdir(data, { recursive: true });
  const text = '{"format":"meshslice-recovery","project":"cut in the mid';
  await fs.writeFile(path.join(data, 'recovery.meshslice'), text);
  await startApp(data);
  const kept = await poll(async () => (await fs.readdir(data)).find((f) => f.startsWith('recovery-failed-')), 15_000);
  check(!!kept && (await fs.readFile(path.join(data, kept), 'utf8')) === text, 'a copy that cannot be opened is kept', kept);
  check(!!kept && !!(await poll(async () => (await notice()).includes(kept), 5000)), 'the app says where it is', await notice());
  await killApp();
}

/** The app data folder on a disk that is full. macOS only: it uses a small disk image. */
async function checkFullDisk(tmp: string): Promise<void> {
  if (process.platform !== 'darwin') return console.log('\nFull disk: skipped, it needs macOS disk images');
  console.log('\nFull disk');
  const image = path.join(tmp, 'small.dmg');
  const mount = path.join(tmp, 'small');
  const sh = (cmd: string, args: string[]) => {
    const r = spawnSync(cmd, args, { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`${cmd} ${args[0]} failed: ${r.stderr}`);
  };
  sh('hdiutil', ['create', '-size', '60m', '-fs', 'HFS+', '-volname', 'MeshSliceSmall', image]);
  await fs.mkdir(mount, { recursive: true });
  sh('hdiutil', ['attach', '-nobrowse', '-mountpoint', mount, image]);
  try {
    const data = path.join(mount, 'data');
    await startApp(data);
    await store(`st.finishSetup('builtin')`);
    await store(`st.addShape('box')`);
    await store(`await st.sliceNow()`);
    const project = path.join(mount, 'work.meshslice');
    await fs.writeFile(project, 'the earlier project');
    // The app gives the warning about the recovery copy once, and another message can replace it: keep them all.
    await evaluate(
      `window.__said = []; window.__store.subscribe((s, prev) => { if (s.notice && s.notice !== prev.notice) window.__said.push(s.notice.text); }); true`,
    );
    // Fill the disk to the last byte.
    const filler = await fs.open(path.join(mount, 'filler'), 'w');
    let size = 1024 * 1024;
    while (size >= 1) {
      try {
        await filler.write(Buffer.alloc(size));
      } catch {
        size = Math.floor(size / 4);
      }
    }
    await filler.close().catch(() => undefined);
    // Read the message at once: the warning about the recovery copy can replace it a moment later.
    const said = await store<string>(
      `await st.enqueueCurrent(''); const n = window.__store.getState().notice; return n ? n.kind + ': ' + n.text : ''`,
    );
    check(
      (await queue()).length === 0 && said.startsWith('error:') && /full|space/i.test(said),
      'a job that cannot be saved is refused with the reason',
      said,
    );
    const refused = await writeFileSafe(project, 'x'.repeat(1024 * 1024)).then(
      () => '',
      (err: Error) => err.message,
    );
    check(
      /disk is full/.test(refused) && (await fs.readFile(project, 'utf8')) === 'the earlier project',
      'saving a project leaves the earlier file whole',
      refused,
    );
    await store(`st.addShape('cylinder')`);
    const texts = () => evaluate<string[]>(`window.__said`);
    const warned = await poll(async () => (await texts()).some((t) => /recovery copy/i.test(t)), 15_000);
    check(!!warned, 'the app says that the recovery copy cannot be written', await texts());
    check((await store<number>(`return st.objects.length`)) === 2, 'the plate is untouched and the app goes on');
  } finally {
    await killApp();
    spawnSync('hdiutil', ['detach', mount, '-force']);
  }
}

// ---- Run ----

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-path-'));
process.once('SIGINT', () => {
  void killApp().finally(() => process.exit(130));
});
try {
  buildFirst(root);
  const userData = path.join(tmp, 'data');
  await startApp(userData);
  if (
    !(await fs.stat(path.join(userData, 'Local Storage')).then(
      () => true,
      () => false,
    ))
  ) {
    throw new Error('The app did not use the temporary data folder.');
  }
  await checkPath();
  await checkFaults(userData);
  await checkCrashWhileSending(userData);
  await killApp();
  await checkSecondCopy(tmp);
  await checkWindowCrash(tmp);
  await checkDamagedRecovery(tmp);
  await checkFullDisk(tmp);
  check(crashes.length === 0, 'no errors inside the app window', crashes.join(' | ').slice(0, 800));
} catch (err) {
  check(false, 'the check ran to the end', err instanceof Error ? (err.stack ?? err.message) : String(err));
} finally {
  await stopElectron(child);
  for (const id of IDS) sims[id]?.stop();
  await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => undefined);
}
console.log(failures.length === 0 ? '\nThe whole path works.' : `\n${failures.length} problem(s):\n - ${failures.join('\n - ')}`);
process.exit(failures.length === 0 ? 0 : 1);
