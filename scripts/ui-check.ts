// Live UI check for the Farm and Print dialogs, against local mock printers and cameras.
// Builds the app, starts it with a temporary data folder, checks queue, Retry, locked controls,
// library guard, live video and keychain storage, then closes the app and removes temp files.
// Run: bun run ui-check            (add -- --keep-shots, or -- --shots <dir>, to keep screenshots)
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appProgram, buildFirst, connectCdp, electronArgs, freePort, poll, sleep, stopElectron, type CdpEvent } from './cdp';
import { startUiMock } from './ui-mock';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value && !value.startsWith('--') ? value : undefined;
}

const shotsArg = argValue('--shots');
const keepShots = process.argv.includes('--keep-shots') || !!shotsArg;
let shotsDir = '';
const failures: string[] = [];

function check(ok: boolean, label: string, detail = ''): void {
  console.log(ok ? `PASS  ${label}` : `FAIL  ${label}${detail ? `: ${detail}` : ''}`);
  if (!ok) failures.push(`${label}${detail ? `: ${detail}` : ''}`);
}

const { server, base, mock } = startUiMock();
console.log(`Mock printer server: ${base}`);

let child: ChildProcess | null = null;
let userData = '';
let cdp: Awaited<ReturnType<typeof connectCdp>> | null = null;
const consoleErrors: string[] = [];

const onCdpEvent: CdpEvent = (method, params) => {
  if (method === 'Runtime.exceptionThrown') {
    consoleErrors.push(params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text ?? 'exception');
  } else if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
    consoleErrors.push((params.args ?? []).map((a: any) => a.value ?? a.description ?? '').join(' '));
  } else if (method === 'Log.entryAdded' && params.entry?.level === 'error') {
    consoleErrors.push(params.entry.text ?? 'log error');
  } else if (method === 'Network.loadingFailed' && params.type === 'Image') {
    consoleErrors.push(
      `image failed: ${params.errorText} blocked=${params.blockedReason ?? ''} cors=${params.corsErrorStatus?.corsError ?? ''}`,
    );
  }
};

async function shot(name: string): Promise<void> {
  const client = cdp;
  if (!client) return;
  const capture = async (params: Record<string, unknown>) => {
    const res = await Promise.race([
      client.send('Page.captureScreenshot', params),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('screenshot timeout')), 8000)),
    ]);
    return res as { data: string };
  };
  try {
    let res: { data: string };
    try {
      res = await capture({ format: 'png' });
    } catch {
      console.log(`WARN  default screenshot timed out for ${name}; trying fromSurface=false`);
      res = await capture({ format: 'png', fromSurface: false });
    }
    await fs.writeFile(path.join(shotsDir, name), Buffer.from(res.data, 'base64'));
  } catch (err) {
    console.log(`WARN  Could not save screenshot ${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function resizeWindow(width: number | null, height = 700): Promise<void> {
  if (!cdp) return;
  try {
    if (width === null) await cdp.send('Emulation.clearDeviceMetricsOverride');
    else await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(500);
  } catch (err) {
    console.log(`WARN  Could not resize viewport: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function sameLine(row: any): boolean {
  const center = (k: any) => (k.top + k.bottom) / 2;
  const c0 = center(row.kids[0]);
  return row.kids.every((k: any) => Math.abs(center(k) - c0) <= 4);
}

async function cleanup(): Promise<void> {
  try {
    if (cdp) {
      await cdp
        .evaluate(`(() => { try { window.api?.setDirty?.(false); } catch {} window.__store?.setState({ dirty: false }); })()`)
        .catch(() => {});
    }
    await sleep(150);
  } catch {
    // Best-effort cleanup.
  }
  cdp?.close();
  cdp = null;
  const proc = child;
  child = null;
  await stopElectron(proc);
  try {
    server.stop(true);
  } catch {
    // The mock server may already be stopped.
  }
  if (userData) {
    const dir = userData;
    userData = '';
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  if (shotsDir) {
    if (failures.length === 0 && !keepShots) {
      const dir = shotsDir;
      shotsDir = '';
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    } else {
      console.log(`Screenshots kept: ${shotsDir}`);
    }
  }
}

process.once('SIGINT', () => {
  void cleanup().finally(() => process.exit(130));
});

const HELPERS = `(() => {
  window.__t = {
    setValue(el, value) {
      const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, String(value));
      el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
      return el.value;
    },
    buttons(root = document) { return [...root.querySelectorAll('button')]; },
    button(match, root = document) {
      const exact = this.buttons(root).find((b) => b.textContent.trim() === match);
      if (exact) return exact;
      return this.buttons(root).find((b) => b.textContent.includes(match)) || null;
    },
    click(match, root = document) {
      const b = this.button(match, root);
      if (!b) throw new Error('Button not found: ' + match);
      b.scrollIntoView({ block: 'center' });
      b.click();
      return { text: b.textContent.trim(), disabled: b.disabled };
    },
    section(title) {
      if (title === 'Controls') {
        const d = document.querySelector('.farm-card.active details.controls');
        if (d) d.open = true;
        return d;
      }
      return [...document.querySelectorAll('.print-section')].find((s) => (s.querySelector('.print-section-title')?.textContent || '').trim().startsWith(title)) || null;
    },
    field(label) {
      return [...document.querySelectorAll('.print-form .field')].find((f) => (f.querySelector('.field-label')?.textContent || '').trim().startsWith(label)) || null;
    },
    fill(label, value) {
      const f = this.field(label);
      if (!f) throw new Error('Field not found: ' + label);
      const input = f.querySelector('input, select, textarea');
      if (!input) throw new Error('Input not found: ' + label);
      return this.setValue(input, value);
    },
    rows(title) {
      const s = this.section(title);
      if (!s) return [];
      return [...s.querySelectorAll('.history-row')].map((r) => {
        const rr = r.getBoundingClientRect();
        return {
          h: Math.round(rr.height),
          top: Math.round(rr.top),
          bottom: Math.round(rr.bottom),
          clientW: r.clientWidth,
          scrollW: r.scrollWidth,
          kids: [...r.children].map((c) => {
            const cr = c.getBoundingClientRect();
            return {
              tag: c.tagName,
              text: (c.textContent || '').trim().slice(0, 42),
              left: Math.round(cr.left),
              right: Math.round(cr.right),
              top: Math.round(cr.top),
              bottom: Math.round(cr.bottom),
              w: Math.round(cr.width),
              h: Math.round(cr.height),
            };
          }),
        };
      });
    },
    modal() {
      const m = document.querySelector('.modal-card');
      if (!m) return null;
      const r = m.getBoundingClientRect();
      const body = m.querySelector('.modal-body');
      const br = body ? body.getBoundingClientRect() : null;
      return {
        left: Math.round(r.left),
        right: Math.round(r.right),
        top: Math.round(r.top),
        bottom: Math.round(r.bottom),
        w: Math.round(r.width),
        h: Math.round(r.height),
        vw: window.innerWidth,
        vh: window.innerHeight,
        bodyClientW: body ? body.clientWidth : 0,
        bodyScrollW: body ? body.scrollWidth : 0,
        bodyClientH: body ? body.clientHeight : 0,
        bodyScrollH: body ? body.scrollHeight : 0,
        bodyBottom: br ? Math.round(br.bottom) : 0,
      };
    },
    controls() {
      return [...document.querySelectorAll('.farm-card.active .printer-controls button')].map((b) => ({
        text: b.textContent.trim(),
        disabled: b.disabled,
        title: b.title || '',
      }));
    },
    controlOverflow() {
      const el = document.querySelector('.farm-card.active .printer-controls');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const bad = [...el.querySelectorAll('button,input,select')].filter((c) => {
        const cr = c.getBoundingClientRect();
        return cr.right > r.right + 1 || cr.left < r.left - 1;
      }).map((c) => ({ text: (c.textContent || c.value || '').trim(), tag: c.tagName, right: Math.round(c.getBoundingClientRect().right) }));
      return { clientW: el.clientWidth, scrollW: el.scrollWidth, right: Math.round(r.right), bad };
    },
    imgs() {
      return [...document.querySelectorAll('img.webcam-shot')].map((i) => {
        const r = i.getBoundingClientRect();
        return {
          alt: i.alt,
          src: i.getAttribute('src'),
          complete: i.complete,
          naturalW: i.naturalWidth,
          naturalH: i.naturalHeight,
          w: Math.round(r.width),
          h: Math.round(r.height),
          top: Math.round(r.top),
          bottom: Math.round(r.bottom),
          visible: r.width > 0 && r.height > 0,
        };
      });
    },
    scrollTo(title) {
      const s = typeof title === 'string' ? this.section(title) : null;
      const target = s || document.querySelector(title);
      if (!target) throw new Error('Scroll target not found: ' + title);
      target.scrollIntoView({ block: 'start' });
      return true;
    },
  };
  window.__asked = [];
  window.__store.subscribe((s) => { if (!s.question || window.__asked.at(-1) === s.question) return; window.__asked.push(s.question); setTimeout(() => s.question.answer(!window.__sayNo), 0); });
  return true;
})()`;

/** Which section of the Print or Farm window holds the things an expression looks for. */
const SECTION_OF: [RegExp, string][] = [
  [
    /(section|rows|scrollTo)\('(Status|Job|Webcam)|Add to queue|Use filament|\.imgs\(\)|querySelector(All)?\('\.chips|aria-label="Print"\] \.modal-head/,
    'Print',
  ],
  [/(section|scrollTo)\('Controls|__t\.control|Set nozzle/, 'Printers'],
  [/(section|rows|scrollTo)\('Filament spools|Add spool/, 'Spools'],
  [/(section|rows|scrollTo)\('History/, 'History'],
  [/farm-card|Refresh all/, 'Printers'],
  [/(section|rows|scrollTo)\('Queue|Add current plate|Clear queue/, 'Queue'],
  [/(section|rows|scrollTo)\('G-code library/, 'G-code library'],
  [/(section|scrollTo)\('Phone (view|alerts)|phone-panel|Send a test alert/, 'Phone'],
];

/** Open the right section first, as a person would, then run the expression. */
function inSections(run: <T>(expr: string) => Promise<T>): <T>(expr: string) => Promise<T> {
  return async (expr) => {
    const names = expr === HELPERS ? [] : SECTION_OF.filter(([look]) => look.test(expr)).map(([, name]) => name);
    if (names.length) {
      const wanted = names.includes('Print') ? 'Print' : 'Print farm';
      const other = await run<boolean>(`(() => {
        const open = document.querySelector('[role="dialog"][aria-label="Print"], [role="dialog"][aria-label="Print farm"]');
        if (!open || open.getAttribute('aria-label') === '${wanted}') return false;
        open.querySelector('.modal-head > .icon-btn').click();
        setTimeout(() => window.__t.click('${wanted === 'Print' ? 'Print…' : 'Farm…'}', document.querySelector('.topbar')), 40);
        return true;
      })()`);
      if (other) await sleep(250);
      const moved = await run<boolean>(`(() => {
        const tab = [...document.querySelectorAll('.modal-tab')].find((t) => ${JSON.stringify(names)}.some((n) => t.textContent.startsWith(n)));
        if (!tab || tab.getAttribute('aria-selected') === 'true') return false;
        tab.click();
        return true;
      })()`);
      if (moved) await sleep(120);
    }
    return run(expr);
  };
}

async function waitForUi(evaluate: <T>(expr: string) => Promise<T>): Promise<void> {
  const ok = await poll(() => evaluate<boolean>(`typeof window.__store === 'function' && !!document.querySelector('.topbar')`), 20000);
  if (!ok) throw new Error('The app UI did not load.');
  await evaluate(HELPERS);
  await evaluate(`(() => {
    window.__keychainNotice = '';
    window.__store.subscribe((s) => {
      const n = s.notice;
      if (n && n.kind === 'error' && /keychain/i.test(n.text || '')) window.__keychainNotice = n.text;
    });
    return true;
  })()`);
}

/** Every panel opens without a fault, and a slicer setting keeps the number as typed. */
async function checkPanels(evaluate: <T>(expr: string) => Promise<T>): Promise<void> {
  const failed = await evaluate<string[]>(`(async () => {
    const bad = [];
    const wait = () => new Promise((r) => setTimeout(r, 60));
    const look = (name) => {
      if (!document.querySelector('.topbar')) throw new Error('The window went blank at ' + name);
      if (document.querySelector('.part-failed')) bad.push(name);
    };
    const tiles = [...document.querySelectorAll('.menu-group-grid .tool-tile')];
    for (const tile of tiles) {
      if (tile.getAttribute('aria-pressed') !== 'true') tile.click();
      await wait();
      const count = document.querySelectorAll('.menu-sub-btn').length;
      for (let i = 0; i < count; i++) {
        const item = document.querySelectorAll('.menu-sub-btn')[i];
        const name = tile.textContent + ' > ' + item.textContent;
        item.click();
        await wait();
        look(name);
      }
    }
    document.querySelector('.details-btn').click();
    await wait();
    look('Settings > Printer and engine');
    document.querySelector('.details-btn').click();
    for (const tile of [...document.querySelectorAll('.right-group-grid .tool-tile')]) {
      tile.click();
      await wait();
      look('Settings > ' + tile.textContent);
    }
    tiles[0].click();
    await wait();
    return bad;
  })()`);
  check(failed.length === 0, 'every menu item and settings group opens', failed.join(', '));

  // One key at a time, as a person types it.
  const typed = await evaluate<any>(`(async () => {
    const wait = () => new Promise((r) => setTimeout(r, 40));
    const store = window.__store;
    const before = store.getState().settings;
    const type = async (group, label, text) => {
      const tile = group && [...document.querySelectorAll('.right-group-grid .tool-tile')].find((t) => t.textContent.trim() === group);
      if (tile && tile.getAttribute('aria-pressed') !== 'true') tile.click();
      await wait();
      const field = [...document.querySelectorAll('.right-group .field')].find((f) => f.querySelector('.field-label')?.textContent === label);
      const box = field.querySelector('input');
      box.focus();
      window.__t.setValue(box, '');
      await wait();
      for (let i = 1; i <= text.length; i++) {
        // A number box reports a half-typed "0." as empty; the letters stay in the box.
        if (text[i - 1] !== '.') window.__t.setValue(box, text.slice(0, i));
        await wait();
      }
      // A window in the background sends no blur event by itself.
      box.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      await wait();
      return box.value;
    };
    store.getState().setSettings({ ironing: true });
    const shown = [await type('', 'Layer height', '0.2'), await type('Quality', 'Ironing speed', '15'), await type('Quality', 'Ironing speed', '2')];
    const now = store.getState().settings;
    const saved = [now.layerHeight, now.ironingSpeed];
    store.getState().setSettings({ layerHeight: before.layerHeight, ironingSpeed: before.ironingSpeed, ironing: before.ironing });
    return { shown, saved };
  })()`);
  check(
    JSON.stringify(typed) === JSON.stringify({ shown: ['0.2', '15', '5'], saved: [0.2, 5] }),
    'a typed setting is saved as typed, and the limit counts at the end',
    JSON.stringify(typed),
  );
}

/** The settings panel: common settings always in view, changed marks, and every OrcaSlicer setting on demand. */
async function checkSettings(evaluate: <T>(expr: string) => Promise<T>): Promise<void> {
  const out = await evaluate<any>(`(async () => {
    const st = () => window.__store.getState();
    const wait = (ms = 80) => new Promise((r) => setTimeout(r, ms));
    const panel = document.querySelector('.settings-panel');
    const labels = () => [...panel.querySelectorAll('.field-label')].filter((f) => f.offsetParent).map((f) => f.textContent);
    for (const t of panel.querySelectorAll('.tool-tile[aria-pressed="true"]')) t.click();
    await wait();
    const out = { common: labels(), tiles: panel.querySelectorAll('.tool-tile').length };
    const before = st().settings;
    st().setSettings({ layerHeight: before.layerHeight + 0.04 });
    await wait();
    out.marked = [...panel.querySelectorAll('.reset-btn')].map((b) => b.getAttribute('aria-label'));
    [...panel.querySelectorAll('.reset-btn')].find((b) => b.getAttribute('aria-label') === 'Reset Layer height')?.click();
    await wait();
    out.back = st().settings.layerHeight === before.layerHeight;
    panel.querySelector('.info-btn').click();
    await wait();
    out.help = panel.querySelector('.field-help')?.textContent.length > 20;
    panel.querySelector('.info-btn').click();
    st().setSettings({ printerType: 'resin' });
    await wait();
    out.resin = { tiles: panel.querySelectorAll('.tool-tile').length, fields: labels() };
    st().setSettings(before);
    st().setSettings({ engine: 'orca' });
    st().setOrcaExtra('wall_direction', 'cw');
    await wait();
    [...panel.querySelectorAll('.tool-tile')].find((t) => t.textContent.trim() === 'Strength')?.click();
    await wait();
    out.extra = labels().includes('Wall direction');
    window.__store.setState({ orcaSettings: { detect_thin_wall: '0', infill_anchor: '400%', skirt_height: '1' }, showAllSettings: true });
    await wait();
    out.all = labels().includes('Detect thin wall') && !labels().includes('Skirt height');
    return out;
  })()`);
  await shot('00a-settings.png');
  await evaluate(`(async () => {
    const st = () => window.__store.getState();
    const panel = document.querySelector('.settings-panel');
    const wait = (ms = 80) => new Promise((r) => setTimeout(r, ms));
    st().undo();
    window.__store.setState({ orcaSettings: null, showAllSettings: false });
    st().setSettings({ engine: 'builtin', orcaExtra: {} });
    [...panel.querySelectorAll('.tool-tile')].find((t) => t.textContent.trim() === 'Strength')?.click();
    await wait();
  })()`);
  check(
    ['Layer height', 'Infill density', 'Supports', 'Adhesion', 'Printer', 'Material'].every((l) => out.common.includes(l)) &&
      out.tiles === 6,
    'the common settings show without opening a group',
    JSON.stringify(out.common),
  );
  check(out.marked.includes('Reset Layer height') && out.back && out.help, 'a changed setting is marked and can be reset, and help opens');
  check(
    out.resin.tiles === 0 && out.resin.fields.includes('Exposure') && !out.resin.fields.includes('Infill density'),
    'a resin printer shows only resin settings',
    JSON.stringify(out.resin),
  );
  check(out.extra && out.all, 'a changed OrcaSlicer setting stays in view, and all of them show on demand');
}

/** What makes everyday use quick: dropped files, settings search, keys, both color themes, and nothing over the model. */
async function checkEverydayUse(evaluate: <T>(expr: string) => Promise<T>): Promise<void> {
  const dropped = await evaluate<any>(`(async () => {
    const st = () => window.__store.getState();
    st().addShape('box');
    const before = st().objects.length;
    const v = [[0,0,0],[20,0,0],[0,20,0],[0,0,20]];
    const obj = v.map((p) => 'v ' + p.join(' ')).join('\\n') + '\\nf 1 3 2\\nf 1 2 4\\nf 1 4 3\\nf 2 3 4\\n';
    const send = (type, files) => {
      const dt = new DataTransfer();
      for (const f of files) dt.items.add(f);
      document.querySelector('.panel.right').dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
    };
    const files = [new File([obj], 'dropped.obj'), new File(['hello'], 'notes.txt')];
    send('dragenter', files);
    await new Promise((r) => setTimeout(r, 60));
    const veil = !!document.querySelector('.drop-veil');
    send('drop', files);
    for (let i = 0; i < 60 && st().objects.length === before; i++) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 100));
    const out = { veil, veilGone: !document.querySelector('.drop-veil'), added: st().objects.length - before, name: st().objects.at(-1).name, notice: st().notice?.text || '' };
    return out;
  })()`);
  check(
    dropped.veil && dropped.veilGone && dropped.added === 1 && /notes\.txt/.test(dropped.notice),
    'files dropped on a side panel are imported, and other files are named',
    JSON.stringify(dropped),
  );
  const notice = await evaluate<any>(`(() => {
    const bar = document.querySelector('.statusbar.notice').getBoundingClientRect();
    const stage = document.querySelector('.stage').getBoundingClientRect();
    return { barTop: bar.top, stageBottom: stage.bottom, role: document.querySelector('.statusbar.notice').getAttribute('role') };
  })()`);
  check(notice.barTop >= notice.stageBottom - 1 && notice.role === 'alert', 'a notice does not cover the view', JSON.stringify(notice));
  await shot('00b-notice.png');

  const reach = await evaluate<any>(`(async () => {
    const st = window.__store.getState;
    const said = () => document.querySelector('.stage [role="status"]')?.textContent ?? '';
    const quiet = said();
    window.__store.setState({ busy: true, busyText: 'Slicing plate 1' });
    await new Promise((r) => setTimeout(r, 100));
    const busy = said();
    window.__store.setState({ busy: false, busyText: '' });
    await new Promise((r) => setTimeout(r, 100));
    const btn = [...document.querySelectorAll('.info-btn')].find((b) => b.offsetParent);
    btn.scrollIntoView({ block: 'center' });
    const r = btn.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const hits = [[-11, 0], [11, 0], [0, -11], [0, 11]].map(([dx, dy]) => document.elementFromPoint(x + dx, y + dy) === btn);
    const labels = [...document.querySelectorAll('label')].filter((l) => l.offsetParent && l.querySelector(':scope > input[type="checkbox"]'));
    const small = labels.map((l) => Math.round(l.getBoundingClientRect().height)).filter((h) => h < 24);
    return { quiet, busy, hits, labels: labels.length, small, view: document.querySelector('.viewport').getAttribute('aria-label'), heading: document.querySelector('h1')?.textContent?.trim() || '' };
  })()`);
  check(reach.quiet === '' && reach.busy === 'Slicing plate 1', 'a screen reader hears the progress', JSON.stringify(reach));
  check(reach.heading === 'MeshSlice Studio', 'the page has a main heading', reach.heading);
  check(!!reach.view, 'the 3D view has a name', reach.view);
  check(reach.hits.every(Boolean) && reach.small.length === 0, 'info buttons and checkboxes can be hit in 24 px', JSON.stringify(reach));

  await cdp?.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await cdp?.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  const rings = await evaluate<any[]>(`(() => {
    const fixture = document.createElement('div');
    fixture.id = '__focus-fixture';
    fixture.style.cssText = 'position:fixed;left:-9999px;top:0;width:320px;';
    fixture.innerHTML = [
      '<select class="combine-select"><option>One</option></select>',
      '<input class="printer-search" />',
      '<textarea class="code-area"></textarea>',
      '<div class="field"><input type="text" /><select><option>One</option></select></div>',
      '<div class="tf-axis"><input type="number" /></div>',
      '<div class="inline-op"><input type="number" /></div>',
      '<div class="print-form"><input type="password" /></div>',
    ].join('');
    document.body.appendChild(fixture);
    const items = [
      ['.combine-select', '.combine-select'],
      ['.printer-search', '.printer-search'],
      ['.code-area', '.code-area'],
      ['.field input', '.field input'],
      ['.field select', '.field select'],
      ['.tf-axis input', '.tf-axis input'],
      ['.inline-op input[type="number"]', '.inline-op input[type="number"]'],
      ['.print-form input[type="password"]', '.print-form input[type="password"]'],
    ];
    const out = items.map(([selector, query]) => {
      const el = fixture.querySelector(query);
      el.focus();
      const style = getComputedStyle(el);
      return {
        selector,
        focused: document.activeElement === el,
        visible: el.matches(':focus-visible'),
        outlineStyle: style.outlineStyle,
        outlineWidth: parseFloat(style.outlineWidth),
      };
    });
    fixture.remove();
    return out;
  })()`);
  check(
    rings.every((r) => r.focused && r.visible && r.outlineStyle !== 'none' && r.outlineWidth >= 2),
    'form controls show a 2 px keyboard focus ring',
    JSON.stringify(rings),
  );

  await cdp?.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  const motion = await evaluate<{ selector: string; transition: number; animation: number }[]>(`(() => {
    const fixture = document.createElement('div');
    fixture.id = '__motion-fixture';
    fixture.style.cssText = 'position:fixed;left:-9999px;top:0;';
    fixture.innerHTML = '<button class="btn">Button</button><span class="spinner"></span>';
    document.body.appendChild(fixture);
    const time = (value) => Math.max(...value.split(',').map((part) => {
      const s = part.trim();
      const n = parseFloat(s);
      return s.endsWith('ms') ? n / 1000 : n;
    }));
    const out = [...fixture.querySelectorAll('.btn, .spinner')].map((el) => {
      const style = getComputedStyle(el);
      return { selector: el.className, transition: time(style.transitionDuration), animation: time(style.animationDuration) };
    });
    fixture.remove();
    return out;
  })()`);
  await cdp?.send('Emulation.setEmulatedMedia', { features: [] });
  check(
    motion.length === 2 && motion.every((m) => m.transition <= 0.001 && m.animation <= 0.001),
    'reduced motion turns off button and spinner animation',
    JSON.stringify(motion),
  );

  // The view is made in a React effect after the first paint, and a slow computer paints late.
  await poll(() => evaluate<boolean>(`!!(window.__viewport && window.__viewport())`), 30000);
  const noGl = await evaluate<{ failed: boolean; text: string }>(`(() => {
    const el = document.querySelector('.viewport-failed');
    return { failed: !!el, text: el?.textContent?.trim() ?? '' };
  })()`);
  if (noGl.failed) check(noGl.text.includes('cannot show the 3D view'), 'the failed 3D view explains the problem', noGl.text);
  if (!noGl.failed) {
    const viewKeys = await evaluate<any>(`(async () => {
    const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
    const vp = document.querySelector('.viewport');
    const label = vp.getAttribute('aria-label') || '';
    vp.focus();
    const focused = document.activeElement === vp;
    const view = window.__viewport && window.__viewport();
    if (!view) return { focused, label, ready: false };
    const round = (p) => p.map((n) => Math.round(n * 1000) / 1000);
    const pose = () => { const p = view.viewPose(); return { position: round(p.position), target: round(p.target), distance: p.distance }; };
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const press = async (key, more = {}) => {
      const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more });
      vp.dispatchEvent(ev);
      await wait();
      return ev.defaultPrevented;
    };
    view.resetView();
    await wait(100);
    const home = pose();
    const turnKey = await press('ArrowRight');
    const turned = pose();
    const tiltKey = await press('ArrowUp');
    const tilted = pose();
    const panKey = await press('ArrowRight', { shiftKey: true });
    const panned = pose();
    const inKey = await press('+');
    const closer = pose();
    const outKey = await press('-');
    const farther = pose();
    await press('Home');
    const back = pose();
    return {
      focused, label, ready: true,
      keysHandled: turnKey && tiltKey && panKey && inKey && outKey,
      turned: !same(turned.position, home.position) && same(turned.target, home.target) && Math.abs(turned.distance - home.distance) < 0.05,
      turnedRight: turned.position[0] > home.position[0],
      tilted: !same(tilted.position, turned.position) && same(tilted.target, turned.target),
      lifted: tilted.position[2] > turned.position[2],
      panned: !same(panned.position, tilted.position) && !same(panned.target, tilted.target) && Math.abs(panned.distance - tilted.distance) < 0.05,
      zoomedIn: closer.distance < panned.distance - 0.01 && same(closer.target, panned.target),
      zoomedOut: farther.distance > closer.distance + 0.01 && same(farther.target, closer.target),
      home: same(back.position, home.position) && same(back.target, home.target),
    };
  })()`);
    check(
      viewKeys.focused && viewKeys.ready === true && /arrow/i.test(viewKeys.label) && /zoom/i.test(viewKeys.label),
      'the 3D view takes the keyboard and says which keys it uses',
      JSON.stringify(viewKeys),
    );
    check(
      viewKeys.keysHandled &&
        viewKeys.turned &&
        viewKeys.turnedRight &&
        viewKeys.tilted &&
        viewKeys.lifted &&
        viewKeys.panned &&
        viewKeys.zoomedIn &&
        viewKeys.zoomedOut &&
        viewKeys.home,
      'arrow keys turn and move the view, plus and minus zoom it, and Home resets it',
      JSON.stringify(viewKeys),
    );

    const hiddenView = await evaluate<any>(`(() => {
    const view = window.__viewport && window.__viewport();
    if (!view) return { ready: false };
    const wasDrawing = view.loopRunning();
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    const paused = !view.loopRunning();
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
    const resumed = view.loopRunning();
    return { ready: true, wasDrawing, paused, resumed };
  })()`);
    check(
      hiddenView.ready && hiddenView.wasDrawing && hiddenView.paused && hiddenView.resumed,
      'the 3D view rests while the window is hidden',
      JSON.stringify(hiddenView),
    );
  } else {
    console.log('SKIP  3D view interaction checks: no usable WebGL on this computer');
  }

  const search = await evaluate<any>(`(async () => {
    window.__store.getState().setNotice(null);
    const box = document.querySelector('.settings-search');
    const wait = () => new Promise((r) => setTimeout(r, 80));
    const found = async (text) => {
      window.__t.setValue(box, text);
      await wait();
      return [...document.querySelectorAll('.settings-panel .field')].filter((f) => f.offsetParent).map((f) => f.querySelector('.field-label')?.textContent || f.textContent.trim());
    };
    const out = { temperature: await found('temperature'), scarf: await found('scarf length'), none: await found('zzz') };
    out.noneText = [...document.querySelectorAll('.settings-none')].some((p) => p.offsetParent);
    await found('fan');
    return out;
  })()`);
  check(
    ['Nozzle temperature', 'Bed temperature'].every((l) => search.temperature.includes(l)) &&
      JSON.stringify(search.scarf) === '["Scarf seam"]' &&
      search.none.length === 0 &&
      search.noneText,
    'settings search finds settings by name',
    JSON.stringify(search),
  );
  await shot('00c-settings-search.png');

  const keys = await evaluate<any>(`(async () => {
    const st = () => window.__store.getState();
    const wait = (ms = 80) => new Promise((r) => setTimeout(r, ms));
    window.__t.setValue(document.querySelector('.settings-search'), '');
    document.activeElement?.blur();
    const press = async (key, more = {}) => { (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more })); await wait(); };
    const out = {};
    await press('r'); out.rotate = st().gizmoMode;
    await press('s'); out.scale = st().gizmoMode;
    await press('m'); out.move = st().gizmoMode;
    await press('a', { ctrlKey: true }); out.all = st().selectedIds.length === st().objects.length;
    await press('?');
    const list = document.querySelector('[role="dialog"][aria-label="Keyboard shortcuts"]');
    out.list = !!list && list.querySelectorAll('kbd').length;
    out.focusInside = !!list && list.contains(document.activeElement);
    await press('r'); out.quietBehindWindow = st().gizmoMode === 'translate';
    await press('Escape'); out.closed = !document.querySelector('.modal-overlay');
    await press('Enter', { ctrlKey: true });
    for (let i = 0; i < 100 && (st().busy || !st().gcode); i++) await wait(100);
    out.sliced = !!st().gcode && st().mode;
    await wait(200);
    const view = document.querySelector('.viewport').getBoundingClientRect();
    const panel = document.querySelector('.preview-panel').getBoundingClientRect();
    out.previewBeside = view.right <= panel.left + 1 && view.width > 300;
    await press('p'); out.back = st().mode;
    return out;
  })()`);
  check(
    keys.rotate === 'rotate' && keys.scale === 'scale' && keys.move === 'translate' && keys.all && keys.list > 15 && keys.focusInside,
    'keys pick Move, Rotate and Scale, select all, and open the list of keys',
    JSON.stringify(keys),
  );
  check(keys.quietBehindWindow && keys.closed, 'keys stay quiet behind a window, and Escape closes it', JSON.stringify(keys));
  check(
    keys.sliced === 'preview' && keys.back === 'model',
    'a key slices the plate, and another goes back to the model',
    JSON.stringify(keys),
  );
  check(keys.previewBeside, 'the preview panel is beside the view, not over it', JSON.stringify(keys));

  const plates = await evaluate<any>(`(async () => {
    const st = () => window.__store.getState();
    const wait = (ms = 80) => new Promise((r) => setTimeout(r, ms));
    st().addPlate(); st().addShape('cylinder');
    st().addPlate(); st().addShape('box');
    await wait();
    window.__t.click('Slice all plates');
    for (let i = 0; i < 100 && (i < 2 || st().busy); i++) await wait(100);
    const rows = [...document.querySelectorAll('.plate-list li')].map((r) => r.textContent);
    const out = { rows, notice: st().notice?.text };
    st().switchPlate(st().otherPlates.find((p) => p.name === 'Plate 1').id);
    for (const p of st().otherPlates) st().deletePlate(p.id);
    st().setNotice(null);
    return out;
  })()`);
  check(
    plates.rows.length === 3 && plates.rows.every((r: string) => / g$/.test(r)) && /^Sliced 3 of 3/.test(plates.notice),
    'one click slices three plates',
    JSON.stringify(plates),
  );

  const picture = await evaluate<any>(`(async () => {
    const st = () => window.__store.getState();
    const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    canvas.getContext('2d').fillRect(0, 0, 320, 180);
    const saved = await st().savePrintOutcome({ printerName: 'Shop', fileName: 'thin.gcode', state: 'failed', failureHeight: 12, failureLayer: 60,
      totalLayers: 150, gcode: 'G28', settings: st().settings, spoolId: '', webcamFrame: canvas.toDataURL('image/jpeg'), obicoAlert: false, notes: '' });
    window.__t.click('Checks', document.querySelector('.topbar'));
    await wait();
    [...document.querySelectorAll('.review-panel .modal-tab')].pop().click();
    await wait(400);
    const box = document.querySelector('.picture-problem');
    const buttons = [...box.querySelectorAll('button')].map((b) => b.textContent);
    const pick = box.querySelector('select');
    pick.value = 'thin';
    pick.dispatchEvent(new Event('change', { bubbles: true }));
    await wait();
    const fixes = [...document.querySelectorAll('.outcome-card .preflight-head strong')].map((e) => e.textContent);
    box.scrollIntoView({ block: 'center' });
    const r = box.getBoundingClientRect(), panel = document.querySelector('.review-panel').getBoundingClientRect();
    const fits = r.left >= panel.left && r.right <= panel.right + 1 && box.scrollWidth <= box.clientWidth + 1;
    return { id: saved.id, buttons, fixes, fits };
  })()`);
  await shot('05-picture-problem.png');
  await evaluate(`(async () => {
    await window.__store.getState().deletePrintOutcome('${picture.id}');
    [...document.querySelectorAll('.review-panel .modal-tab')][0].click();
    await new Promise((r) => setTimeout(r, 100));
    window.__t.click('Checks', document.querySelector('.topbar'));
  })()`);
  check(
    picture.buttons.join() === 'Download the image model (89 MB)' && picture.fixes[0] === 'Print hotter and slower' && picture.fits,
    'Fix this print follows what the picture shows',
    JSON.stringify(picture),
  );
  await evaluate(`window.__t.click('Preferences')`);
  const layout = await evaluate<any>(`(async () => {
    const st = () => window.__store.getState();
    const wait = (ms = 120) => new Promise((r) => setTimeout(r, ms));
    const out = { rows: [], titles: [] };
    for (const t of document.querySelectorAll('.menu-group-grid .tool-tile')) {
      t.click();
      await wait();
      out.rows.push(!!document.querySelector('.menu-panel .object-row')?.offsetParent);
    }
    window.__t.click('Checks', document.querySelector('.topbar'));
    await wait();
    for (const t of [...document.querySelectorAll('.review-panel .modal-tab')]) {
      t.click();
      await wait();
      out.titles.push(document.querySelector('.review-panel h3').textContent);
    }
    window.__t.click('Checks', document.querySelector('.topbar'));
    await wait();
    out.closed = !document.querySelector('.review-panel') && !!document.querySelector('.menu-panel:not(.collapsed)');
    return out;
  })()`);
  check(
    layout.rows.length === 4 && layout.rows.every(Boolean),
    'the models of the plate stay in view with every tool open',
    JSON.stringify(layout),
  );
  check(
    layout.titles.join() === 'Checks,Compare,Fix this print' && layout.closed,
    'Checks, Compare and Fix this print sit beside the view with a title',
    JSON.stringify(layout),
  );

  for (const theme of ['light', 'dark']) {
    const look = await evaluate<any>(`(async () => {
      window.__store.getState().setNotice(null);
      await new Promise((r) => setTimeout(r, 80));
      // Switch with no fade, so a slow computer cannot catch the colors half way.
      const freeze = document.createElement('style');
      freeze.textContent = '*, *::before, *::after { transition: none !important; animation: none !important; }';
      document.head.appendChild(freeze);
      const pick = document.querySelector('.theme-select');
      pick.value = '${theme}';
      pick.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < 100 && document.documentElement.dataset.theme !== '${theme}'; i++) await new Promise((r) => requestAnimationFrame(r));
      await new Promise((r) => setTimeout(r, 80));
      const rgb = (c) => (c.match(/[\\d.]+/g) || []).map(Number);
      const lum = ([r, g, b]) => [r, g, b].map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
      const back = (el) => {
        // Lay the half-clear colors over the first solid one.
        const layers = [];
        for (let e = el; e; e = e.parentElement) {
          const c = rgb(getComputedStyle(e).backgroundColor);
          if (getComputedStyle(e).backgroundImage !== 'none' && !e.matches('select')) return null;
          if (c.length < 3 || c[3] === 0) continue;
          layers.push(c);
          if (c.length === 3 || c[3] === 1) break;
        }
        return layers.reverse().reduce((under, c) => { const a = c[3] ?? 1; return [0, 1, 2].map((i) => c[i] * a + under[i] * (1 - a)); }, [0, 0, 0]);
      };
      const small = [], faint = [];
      for (const el of document.querySelectorAll('.app *')) {
        const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
        if (!own || !el.offsetParent || el.closest('option')) continue;
        const style = getComputedStyle(el);
        const name = (el.className || el.tagName) + ': ' + el.textContent.trim().slice(0, 24);
        if (parseFloat(style.fontSize) < 12) small.push(name);
        const under = back(el);
        if (!under || el.closest(':disabled') || style.webkitTextFillColor === 'rgba(0, 0, 0, 0)' || style.color === 'rgba(0, 0, 0, 0)') continue;
        const a = lum(rgb(style.color)), b = lum(under);
        const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        if (ratio < 4.5) faint.push(name + ' ' + ratio.toFixed(1));
      }
      freeze.remove();
      return { set: document.documentElement.dataset.theme, small, faint };
    })()`);
    check(look.set === theme && look.small.length === 0, `${theme} theme: no text under 12 px`, JSON.stringify(look.small.slice(0, 8)));
    check(look.faint.length === 0, `${theme} theme: text stands out from its background`, JSON.stringify(look.faint.slice(0, 8)));
    await evaluate(
      `document.querySelector('[role="dialog"][aria-label="Preferences"]').style.visibility = 'hidden'; document.querySelector('.modal-overlay').style.background = 'none'`,
    );
    await shot(`00d-theme-${theme}.png`);
  }
  await evaluate(`document.querySelector('[role="dialog"][aria-label="Preferences"] .modal-head .icon-btn').click()`);
  await evaluate(`(() => { const st = window.__store.getState(); st.removeMany(st.objects.map((o) => o.id)); })()`);
}

async function run(): Promise<void> {
  buildFirst(root);

  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-ui-'));
  if (shotsArg) {
    shotsDir = path.resolve(root, shotsArg);
    await fs.mkdir(shotsDir, { recursive: true });
  } else {
    shotsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-ui-shots-'));
  }
  const port = await freePort();
  const electronPath = await appProgram();
  console.log('Starting the app...');
  child = spawn(electronPath, electronArgs(port, userData), {
    cwd: root,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderrTail = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString()).slice(-5000);
  });
  const exitedEarly = new Promise<never>((_, reject) => {
    child?.once('close', (code) => reject(new Error(`App closed during startup (${code}).\n${stderrTail}`)));
  });
  void exitedEarly.catch(() => {});

  cdp = await Promise.race([connectCdp(port, 30000, onCdpEvent), exitedEarly]);
  const evaluate = inSections(cdp.evaluate);
  await waitForUi(evaluate);
  // Guard: the app must use the temporary data folder, not the real user data.
  const isolated = await fs.stat(path.join(userData, 'Local Storage')).then(
    () => true,
    () => false,
  );
  if (!isolated) throw new Error('The app did not use the temporary data folder.');
  console.log(`Window: ${await evaluate<string>('`${window.innerWidth}x${window.innerHeight}`')}`);

  // 0. The first start offers the slicer setup. The checks below use the built-in slicer: it needs no download.
  const setupOpen = await poll(() => evaluate<boolean>(`!!document.querySelector('[role="dialog"][aria-label="Set up slicing"]')`), 4000);
  check(!!setupOpen, 'first start opens the slicer setup');
  const setupModal = await evaluate<any>(`window.__t.modal()`);
  check(
    !!setupModal && setupModal.bodyScrollW <= setupModal.bodyClientW + 1 && setupModal.bottom <= setupModal.vh,
    'slicer setup fits the window',
    JSON.stringify(setupModal),
  );
  await shot('00-slicer-setup.png');
  await evaluate(`window.__t.click('Use the built-in slicer')`);
  await sleep(150);
  const afterSetup = await evaluate<{ open: boolean; engine: string; dirty: boolean }>(
    `({ open: !!document.querySelector('[aria-label="Set up slicing"]'), engine: window.__store.getState().settings.engine, dirty: window.__store.getState().dirty })`,
  );
  check(
    !afterSetup.open && afterSetup.engine === 'builtin' && !afterSetup.dirty,
    'the setup closes and keeps the choice, without unsaved changes',
    JSON.stringify(afterSetup),
  );

  // Below 1200 px only one side panel is open, so these checks need a wider window than some CI computers have.
  await resizeWindow(1440, 900);
  await checkPanels(evaluate);
  await checkSettings(evaluate);
  await checkEverydayUse(evaluate);
  await resizeWindow(null);

  // 1. Slice a default box.
  const sliced = await evaluate<{ gcodeLen: number; error: string | null }>(`(async () => {
    const st = window.__store.getState();
    // Jobs for any idle printer need to know which printer they were sliced for.
    st.setSettings({ printerName: 'UI Check Printer' });
    st.addShape('box');
    await window.__store.getState().sliceNow();
    const s = window.__store.getState();
    return { gcodeLen: s.gcode ? s.gcode.length : 0, error: s.notice?.kind === 'error' ? s.notice.text : null };
  })()`);
  check(sliced.gcodeLen > 0, 'slice default box', `${sliced.gcodeLen} bytes`);

  // 2. Open Print dialog through the top bar.
  await evaluate(`window.__t.click('Print…')`);
  await sleep(250);
  check(await evaluate<boolean>(`!!document.querySelector('[role="dialog"][aria-label="Print"]')`), 'Print dialog opens');

  // 3. Add OctoPrint through the form, with snapshot and live stream URLs.
  await evaluate(`window.__t.click('Add printer')`);
  await sleep(120);
  await evaluate(`window.__t.fill('Name', 'Octo One')`);
  await evaluate(`window.__t.fill('Address', ${JSON.stringify(base)})`);
  await evaluate(`window.__t.fill('API key', 'octo-key')`);
  await evaluate(`window.__t.fill('Printer model', 'UI Check Printer')`);
  await evaluate(`window.__t.fill('Webcam URL', '/webcam/?action=snapshot')`);
  await evaluate(`window.__t.fill('Live stream URL', '/webcam/?action=stream')`);
  await sleep(100);
  const formOverflow = await evaluate<{ clientW: number; scrollW: number; fields: number }>(`(() => {
    const f = document.querySelector('.print-form'); const r = f.getBoundingClientRect();
    return { clientW: f.clientWidth, scrollW: f.scrollWidth, fields: document.querySelectorAll('.print-form .field').length, right: Math.round(r.right) };
  })()`);
  check(formOverflow.scrollW <= formOverflow.clientW + 1, 'printer form has no horizontal overflow', JSON.stringify(formOverflow));
  await shot('01-print-form.png');
  await evaluate(`window.__t.click('Test connection')`);
  await poll(() => evaluate<boolean>(`!!document.querySelector('.print-result.ok')`), 4000);
  const testText = await evaluate<string>(`document.querySelector('.print-result')?.textContent || ''`);
  check(testText.includes('OctoPrint'), 'Test connection uses mock printer', testText);
  await evaluate(`window.__t.click('Save', document.querySelector('.modal-card'))`);
  await poll(() => evaluate<boolean>(`window.__store.getState().printers.length === 1`), 5000);
  check(await evaluate<boolean>(`window.__store.getState().printers.length === 1`), 'OctoPrint printer saved');
  check(await evaluate<boolean>(`!!document.querySelector('[role="dialog"][aria-label="Print"]')`), 'Print dialog stays open after Save');

  // 4. Wait for live stream and snapshot in the Print dialog.
  const imgs = await poll(
    () =>
      evaluate<any[]>(`window.__t.imgs()`).then((list) =>
        list.length >= 2 && list.every((i) => i.complete && i.naturalW > 0) ? list : false,
      ),
    8000,
  );
  check(!!imgs, 'live MJPEG stream and snapshot load', JSON.stringify(await evaluate(`window.__t.imgs()`)));
  await evaluate(`window.__t.scrollTo('Webcam')`);
  await sleep(700);
  await shot('02-print-webcam-live.png');

  // 5. Add Moonraker and PrusaLink through the same form.
  await evaluate(`window.__t.click('Add printer')`);
  await sleep(100);
  await evaluate(`window.__t.fill('Name', 'Klipper One')`);
  await evaluate(`window.__t.fill('Type', 'moonraker')`);
  await evaluate(`window.__t.fill('Address', ${JSON.stringify(base)})`);
  await evaluate(`window.__t.fill('API key', 'moon-key')`);
  await evaluate(`window.__t.fill('Webcam URL', '/webcam/?action=snapshot')`);
  await evaluate(`window.__t.fill('Live stream URL', '/webcam/?action=stream')`);
  await evaluate(`window.__t.click('Save', document.querySelector('.modal-card'))`);
  await poll(() => evaluate<boolean>(`window.__store.getState().printers.length === 2`), 5000);
  await evaluate(`window.__t.click('Add printer')`);
  await sleep(100);
  await evaluate(`window.__t.fill('Name', 'Prusa Mini')`);
  await evaluate(`window.__t.fill('Type', 'prusalink')`);
  await evaluate(`window.__t.fill('Address', ${JSON.stringify(base)})`);
  await evaluate(`window.__t.fill('API key', 'pl-key')`);
  await evaluate(`window.__t.click('Save', document.querySelector('.modal-card'))`);
  await poll(() => evaluate<boolean>(`window.__store.getState().printers.length === 3`), 5000);
  const printers = await evaluate<any[]>(
    `window.__store.getState().printers.map((p) => ({ name: p.name, kind: p.kind, apiKey: p.apiKey }))`,
  );
  check(
    printers.length === 3 && printers.some((p) => p.kind === 'moonraker') && printers.some((p) => p.kind === 'prusalink'),
    'three printer kinds saved',
    JSON.stringify(printers.map((p) => `${p.name}:${p.kind}`)),
  );
  const prusaControls = await evaluate<string>(`window.__t.section('Controls')?.textContent || ''`);
  check(prusaControls.includes('PrusaLink supports status'), 'PrusaLink shows direct-control limit');
  await evaluate<boolean>(
    `[...document.querySelectorAll('.chips .chip')].find((c) => c.textContent.includes('Prusa Mini'))?.click(), true`,
  );
  await sleep(300);
  await poll(
    () => evaluate<boolean>(`window.__store.getState().printerStatuses[window.__store.getState().activePrinterId]?.stateText === 'IDLE'`),
    5000,
  );
  const prusaState = await evaluate<any>(
    `(() => { const s = window.__store.getState(); return { chip: s.printers.find((p) => p.id === s.activePrinterId)?.name, kb: Object.values(s.printerStatuses).map((x) => x.state) }; })()`,
  );
  check(prusaState.chip === 'Prusa Mini', 'printer chip switches active printer', JSON.stringify(prusaState));

  // 6. Queue two jobs for Octo One from the Print dialog.
  await evaluate(`[...document.querySelectorAll('.chips .chip')].find((c) => c.textContent.includes('Octo One')).click()`);
  await poll(
    () =>
      evaluate<boolean>(
        `(() => { const s = window.__store.getState(); return s.printers.find((p) => p.id === s.activePrinterId)?.name === 'Octo One'; })()`,
      ),
    5000,
  );
  await evaluate(`window.__t.click('Add to queue')`);
  await poll(() => evaluate<boolean>(`window.__store.getState().printQueue.length >= 1`), 5000);
  await evaluate(`window.__t.click('Add to queue')`);
  await poll(
    () =>
      evaluate<boolean>(
        `(() => { const s = window.__store.getState(); return s.printQueue.length === 2 && s.printLibrary.length === 2; })()`,
      ),
    5000,
  );
  await evaluate(`window.__t.scrollTo('Job')`);
  await shot('03-print-job-queue.png');
  const qAfter = await evaluate<any>(
    `(() => { const s = window.__store.getState(); return { queue: s.printQueue.length, lib: s.printLibrary.length, targets: s.printQueue.map((q) => q.printerId) }; })()`,
  );
  check(qAfter.queue === 2 && qAfter.lib === 2, 'Add to queue saves two queue jobs and library files', JSON.stringify(qAfter));
  // Close the Print dialog.
  await evaluate(`document.querySelector('[role="dialog"][aria-label="Print"] .modal-head .icon-btn').click()`);
  await sleep(250);
  check(await evaluate<boolean>(`document.querySelector('[role="dialog"][aria-label="Print"]') === null`), 'Print dialog closes');

  // 7. Open Farm from top bar.
  await evaluate(`window.__t.click('Farm…')`);
  await sleep(700);
  check(await evaluate<boolean>(`!!document.querySelector('[role="dialog"][aria-label="Print farm"]')`), 'Farm dialog opens');
  const farmModal = await evaluate<any>(`window.__t.modal()`);
  check(
    farmModal.left >= 0 && farmModal.right <= farmModal.vw && farmModal.top >= 0 && farmModal.bottom <= farmModal.vh,
    'Farm modal fits viewport',
    JSON.stringify(farmModal),
  );
  await shot('04-farm-default.png');
  await poll(
    () =>
      evaluate<boolean>(
        `window.__store.getState().printerStatuses[window.__store.getState().printers.find((p) => p.name === 'Octo One')?.id]?.state === 'idle'`,
      ),
    5000,
  );

  // Add a third queue job for any idle printer from Farm.
  await evaluate(`window.__t.click('Add current plate')`);
  await poll(
    () =>
      evaluate<boolean>(
        `(() => { const s = window.__store.getState(); return s.printQueue.length === 3 && s.printLibrary.length === 3; })()`,
      ),
    5000,
  );
  await evaluate(`window.__t.scrollTo('Queue')`);
  await sleep(200);
  await shot('05-farm-queue.png');
  const queueRows = await evaluate<any[]>(`window.__t.rows('Queue')`);
  check(queueRows.length === 3, 'Farm queue shows three jobs', `rows=${queueRows.length}`);
  for (const [i, row] of queueRows.entries()) {
    check(
      sameLine(row) && row.h < 50 && row.scrollW <= row.clientW + 1,
      `queue row ${i + 1} stays on one line`,
      `h=${row.h}, kids=${row.kids.length}, scroll=${row.scrollW}/${row.clientW}`,
    );
  }
  const libRows = await evaluate<any[]>(`window.__t.rows('G-code library')`);
  for (const [i, row] of libRows.entries()) {
    check(
      sameLine(row) && row.h < 50 && row.scrollW <= row.clientW + 1,
      `library row ${i + 1} stays on one line`,
      `h=${row.h}, kids=${row.kids.length}, scroll=${row.scrollW}/${row.clientW}`,
    );
  }
  await evaluate(`window.__t.scrollTo('G-code library')`);
  await shot('06-farm-library.png');

  // Start the any-idle job (third row) -> picks Octo One.
  const octoId = await evaluate<string>(`window.__store.getState().printers.find((p) => p.name === 'Octo One').id`);
  const startThird = await evaluate<any>(`(() => {
    const s = window.__t.section('Queue');
    const rows = [...s.querySelectorAll('.history-row')];
    const b = window.__t.button('Start now', rows[2]);
    b.click();
    return { found: !!b, count: rows.length };
  })()`);
  check(startThird.found, 'Start now button exists on queue row 3');
  await poll(
    () =>
      evaluate<boolean>(
        `(() => { const s = window.__store.getState(); return s.printQueue.length === 2 && s.printHistory.length === 1; })()`,
      ).then((ready) => ready && mock.octo.uploads.length === 1),
    8000,
  );
  const afterStart = await evaluate<any>(
    `(() => { const s = window.__store.getState(); return { queue: s.printQueue.length, history: s.printHistory.map((j) => ({ state: j.state, file: j.fileName, printer: j.printerId })) }; })()`,
  );
  check(
    afterStart.queue === 2 && afterStart.history.length === 1 && !!octoId,
    'Start now removes job and creates history',
    JSON.stringify(afterStart),
  );
  check(mock.octo.uploads.length === 1, 'mock OctoPrint got one upload', JSON.stringify(mock.octo.uploads));
  await evaluate(`window.__t.click('Refresh all')`);
  const octoStatus = await poll(
    () =>
      evaluate<any>(
        `(() => { const s = window.__store.getState().printerStatuses[${JSON.stringify(octoId)}]; return s?.state === 'printing' ? s : false; })()`,
      ),
    6000,
  );
  check(octoStatus?.state === 'printing', 'Octo One shows printing after Start now', `${octoStatus?.state} ${octoStatus?.fileName}`);
  await evaluate(`window.__t.scrollTo('Queue')`);
  await shot('07-farm-printing-queue.png');
  const stops = await evaluate<any>(
    `({ bar: document.querySelector('.topbar .estop-btn')?.textContent, window: document.querySelector('.modal-head .estop-btn')?.textContent })`,
  );
  check(
    stops.bar === 'Emergency stop' && stops.window === 'Emergency stop',
    'Emergency stop shows in the top bar and the open window while a printer is busy',
    JSON.stringify(stops),
  );

  // Try starting the targeted Octo One job while busy -> should refuse and keep it queued.
  const beforeBusy = await evaluate<number>(`window.__store.getState().printQueue.length`);
  await evaluate(`(() => {
    const s = window.__t.section('Queue');
    const row = [...s.querySelectorAll('.history-row')][0];
    window.__t.button('Start now', row).click();
  })()`);
  const busyResult = await poll(
    () =>
      evaluate<any>(
        `(() => { const s = window.__store.getState(); return { queue: s.printQueue.length, notice: s.notice?.text || '' }; })()`,
      ).then((r) => (r.queue === beforeBusy && /not idle/i.test(r.notice) ? r : false)),
    5000,
  );
  const busyFinal =
    busyResult ??
    (await evaluate<any>(
      `(() => { const s = window.__store.getState(); return { queue: s.printQueue.length, notice: s.notice?.text || '' }; })()`,
    ));
  check(
    busyFinal.queue === beforeBusy && /not idle/i.test(busyFinal.notice),
    'Start now refuses a busy target printer',
    JSON.stringify(busyFinal),
  );
  await evaluate(
    `(() => { const s = window.__t.section('Queue'); const row = [...s.querySelectorAll('.history-row')][0]; const b = window.__t.button('Remove', row); b.click(); })()`,
  );
  await poll(() => evaluate<boolean>(`window.__store.getState().printQueue.length === ${beforeBusy - 1}`), 5000);
  check((await evaluate<number>(`window.__store.getState().printQueue.length`)) === beforeBusy - 1, 'Remove queue row removes the job');

  // 8. Expand Farm controls for the printing Octo One card and check lock/layout.
  const controlState = await evaluate<any>(`(() => {
    const cards = [...document.querySelectorAll('.farm-card')];
    const card = cards.find((c) => c.querySelector('.farm-card-head strong')?.textContent === 'Octo One');
    if (!card) return { found: false };
    const det = card.querySelector('details');
    det.open = true;
    return { found: true };
  })()`);
  check(controlState.found, 'Octo One farm card exists');
  await sleep(250);
  const farmControls = await evaluate<any>(`(() => {
    const cards = [...document.querySelectorAll('.farm-card')];
    const card = cards.find((c) => c.querySelector('.farm-card-head strong')?.textContent === 'Octo One');
    const btns = [...card.querySelectorAll('.printer-controls button')].map((b) => ({ text: b.textContent.trim(), disabled: b.disabled }));
    const pc = card.querySelector('.printer-controls');
    const r = pc.getBoundingClientRect();
    const over = [...pc.querySelectorAll('button,input,select')].filter((c) => c.getBoundingClientRect().right > r.right + 1).map((c) => c.textContent || c.value);
    return { btns, clientW: pc.clientWidth, scrollW: pc.scrollWidth, over, cardW: Math.round(card.getBoundingClientRect().width) };
  })()`);
  await evaluate(
    `(() => { const card = [...document.querySelectorAll('.farm-card')].find((c) => c.querySelector('.farm-card-head strong')?.textContent === 'Octo One'); card.scrollIntoView({ block: 'start' }); })()`,
  );
  await sleep(200);
  await shot('08-farm-controls.png');
  const lockedNames = ['X−', 'X+', 'Y−', 'Y+', 'Z−', 'Z+', 'Home all axes', 'Motors off', 'Run calibration', 'Firmware restart'];
  const farmLocked = lockedNames.every((n) => farmControls.btns.find((b: any) => b.text === n)?.disabled === true);
  const farmFree = ['Set nozzle', 'Set bed', 'Set fan', 'Set speed', 'Emergency stop'].every(
    (n) => farmControls.btns.find((b: any) => b.text === n)?.disabled === false,
  );
  check(farmLocked, 'Farm motion/home/calibration/firmware controls are locked during print');
  check(farmFree, 'Farm temperature/fan/speed/emergency controls stay enabled during print');
  check(
    farmControls.scrollW <= farmControls.clientW + 1 && farmControls.over.length === 0,
    'Farm controls fit the card',
    JSON.stringify({ w: farmControls.clientW, sw: farmControls.scrollW, over: farmControls.over }),
  );
  const cardHeights = await evaluate<any[]>(
    `[...document.querySelectorAll('.farm-card')].map((c) => ({ name: c.querySelector('.farm-card-head strong')?.textContent, h: Math.round(c.getBoundingClientRect().height) }))`,
  );
  const octoHeight = cardHeights.find((c: any) => c.name === 'Octo One')?.h ?? 0;
  const otherHeights = cardHeights.filter((c: any) => c.name !== 'Octo One').map((c: any) => c.h);
  check(
    otherHeights.every((h: number) => h < octoHeight - 40),
    'expanded Farm controls do not stretch other cards',
    JSON.stringify(cardHeights),
  );

  // 9. Resize to minimum supported window and check Farm fit.
  await resizeWindow(1100, 700);
  await sleep(300);
  const farmMin = await evaluate<any>(`window.__t.modal()`);
  check(
    farmMin.left >= 0 && farmMin.right <= farmMin.vw && farmMin.top >= 0 && farmMin.bottom <= farmMin.vh,
    'Farm modal fits at 1100x700',
    JSON.stringify(farmMin),
  );
  check(farmMin.vw === 1100 && farmMin.vh === 700, 'viewport is 1100x700 for minimum-size check', `${farmMin.vw}x${farmMin.vh}`);
  await shot('09-farm-min-window.png');
  await resizeWindow(null);
  await sleep(300);

  // 10. Close Farm, open Print on Octo One (now printing), test status, locked controls and live video.
  await evaluate(`document.querySelector('[role="dialog"][aria-label="Print farm"] .modal-head .icon-btn').click()`);
  await sleep(200);
  await evaluate(`window.__t.click('Print…')`);
  await sleep(500);
  await evaluate(`window.__store.getState().refreshPrinterStatus()`);
  await sleep(450);
  const printStatusText = await evaluate<string>(`window.__t.section('Status')?.textContent || ''`);
  check(
    /Printing/i.test(printStatusText) && printStatusText.includes('project-Plate 1.gcode'),
    'Print status shows active print',
    printStatusText.slice(0, 120),
  );
  await evaluate(`window.__t.scrollTo('Status')`);
  await shot('10-print-status-printing.png');
  await evaluate(`window.__t.scrollTo('Controls')`);
  await sleep(200);
  await shot('11-print-controls-locked.png');
  const printControls = await evaluate<any[]>(`window.__t.controls()`);
  const overflow = await evaluate<any>(`window.__t.controlOverflow()`);
  const pLocked = lockedNames.every((n) => printControls.find((b: any) => b.text === n)?.disabled === true);
  const pFree = ['Set nozzle', 'Set bed', 'Set fan', 'Set speed', 'Emergency stop'].every(
    (n) => printControls.find((b: any) => b.text === n)?.disabled === false,
  );
  check(pLocked, 'Print motion/home/calibration/firmware controls are locked during print');
  check(pFree, 'Print temperature/fan/speed/emergency controls stay enabled during print');
  check(
    overflow.scrollW <= overflow.clientW + 1,
    'Print controls fit the modal',
    JSON.stringify({ w: overflow.clientW, sw: overflow.scrollW, bad: overflow.bad }),
  );

  // Empty number guard, then valid temperature command.
  await evaluate(`(() => {
    const sec = window.__t.section('Controls');
    const f = [...sec.querySelectorAll('label.print-price')].find((l) => l.textContent.includes('Nozzle'));
    window.__t.setValue(f.querySelector('input'), '');
  })()`);
  await sleep(120);
  const emptyDisabled = await evaluate<boolean>(`window.__t.button('Set nozzle', window.__t.section('Controls')).disabled`);
  check(emptyDisabled, 'Empty nozzle field disables Set nozzle');
  const cmdBefore = mock.octo.commands.length;
  await evaluate(`(() => {
    const sec = window.__t.section('Controls');
    const f = [...sec.querySelectorAll('label.print-price')].find((l) => l.textContent.includes('Nozzle'));
    window.__t.setValue(f.querySelector('input'), '205');
    window.__t.button('Set nozzle', sec).click();
  })()`);
  await sleep(500);
  check(
    mock.octo.commands.length === cmdBefore + 1 && JSON.stringify(mock.octo.commands.at(-1)) === JSON.stringify(['M104 S205']),
    'Set nozzle sends M104 during print',
    JSON.stringify(mock.octo.commands.at(-1)),
  );

  // Pause / Resume via Print dialog while confirming controls stay locked.
  await evaluate(`(() => { const b = window.__t.button('Pause', window.__t.section('Status')); b.click(); })()`);
  await sleep(450);
  await evaluate(`window.__store.getState().refreshPrinterStatus()`);
  await sleep(350);
  const paused = await evaluate<any>(
    `(() => { const s = window.__store.getState(); return { state: s.printerStatuses[${JSON.stringify(octoId)}]?.state, locked: window.__t.controls().filter((b) => b.disabled).map((b) => b.text) }; })()`,
  );
  check(
    paused.state === 'paused' && paused.locked.includes('Home all axes') && paused.locked.includes('X+'),
    'Controls stay locked while paused',
    JSON.stringify(paused),
  );
  await evaluate(`(() => { const b = window.__t.button('Resume', window.__t.section('Status')); b.click(); })()`);
  await sleep(450);
  await evaluate(`window.__store.getState().refreshPrinterStatus()`);
  await sleep(350);
  check(mock.octo.state === 'printing', 'Resume returns to printing');

  // 11. Live video: working stream, no-frame timeout, load error, Refresh retry, sustained view.
  await evaluate(`window.__t.scrollTo('Webcam')`);
  await sleep(500);
  const webcamState = await evaluate<any>(`window.__t.imgs()`);
  check(
    webcamState.length === 2 && webcamState.every((i: any) => i.naturalW > 0),
    'Print webcam shows live stream + snapshot for Octo One',
    JSON.stringify(webcamState.map((i: any) => ({ alt: i.alt, naturalW: i.naturalW }))),
  );

  // A stream that accepts the connection but sends no frame falls back after 8 seconds.
  const consoleBeforeBroken = consoleErrors.length;
  await evaluate(`window.__t.click('Edit', document.querySelector('.chips'))`);
  await sleep(150);
  await evaluate(`window.__t.fill('Live stream URL', '/hang?action=stream')`);
  await evaluate(`window.__t.click('Save', document.querySelector('.modal-card'))`);
  const timeoutText = await poll(
    () => evaluate<string>(`window.__t.section('Webcam')?.textContent || ''`).then((t) => (/within 8 seconds/.test(t) ? t : false)),
    11000,
  );
  const timeoutImgs = await evaluate<any[]>(`window.__t.imgs()`);
  check(
    !!timeoutText && !timeoutImgs.some((i: any) => i.alt.includes('live')),
    'No-frame live stream times out with a clear message',
    (timeoutText ?? '').slice(0, 220),
  );

  // A stream URL that returns 404 shows the load error and keeps the snapshot.
  await evaluate(`window.__t.click('Edit', document.querySelector('.chips'))`);
  await sleep(150);
  await evaluate(`window.__t.fill('Live stream URL', '/missing?action=stream')`);
  await evaluate(`window.__t.click('Save', document.querySelector('.modal-card'))`);
  type BrokenWebcam = { text: string; imgs: any[] };
  const readBrokenWebcam = `(() => { const text = window.__t.section('Webcam')?.textContent || ''; const imgs = window.__t.imgs(); return { text, imgs }; })()`;
  const broken = await poll(
    () =>
      evaluate<BrokenWebcam>(readBrokenWebcam).then((r) =>
        /did not load/i.test(r.text) &&
        !r.imgs.some((i: any) => i.alt.includes('live')) &&
        r.imgs.some((i: any) => i.alt.includes('snapshot') && i.naturalW > 0)
          ? r
          : false,
      ),
    6000,
  );
  const brokenState = broken ?? (await evaluate<BrokenWebcam>(readBrokenWebcam));
  const brokenImgs = brokenState.imgs;
  const webcamText = brokenState.text;
  await evaluate(`window.__t.scrollTo('Webcam')`);
  await sleep(200);
  await shot('12-print-webcam-broken-stream.png');
  const brokenLive = brokenImgs.find((i: any) => i.alt.includes('live'));
  check(
    !brokenLive && /did not load/i.test(webcamText) && brokenImgs.some((i: any) => i.alt.includes('snapshot') && i.naturalW > 0),
    'Broken live stream gives a clear message and keeps the snapshot',
    webcamText.slice(0, 220),
  );
  // Drop only the expected image/404 errors from the broken-stream cases; every other console error still fails the check.
  const brokenStreamErrors = consoleErrors.splice(consoleBeforeBroken);
  const unexpectedBrokenErrors = brokenStreamErrors.filter(
    (text) =>
      !/^image failed: net::ERR_ABORTED\b/.test(text) &&
      !/Failed to load resource: the server responded with a status of 404 \(Not Found\)/.test(text),
  );
  if (unexpectedBrokenErrors.length) consoleErrors.push(...unexpectedBrokenErrors);

  // Refresh retries the same URL without re-saving the printer.
  mock.missingStreamOk = true;
  await evaluate(`(() => { const sec = window.__t.section('Webcam'); window.__t.button('Refresh', sec).click(); })()`);
  const recovered = await poll(
    () => evaluate<any[]>(`window.__t.imgs()`).then((list) => (list.length === 2 && list.every((i) => i.naturalW > 0) ? list : false)),
    8000,
  );
  const recoveredText = await evaluate<string>(`window.__t.section('Webcam')?.textContent || ''`);
  check(
    !!recovered && !/did not load|did not send a picture|within 8 seconds/i.test(recoveredText),
    'Webcam Refresh retries and recovers the live stream',
    recoveredText.slice(0, 160),
  );
  await evaluate(`window.__t.scrollTo('Webcam')`);
  await shot('12b-print-webcam-recovered.png');

  // Keep the recovered stream visible past the 8-second load timeout: the first frame counts as loaded.
  await sleep(8500);
  const sustained = await evaluate<any[]>(`window.__t.imgs()`);
  check(
    sustained.some((i: any) => i.alt.includes('live') && i.naturalW > 0),
    'Loaded live stream stays visible after the load timeout',
    JSON.stringify(sustained.map((i: any) => ({ alt: i.alt, naturalW: i.naturalW }))),
  );
  await evaluate(`window.__store.getState().refreshPrinterStatus()`);
  await sleep(400);

  // 12. Cancel print, verify controls unlock and history Retry exists and is laid out.
  await evaluate(`window.__t.scrollTo('Status')`);
  await sleep(150);
  await evaluate(`(() => { window.__t.button('Cancel print', window.__t.section('Status')).click(); })()`);
  await poll(async () => mock.octo.state === 'idle', 6000);
  await poll(async () => {
    await evaluate(`window.__store.getState().refreshPrinterStatus()`);
    return evaluate<boolean>(
      `(() => { const s = window.__store.getState(); return s.printerStatuses[${JSON.stringify(octoId)}]?.state === 'idle' && s.printHistory.some((j) => j.state === 'cancelled'); })()`,
    );
  }, 8000);
  const afterCancel = await evaluate<any>(
    `(() => { const s = window.__store.getState(); return { state: s.printerStatuses[${JSON.stringify(octoId)}]?.state, history: s.printHistory.map((j) => ({ state: j.state, fileId: j.fileId, file: j.fileName })), controls: window.__t.controls().filter((b) => b.disabled).map((b) => b.text) }; })()`,
  );
  check(
    mock.octo.state === 'idle' && afterCancel.state === 'idle',
    'Cancel makes printer idle',
    JSON.stringify({ mock: mock.octo.state, state: afterCancel.state }),
  );
  check(afterCancel.controls.length === 0, 'Controls unlock when print ends', JSON.stringify(afterCancel.controls));
  check(
    afterCancel.history.some((j: any) => j.state === 'cancelled' && j.fileId),
    'Cancelled history job has saved library file',
    JSON.stringify(afterCancel.history),
  );
  await evaluate(`window.__t.scrollTo('History')`);
  await sleep(200);
  await shot('13-print-history-retry.png');
  const histRows = await evaluate<any[]>(`window.__t.rows('History')`);
  for (const [i, row] of histRows.entries()) {
    check(
      sameLine(row) && row.h < 50 && row.scrollW <= row.clientW + 1,
      `history row ${i + 1} stays on one line`,
      `h=${row.h}, kids=${row.kids.length}, scroll=${row.scrollW}/${row.clientW}`,
    );
  }
  const retryBtn = await evaluate<any>(`(() => {
    const sec = window.__t.section('History');
    const b = window.__t.button('Retry', sec);
    return b ? { text: b.textContent.trim(), disabled: b.disabled, rect: (() => { const r = b.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), right: Math.round(r.right) }; })() } : null;
  })()`);
  check(!!retryBtn && !retryBtn.disabled, 'History has an enabled Retry button', JSON.stringify(retryBtn));
  const uploadsBefore = mock.octo.uploads.length;
  /** Click a button that starts a print, answer No, and read the question. Nothing may reach the printer. */
  const refuseStart = async (click: string): Promise<{ title: string; text: string; sent: number }> => {
    const sentBefore = mock.octo.uploads.length;
    await evaluate(`window.__asked.length = 0; window.__sayNo = true; ${click}; true`);
    await sleep(600);
    const q = await evaluate<{ title: string; text: string }>(
      `(() => { window.__sayNo = false; const q = window.__asked[0]; return { title: q?.title ?? '', text: q?.text ?? '' }; })()`,
    );
    return { ...q, sent: mock.octo.uploads.length - sentBefore };
  };
  const noRetry = await refuseStart(`window.__t.button('Retry', window.__t.section('History')).click()`);
  check(
    noRetry.title === 'Is the bed clear?' && noRetry.sent === 0,
    'Retry asks if the bed is clear, and No sends nothing',
    JSON.stringify(noRetry),
  );
  const keptHistory = await evaluate<{ title: string; left: number }>(`(async () => {
    window.__asked.length = 0; window.__sayNo = true;
    window.__t.button('Clear', window.__t.section('History')).click();
    await new Promise((r) => setTimeout(r, 100));
    window.__sayNo = false;
    return { title: window.__asked[0]?.title ?? '', left: window.__store.getState().printHistory.length };
  })()`);
  check(
    keptHistory.title === 'Clear the history?' && keptHistory.left === 1,
    'Clear asks before the history goes, and No keeps it',
    JSON.stringify(keptHistory),
  );
  await evaluate(`window.__t.button('Retry', window.__t.section('History')).click()`);
  await poll(
    () =>
      evaluate<boolean>(`(() => { const s = window.__store.getState(); return !s.busy && s.printHistory.length === 2; })()`).then(
        (ready) => ready && mock.octo.uploads.length === uploadsBefore + 1,
      ),
    8000,
  );
  const afterRetry = await evaluate<any>(
    `(() => { const s = window.__store.getState(); return { history: s.printHistory.map((j) => ({ state: j.state, file: j.fileName })), busy: s.busy, notice: s.notice?.text || '' }; })()`,
  );
  check(
    mock.octo.uploads.length === uploadsBefore + 1 && afterRetry.history.length === 2,
    'Retry uploads the saved G-code again',
    JSON.stringify({ uploads: mock.octo.uploads, history: afterRetry.history, notice: afterRetry.notice }),
  );

  // 13. Finish the retried job to check completed history row layout and Retry remains one line.
  mock.octo.progress = 100;
  mock.octo.state = 'idle';
  mock.octo.file = '';
  await evaluate(`window.__store.getState().refreshPrinterStatus()`);
  await sleep(500);
  await evaluate(`window.__store.getState().refreshPrinterStatus()`);
  await sleep(300);
  await evaluate(`window.__t.scrollTo('History')`);
  await sleep(200);
  await shot('14-print-history-completed.png');
  const doneRows = await evaluate<any[]>(`window.__t.rows('History')`);
  for (const [i, row] of doneRows.entries()) {
    check(
      sameLine(row) && row.h < 50 && row.scrollW <= row.clientW + 1,
      `completed history row ${i + 1} stays on one line`,
      `h=${row.h}, kids=${row.kids.length}, scroll=${row.scrollW}/${row.clientW}`,
    );
  }

  // 13b. Long printer name plus Spoolman marker truncates without pushing Retry off the row.
  await evaluate(
    `window.__store.setState((s) => ({ printHistory: s.printHistory.map((j, i) => i === 1 ? { ...j, printerName: 'Very Long Printer Name For Layout Test', spoolId: '12345678901234567890', spoolDeducted: true } : j) }))`,
  );
  await sleep(250);
  await evaluate(`window.__t.scrollTo('History')`);
  await sleep(150);
  await shot('14b-print-history-spoolman.png');
  const spoolRows = await evaluate<any[]>(`window.__t.rows('History')`);
  for (const [i, row] of spoolRows.entries()) {
    check(
      sameLine(row) && row.h < 50 && row.scrollW <= row.clientW + 1,
      `Spoolman history row ${i + 1} stays on one line`,
      `h=${row.h}, kids=${row.kids.length}, scroll=${row.scrollW}/${row.clientW}`,
    );
  }
  const spoolMeta = await evaluate<any>(
    `(() => { const row = [...window.__t.section('History').querySelectorAll('.history-row')][1]; const cell = row.children[2]; const r = cell.getBoundingClientRect(); return { title: cell.title, clientW: cell.clientWidth, scrollW: cell.scrollWidth, right: Math.round(r.right), rowRight: Math.round(row.getBoundingClientRect().right) }; })()`,
  );
  check(
    /Spoolman spool #12345678901234567890/.test(spoolMeta.title) &&
      spoolMeta.scrollW > spoolMeta.clientW &&
      spoolMeta.right <= spoolMeta.rowRight,
    'Long Spoolman cell is truncated with a full tooltip',
    JSON.stringify(spoolMeta),
  );
  await evaluate(
    `window.__store.setState((s) => ({ printHistory: s.printHistory.map((j, i) => i === 1 ? { ...j, printerName: 'Octo One', spoolId: undefined, spoolDeducted: undefined } : j) }))`,
  );

  // 14. Check Print and Farm at the smallest supported window.
  await evaluate(`window.__t.scrollTo('Status')`);
  await resizeWindow(1100, 700);
  await sleep(300);
  const printMin = await evaluate<any>(`window.__t.modal()`);
  check(
    printMin.left >= 0 && printMin.right <= printMin.vw && printMin.top >= 0 && printMin.bottom <= printMin.vh,
    'Print modal fits at 1100x700',
    JSON.stringify(printMin),
  );
  await shot('15-print-min-window.png');
  const bar = await evaluate<any>(`(async () => {
    // The widest state: a busy printer adds its progress and Emergency stop.
    const st = window.__store.getState();
    const id = st.activePrinterId;
    const before = st.printerStatuses;
    const busy = { ...before, [id]: { ...before[id], state: 'printing', busy: true, progress: 1 } };
    // The simulated printer is idle and says so every few seconds: keep its answer out while this looks.
    const hold = window.__store.subscribe((s) => { if (s.printerStatuses !== busy) window.__store.setState({ printerStatuses: busy }); });
    window.__store.setState({ printerStatuses: busy });
    await new Promise((r) => setTimeout(r, 300));
    const estop = !!document.querySelector('.topbar .estop-btn');
    const parts = [...document.querySelectorAll('.topbar button, .topbar select, .topbar .brand')].filter((e) => e.offsetParent).map((e) => ({ name: e.textContent.slice(0, 20), r: e.getBoundingClientRect() }));
    const cut = parts.filter((p) => p.r.right > innerWidth + 1 || p.r.left < 0 || p.r.bottom > 56).map((p) => p.name);
    const over = parts.filter((p, i) => parts.some((q, j) => j > i && p.r.left < q.r.right - 1 && q.r.left < p.r.right - 1 && p.r.top < q.r.bottom && q.r.top < p.r.bottom)).map((p) => p.name);
    hold();
    window.__store.setState({ printerStatuses: before });
    return { cut, over, estop };
  })()`);
  check(bar.estop && bar.cut.length === 0 && bar.over.length === 0, 'the top bar fits at 1100x700', JSON.stringify(bar));
  await resizeWindow(null);
  await sleep(250);

  // 15. Farm library delete guard and queue cleanup.
  await evaluate(`document.querySelector('[role="dialog"][aria-label="Print"] .modal-head .icon-btn').click()`);
  await sleep(200);
  await evaluate(`window.__t.click('Farm…')`);
  await sleep(500);
  await evaluate(`window.__t.scrollTo('G-code library')`);
  await sleep(200);
  const libBefore = await evaluate<number>(`window.__store.getState().printLibrary.length`);
  const deleteGuard = await evaluate<any>(`(() => {
    const sec = window.__t.section('G-code library');
    const rows = [...sec.querySelectorAll('.history-row')];
    const target = rows.find((r) => window.__t.button('Delete', r)?.disabled);
    if (!target) return { found: false };
    const b = window.__t.button('Delete', target);
    return { found: true, disabled: b.disabled, title: b.title, n: rows.length };
  })()`);
  await sleep(250);
  const libAfter = await evaluate<number>(`window.__store.getState().printLibrary.length`);
  check(
    deleteGuard.found && deleteGuard.disabled && /queued job/i.test(deleteGuard.title),
    'Queued library file has disabled Delete with a reason',
    JSON.stringify(deleteGuard),
  );
  check(libBefore === libAfter, 'Protected library file is still present');
  await shot('16-farm-library-queued.png');
  const noSend = await refuseStart(`window.__t.button('Send', window.__t.section('G-code library')).click()`);
  check(
    noSend.title === 'Is the bed clear?' && noSend.sent === 0,
    'Send in the library asks if the bed is clear, and No sends nothing',
    JSON.stringify(noSend),
  );

  // Clear queue, then verify library file deletion works.
  await evaluate(`window.__t.scrollTo('Queue')`);
  await sleep(150);
  const remainingQueue = await evaluate<number>(`window.__store.getState().printQueue.length`);
  if (remainingQueue > 0) {
    const refused = await evaluate<{ title: string; left: number }>(`(async () => {
      window.__asked.length = 0; window.__sayNo = true;
      window.__t.click('Clear queue');
      await new Promise((r) => setTimeout(r, 100));
      window.__sayNo = false;
      return { title: window.__asked[0]?.title ?? '', left: window.__store.getState().printQueue.length };
    })()`);
    check(
      refused.title === 'Clear the queue?' && refused.left > 0,
      'Clear queue asks first, and No keeps the jobs',
      JSON.stringify(refused),
    );
    await evaluate(`window.__t.click('Clear queue')`);
    await sleep(250);
  }
  check((await evaluate<number>(`window.__store.getState().printQueue.length`)) === 0, 'Clear queue empties the queue');
  await evaluate(`window.__t.scrollTo('G-code library')`);
  await sleep(150);
  const enabledDelete = await evaluate<boolean>(
    `(() => { const sec = window.__t.section('G-code library'); const b = window.__t.button('Delete', sec); return !!b && !b.disabled; })()`,
  );
  check(enabledDelete, 'Library Delete is enabled after the queue is cleared');
  await evaluate(`(() => { const sec = window.__t.section('G-code library'); window.__t.button('Delete', sec).click(); })()`);
  await sleep(350);
  check(
    (await evaluate<number>(`window.__store.getState().printLibrary.length`)) === libBefore - 1,
    'Library file deletes after queue is cleared',
  );

  // 15b. Auto-dispatch checkbox: a queued job waits while the target is busy, then starts when it is idle.
  mock.octo.state = 'printing';
  mock.octo.file = 'other-job.gcode';
  mock.octo.progress = 20;
  await evaluate(`window.__store.getState().refreshPrinterStatus()`);
  await sleep(400);
  await evaluate(
    `(() => { const s = window.__t.section('Queue'); window.__t.setValue(s.querySelector('select'), ${JSON.stringify('')}); })()`,
  );
  await sleep(100);
  const selectOcto = await evaluate<any>(
    `(() => { const s = window.__t.section('Queue'); const sel = s.querySelector('select'); const opt = [...sel.options].find((o) => o.textContent.trim() === 'Octo One'); if (!opt) return { found: false }; window.__t.setValue(sel, opt.value); return { found: true, value: sel.value, octoId: ${JSON.stringify('')} }; })()`,
  );
  check(selectOcto.found, 'Queue target select has Octo One');
  await evaluate(`window.__t.click('Add current plate')`);
  await poll(
    () =>
      evaluate<boolean>(
        `(() => { const s = window.__store.getState(); return s.printQueue.length === 1 && s.printQueue.at(-1)?.printerId === s.printers.find((p) => p.name === 'Octo One')?.id; })()`,
      ),
    5000,
  );
  const beforeAuto = await evaluate<any>(
    `(() => { const s = window.__store.getState(); return { queue: s.printQueue.length, auto: s.autoDispatch, target: s.printQueue.at(-1)?.printerId, octoId: s.printers.find((p) => p.name === 'Octo One')?.id }; })()`,
  );
  check(
    beforeAuto.queue === 1 && beforeAuto.target === beforeAuto.octoId,
    'targeted queue job added for busy Octo One',
    JSON.stringify(beforeAuto),
  );
  const uploadsBeforeAuto = mock.octo.uploads.length;
  await evaluate(
    `(() => { const s = window.__t.section('Queue'); const label = [...s.querySelectorAll('label')].find((l) => l.textContent.includes('Start queued jobs')); const cb = label.querySelector('input[type="checkbox"]'); cb.click(); })()`,
  );
  await sleep(500);
  const autoOn = await evaluate<any>(
    `(() => { const s = window.__store.getState(); return { queue: s.printQueue.length, auto: s.autoDispatch }; })()`,
  );
  check(
    autoOn.auto === true && autoOn.queue === 1,
    'Auto-dispatch checkbox turns on and waits while printer is busy',
    JSON.stringify(autoOn),
  );
  mock.octo.state = 'idle';
  mock.octo.progress = 100;
  mock.octo.file = '';
  await evaluate(`window.__store.getState().refreshPrinterStatus()`);
  await sleep(600);
  await evaluate(`window.__store.getState().refreshPrinterStatus()`);
  await sleep(600);
  const unconfirmed = await evaluate<number>(`window.__store.getState().printQueue.length`);
  check(
    unconfirmed === 1 && mock.octo.uploads.length === uploadsBeforeAuto,
    'auto-dispatch does not start on an unconfirmed bed',
    `queue=${unconfirmed}`,
  );
  const bedButton = await evaluate<boolean>(`(() => {
    const card = [...document.querySelectorAll('.farm-card')].find((c) => c.querySelector('.farm-card-head strong')?.textContent === 'Octo One');
    const b = window.__t.button('Bed is clear', card);
    if (b) b.click();
    return !!b;
  })()`);
  check(bedButton, 'Farm card of an idle printer has a Bed is clear button');
  await poll(
    () =>
      evaluate<boolean>(`window.__store.getState().printQueue.length === 0`).then(
        (empty) => empty && mock.octo.uploads.length === uploadsBeforeAuto + 1,
      ),
    8000,
  );
  const afterAuto = await evaluate<any>(
    `(() => { const s = window.__store.getState(); return { queue: s.printQueue.length, history: s.printHistory[0]?.state || '', auto: s.autoDispatch }; })()`,
  );
  check(
    afterAuto.queue === 0 && mock.octo.uploads.length === uploadsBeforeAuto + 1,
    'auto-dispatch starts the queued job after the bed is confirmed clear',
    JSON.stringify({ afterAuto, uploads: mock.octo.uploads.length }),
  );

  // 15c. Phone view. The link is made up here: the real switch would open a network port on this computer.
  check(
    await evaluate<boolean>(`!!window.__t.section('Phone view') && window.__store.getState().phone?.on === false`),
    'phone view is off by default',
  );
  await evaluate(`window.__store.setState({ phone: { on: true, links: ['http://192.168.1.50:8787/#example-key-for-this-check'] } })`);
  await sleep(200);
  check(await evaluate<boolean>(`!!document.querySelector('.phone-panel svg path')?.getAttribute('d')`), 'phone view shows a code to scan');
  await evaluate(`window.__t.scrollTo('Phone view')`);
  await shot('20-farm-phone.png');
  await evaluate(`window.__store.setState({ phone: { on: false, links: [] } })`);

  // Phone alerts go to a server on this computer in this check, never to ntfy.sh.
  check(await evaluate<boolean>(`window.__store.getState().phoneAlerts?.on === false`), 'phone alerts are off by default');
  const alerts: any[] = [];
  const alertServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      alerts.push(JSON.parse(body));
      res.end('{}');
    });
  });
  await new Promise<void>((done) => alertServer.listen(0, '127.0.0.1', done));
  const alertUrl = `http://127.0.0.1:${(alertServer.address() as { port: number }).port}`;
  try {
    await evaluate(`window.__store.getState().setPhoneAlerts({ server: '${alertUrl}' })`);
    await evaluate(`window.__store.getState().setPhoneAlerts({ on: true })`);
    await sleep(150);
    await evaluate(`window.__t.scrollTo('Phone alerts')`);
    await shot('20b-farm-phone-alerts.png');
    await evaluate(`window.__t.click('Send a test alert')`);
    await poll(async () => alerts.length === 1, 4000);
    await evaluate(`window.api.alertsSend({ kind: 'done', title: 'Print finished on Octo One', body: 'secret.gcode' })`);
    await poll(async () => alerts.length === 2, 4000);
    check(
      alerts.length === 2 && alerts[0].message === 'Phone alerts work.' && !JSON.stringify(alerts[1]).includes('secret'),
      'alerts reach the alert server without printer or file names',
      JSON.stringify(alerts),
    );
  } finally {
    await evaluate(`window.__store.getState().setPhoneAlerts({ on: false })`);
    alertServer.close();
  }
  await evaluate(`[...document.querySelectorAll('.modal-tab')].find((t) => t.textContent.startsWith('Printers')).click()`);
  await sleep(150);
  await evaluate(`document.querySelector('.farm-card .care summary').click()`);
  await sleep(100);
  const careRows = await evaluate<number>(`document.querySelectorAll('.farm-card .care[open] .care-list li').length`);
  check(careRows === 4, 'a printer card lists its maintenance', String(careRows));
  await shot('20c-farm-care.png');
  await evaluate(`document.querySelector('[role="dialog"][aria-label="Print farm"] .modal-head .icon-btn').click()`);
  await sleep(250);

  // 15d. Bambu Lab form, camera check and bed clearing fields. Nothing is saved, so no printer is contacted.
  await evaluate(`window.__t.click('Print…')`);
  await sleep(250);
  await evaluate(`window.__t.click('Add printer')`);
  await sleep(100);
  await evaluate(`window.__t.fill('Type', 'bambu')`);
  await sleep(100);
  await evaluate(`window.__t.fill('Start prints with', 'developer')`);
  await evaluate(`window.__t.field('Failed print check').querySelector('input').click()`);
  await evaluate(`window.__t.fill('Automatic bed clearing', 'gcode')`);
  await sleep(400);
  const bambuForm = await evaluate<any>(`(() => {
    const f = document.querySelector('.print-form');
    const labels = [...f.querySelectorAll('.field-label')].map((l) => l.textContent);
    return { labels, clientW: f.clientWidth, scrollW: f.scrollWidth, model: f.textContent.includes('AGPL-3.0') };
  })()`);
  check(
    ['LAN access code', 'Serial number', 'Filament from', 'Clearing G-code'].every((l) => bambuForm.labels.includes(l)),
    'Bambu Lab form has its own fields',
    JSON.stringify(bambuForm.labels),
  );
  check(bambuForm.model, 'failure detection model shows its license');
  check(bambuForm.scrollW <= bambuForm.clientW + 1, 'Bambu Lab form has no horizontal overflow', JSON.stringify(bambuForm));
  await shot('21-bambu-form.png');
  await evaluate(`window.__t.scrollTo('.print-form textarea')`);
  await shot('22-bambu-form-end.png');
  await evaluate(`window.__t.click('Cancel', window.__t.section('Printer'))`);
  await sleep(150);

  // 15e. Spools: add one and put it in the active printer.
  await evaluate(`window.__t.click('Add spool')`);
  await sleep(100);
  await evaluate(`window.__t.fill('Spool name', 'Black')`);
  await evaluate(`window.__t.fill('Filament left', '640')`);
  await evaluate(`window.__t.click('Save spool')`);
  await sleep(150);
  await evaluate(
    `(() => { const sel = window.__t.section('Filament spools').querySelector('select'); window.__t.setValue(sel, sel.options[1].value); })()`,
  );
  await sleep(200);
  const spool = await evaluate<any>(
    `(() => { const s = window.__store.getState(); return { left: s.spools[0]?.remainingGrams, linked: s.printers.find((p) => p.id === s.activePrinterId)?.spoolId === s.spools[0]?.id }; })()`,
  );
  check(spool.left === 640 && spool.linked, 'spool is saved and linked to the printer', JSON.stringify(spool));
  const ownSpoolRows = await evaluate<any[]>(`window.__t.rows('Filament spools')`);
  check(
    ownSpoolRows.length === 1 && sameLine(ownSpoolRows[0]) && ownSpoolRows[0].scrollW <= ownSpoolRows[0].clientW + 1,
    'spool row stays on one line',
    JSON.stringify(ownSpoolRows),
  );
  await evaluate(`window.__t.scrollTo('Filament spools')`);
  await shot('23-spools.png');

  // 15f. Spoolman: the grams question shows in the window, and the server gets the number.
  await evaluate(
    `(() => { const s = window.__store.getState(); window.__store.setState({ printers: s.printers.map((p) => p.id === s.activePrinterId ? { ...p, spoolmanUrl: ${JSON.stringify(base)}, spoolmanSpoolId: '7' } : p) }); return s.refreshPrinterStatus(); })()`,
  );
  await poll(() => evaluate<boolean>(`!!window.__t.button('Use filament…')`), 5000);
  await evaluate(`window.__t.click('Use filament…')`);
  await sleep(150);
  await evaluate(`window.__t.setValue(document.querySelector('.spoolman-use input'), '12,5')`);
  await sleep(100);
  await shot('24-spoolman-use.png');
  await evaluate(`window.__t.click('Subtract')`);
  await poll(async () => mock.spoolman.used.length === 1, 5000);
  check(mock.spoolman.used[0] === 12.5, 'Use filament asks for the grams and sends them to Spoolman', JSON.stringify(mock.spoolman));

  // 15g. Emergency stop goes to the busy printer at once.
  await evaluate(`document.querySelector('.modal-head .estop-btn').click()`);
  await poll(async () => mock.octo.commands.some((c) => c.includes('M112')), 4000);
  check(
    mock.octo.commands.some((c) => c.includes('M112')),
    'Emergency stop reaches the busy printer with one click',
    JSON.stringify(mock.octo.commands.slice(-2)),
  );

  // 16. Keychain storage check: tokens are not in localStorage, app shows no keychain error.
  const storage = await evaluate<any>(`(() => {
    const raw = JSON.stringify(localStorage);
    const s = window.__store.getState();
    return {
      hasOctoKey: raw.includes('octo-key'),
      hasMoonKey: raw.includes('moon-key'),
      hasPlKey: raw.includes('pl-key'),
    };
  })()`);
  check(!storage.hasOctoKey && !storage.hasMoonKey && !storage.hasPlKey, 'Printer tokens are not in page storage', JSON.stringify(storage));
  const keychainNotice = await evaluate<string>('window.__keychainNotice || ""');
  const secretFile = path.join(userData, 'printer-secrets.json');
  const secretExists = await fs
    .readFile(secretFile, 'utf8')
    .then((text) => ({
      exists: true,
      size: text.length,
      hasPlain: text.includes('octo-key') || text.includes('moon-key') || text.includes('pl-key'),
    }))
    .catch(() => ({ exists: false, size: 0, hasPlain: false }));
  if (keychainNotice && process.platform === 'linux' && /keychain is not available/i.test(keychainNotice)) {
    console.log(`SKIP  Printer keychain file check: ${keychainNotice.slice(0, 160)}`);
  } else {
    check(!keychainNotice, 'Printer tokens saved to the OS keychain without an error', keychainNotice);
    check(
      secretExists.exists && !secretExists.hasPlain,
      'Printer keychain file exists and holds no plain-text tokens',
      JSON.stringify(secretExists),
    );
  }

  check(consoleErrors.length === 0, 'No renderer console errors', consoleErrors.join(' | ').slice(0, 500));
}

try {
  await run();
} catch (err) {
  console.error(`UI CHECK ERROR: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  failures.push('exception');
} finally {
  await cleanup();
}
console.log(`\n${failures.length === 0 ? 'ALL PASS' : `${failures.length} FAILURE(S)`}`);
for (const f of failures) console.log(` - ${f}`);
process.exitCode = failures.length === 0 ? 0 : 1;
