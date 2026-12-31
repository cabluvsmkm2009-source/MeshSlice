// Speed check with detailed models: how long an import takes, how long the window freezes, what MeshSlice adds
// to OrcaSlicer's own time, and how much memory the app needs. It fails when a number is over its limit.
// Run: bun run speed-check      (--no-build uses the files already built; MESHSLICE_APP checks a packaged app)
//   --slicer <program>          also slice with this OrcaSlicer
//   --size <500k or 1m>        check only this model
//   --slack <number>            multiply the time limits, for a slow computer such as a CI machine
//   --explain                   name the code that ran in the window during each long freeze
//   --report                    print the numbers but never fail
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appProgram, buildFirst, connectCdp, electronArgs, freePort, poll, sleep, stopElectron } from './cdp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const option = (name: string): string => {
  const at = process.argv.indexOf(name);
  return at >= 0 ? (process.argv[at + 1] ?? '') : '';
};
const slicer = option('--slicer') ? path.resolve(option('--slicer')) : '';
const slack = Number(option('--slack')) || 1;
const only = option('--size').toLowerCase();
const reportOnly = process.argv.includes('--report');
const explain = process.argv.includes('--explain');

/** Limits from the Stage 6 plan. Times are in seconds. */
const LIMITS = { freeze: 0.2, import500k: 5, added500k: 5, memoryGb: 2.5 };

const failures: string[] = [];
function measure(label: string, value: number, unit: string, limit?: number): void {
  const over = limit !== undefined && value > limit;
  const mark = limit === undefined ? '    ' : over ? 'FAIL' : 'PASS';
  console.log(`${mark}  ${label}: ${value.toFixed(2)} ${unit}${limit === undefined ? '' : ` (limit ${limit.toFixed(2)})`}`);
  if (over) failures.push(label);
}

// ---- Processes ----

interface Proc {
  pid: number;
  parent: number;
  rss: number;
  command: string;
}

/** The app process and everything it started. Windows has no ps, so the list is empty there. */
function appProcesses(rootPid: number): Proc[] {
  if (process.platform === 'win32') return [];
  const out = spawnSync('ps', ['-axo', 'pid=,ppid=,rss=,command='], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout ?? '';
  const all = out.split('\n').flatMap((line): Proc[] => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return m ? [{ pid: Number(m[1]), parent: Number(m[2]), rss: Number(m[3]) * 1024, command: m[4] }] : [];
  });
  const ours = new Set([rootPid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of all) if (!ours.has(p.pid) && ours.has(p.parent)) grew = !!ours.add(p.pid);
  }
  return all.filter((p) => ours.has(p.pid));
}

/** Watches memory and the run time of OrcaSlicer while something else runs. */
function watch(pid: number): { stop: () => { peakGb: number; slicerSec: number } } {
  let peak = 0;
  let first = 0;
  let last = 0;
  const look = () => {
    const now = Date.now();
    let sum = 0;
    for (const p of appProcesses(pid)) {
      if (slicer && p.command.startsWith(slicer)) {
        first ||= now;
        last = now;
      } else sum += p.rss;
    }
    peak = Math.max(peak, sum);
  };
  const timer = setInterval(look, 100);
  return {
    stop: () => {
      clearInterval(timer);
      return { peakGb: peak / 1024 ** 3, slicerSec: (last - first) / 1000 };
    },
  };
}

// ---- What held the window ----

interface CpuProfile {
  nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; children?: number[] }[];
  startTime: number;
  samples: number[];
  timeDeltas: number[];
}

/** Not our code: drawing by the browser itself, and waiting. */
const OUTSIDE = new Set(['(program)', '(idle)']);

/** Longest time in ms that the app's own code ran in one gap. With `print` it also names the calls that took the most time. */
function codeInFreezes(profile: CpuProfile, gaps: [number, number][], print: boolean): number {
  let longest = 0;
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map(profile.nodes.flatMap((n) => (n.children ?? []).map((c) => [c, n.id] as const)));
  for (const [from, to] of gaps) {
    const spent = new Map<string, number>();
    let at = 0;
    profile.samples.forEach((id, i) => {
      const ms = profile.timeDeltas[i] / 1000;
      at += ms;
      if (at < from || at > to) return;
      const stack: string[] = [];
      for (let n: number | undefined = id; n !== undefined && stack.length < 6; n = parent.get(n)) {
        const f = nodes.get(n)!.callFrame;
        if (f.functionName !== '(root)') stack.push(f.functionName || `line ${f.lineNumber + 1}`);
      }
      const key = stack.join(' < ');
      spent.set(key, (spent.get(key) ?? 0) + ms);
    });
    longest = Math.max(
      longest,
      [...spent].reduce((sum, [key, ms]) => (OUTSIDE.has(key) ? sum : sum + ms), 0),
    );
    if (!print) continue;
    console.log(`      Freeze of ${Math.round(to - from)} ms:`);
    for (const [key, ms] of [...spent].sort((a, b) => b[1] - a[1]).slice(0, 6)) console.log(`        ${Math.round(ms)} ms  ${key}`);
  }
  return longest;
}

// ---- The app ----

let child: ChildProcess | null = null;

/** A ball of 2 * n * (n - 1) triangles, built in the page before anything is measured. */
const BALL = `(n) => {
  const r = 20, count = 2 * n * (n - 1);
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
  return new Uint8Array(stl.buffer);
}`;

/** Ticks every few milliseconds; the longest gap between two ticks is the longest freeze. */
const FREEZE_METER = `window.__freeze = { longest: 0, last: performance.now(), log: [] };
  setInterval(() => {
    const f = window.__freeze, now = performance.now(), gap = now - f.last;
    if (gap > 100) f.log.push([Math.round(now), Math.round(gap)]);
    f.longest = Math.max(f.longest, gap); f.last = now;
  }, 5);`;

async function run(tmp: string): Promise<void> {
  const port = await freePort();
  const flags = ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'];
  child = spawn(await appProgram(), [...electronArgs(port, path.join(tmp, 'data')), ...flags], { cwd: root, stdio: 'ignore' });
  const cdp = await connectCdp(port, 90_000);
  const evaluate = <T>(expr: string) => cdp.evaluate<T>(expr);
  if (!(await poll(() => evaluate<boolean>(`typeof window.__store === 'function' && !!document.querySelector('.topbar')`), 60_000))) {
    throw new Error('The app window did not finish loading.');
  }
  await evaluate(
    `window.__store.subscribe((s) => s.question && setTimeout(() => s.question.answer(true), 0)); window.__store.getState().finishSetup('builtin'); ${FREEZE_METER} 1`,
  );
  if (slicer) await evaluate(`window.__store.getState().setSettings({ engine: 'orca', externalPath: ${JSON.stringify(slicer)} })`);
  const pid = child.pid as number;
  // Without a graphics card the processor draws every frame, which can take longer than any limit here. That time says
  // nothing about the app, so on such a computer only the time of the app's own code counts.
  const graphics = await evaluate<string>(`(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    return gl ? String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : 'none';
  })()`);
  const noCard = graphics === 'none' || /swiftshader|llvmpipe|software|basic render/i.test(graphics);
  const profiling = explain || noCard;
  console.log(`Graphics: ${graphics}${noCard ? ' (no graphics card: only the time of our own code is judged)' : ''}`);
  const measureFreeze = (when: string, seen: { freeze: number; code: number }) => {
    if (noCard) measure(`Longest freeze ${when}, with drawing`, seen.freeze, 's');
    measure(`Longest freeze ${when}`, noCard ? seen.code : seen.freeze, 's', LIMITS.freeze * slack);
  };

  /** Run code in the page and time it. After `minTailMs` it waits until the window is quiet, to catch the work that follows. */
  const timed = async (body: string, minTailMs: number) => {
    await evaluate(`Object.assign(window.__freeze, { longest: 0, last: performance.now(), log: [] }); 1`);
    const meter = watch(pid);
    if (profiling) {
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.start');
    }
    const profiled = await evaluate<number>('performance.now()');
    const sec = await evaluate<number>(
      `(async () => { const from = performance.now(); ${body}; return (performance.now() - from) / 1000; })()`,
    );
    await sleep(minTailMs);
    await poll(() => evaluate<boolean>(`performance.now() - (window.__freeze.log.at(-1)?.[0] ?? 0) > 1200`), 20_000);
    const seen = meter.stop();
    let code = 0;
    const freeze = await evaluate<{ longest: number; log: number[][] }>(`window.__freeze`);
    if (profiling) {
      const { profile } = (await cdp.send('Profiler.stop')) as { profile: CpuProfile };
      const gaps = freeze.log.map(([at, ms]): [number, number] => [at - ms - profiled, at - profiled]);
      const isLong = ([from, to]: [number, number]) => to - from > LIMITS.freeze * 1000;
      code = codeInFreezes(profile, gaps.filter(isLong), explain) / 1000;
    }
    return { sec, freeze: freeze.longest / 1000, code, ...seen };
  };

  for (const [n, name, size] of [
    [500, '500,000 triangles', '500k'],
    [708, '1 million triangles', '1m'],
  ] as const) {
    if (only && only !== size) continue;
    const big = n > 600;
    console.log(`\n${name}`);
    await evaluate(`window.__model = (${BALL})(${n}); 1`);
    await sleep(300);
    const imported = await timed(
      `await window.__store.getState().importFiles([{ name: 'ball.stl', ext: 'stl', data: window.__model }])`,
      3500,
    ) /* the recovery copy starts after 2.5 s */;
    const objects = await evaluate<number>(`window.__store.getState().objects.length`);
    if (objects !== 1) throw new Error(`The import failed: ${await evaluate(`window.__store.getState().notice?.text`)}`);
    measure('Import', imported.sec, 's', big ? undefined : LIMITS.import500k * slack);
    measureFreeze('during and after the import', imported);
    if (imported.peakGb) measure('Peak memory, import', imported.peakGb, 'GB', LIMITS.memoryGb);
    const saved = await timed(
      `await window.__recovery.flush();
      const savedBytes = await window.__recovery.bytes();
      if (!(typeof savedBytes === 'string' ? savedBytes.length > 0 : savedBytes.byteLength > 0)) throw new Error('save returned no bytes');`,
      600,
    );
    measureFreeze('during a save and recovery copy', saved);
    if (saved.peakGb) measure('Peak memory, save and recovery', saved.peakGb, 'GB', LIMITS.memoryGb);
    if (slicer) {
      const sliced = await timed(`await window.__store.getState().sliceNow()`, 500);
      const ok = await evaluate<boolean>(`(window.__store.getState().gcode ?? '').slice(0, 2000).includes('OrcaSlicer')`);
      if (!ok) throw new Error(`The slice failed: ${await evaluate(`window.__store.getState().notice?.text`)}`);
      measure('Slice with OrcaSlicer', sliced.sec, 's');
      measure('OrcaSlicer itself', sliced.slicerSec, 's');
      measure('Time added to OrcaSlicer', sliced.sec - sliced.slicerSec, 's', big ? undefined : LIMITS.added500k * slack);
      measureFreeze('during and after the slice', sliced);
      measure('Peak memory, slice', sliced.peakGb, 'GB', LIMITS.memoryGb);
    }
    await evaluate(
      `(() => { const s = window.__store.getState(); s.removeMany(s.objects.map((o) => o.id)); window.__model = null; })(); 1`,
    );
    await sleep(300);
  }
}

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-speed-'));
try {
  buildFirst(root);
  await run(tmp);
} catch (err) {
  console.error(err);
  failures.push('the check ran to the end');
} finally {
  await stopElectron(child);
  await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => undefined);
}
console.log(failures.length === 0 ? '\nAll speed limits are kept.' : `\nOver the limit or failed:\n - ${failures.join('\n - ')}`);
process.exit(failures.length === 0 || reportOnly ? 0 : 1);
