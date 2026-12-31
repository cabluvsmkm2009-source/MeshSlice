// The page a phone opens. One file without outside parts. Every text from a printer is set with
// textContent, because file names can hold anything.
import crypto from 'node:crypto';

const CSS = `
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;padding:16px 16px calc(24px + env(safe-area-inset-bottom));background:#101319;color:#e8ebf1;font:16px/1.45 system-ui,sans-serif}
main{max-width:560px;margin:0 auto}
h1{font-size:20px;margin:4px 0 12px}
.card{background:#1a1f29;border:1px solid #2b3342;border-radius:14px;padding:14px;margin:0 0 14px}
.head{display:flex;justify-content:space-between;gap:10px;font-weight:600}
.state{color:#9fb0c8;font-weight:500;white-space:nowrap}
.state.printing{color:#6fb3ff}.state.paused,.state.busy{color:#f2c14e}.state.error,.state.offline{color:#ff8a80}.state.idle{color:#7ddc9a}
.file,.info,.muted{color:#9fb0c8;font-size:14px;overflow-wrap:anywhere}
.bar{height:10px;border-radius:5px;background:#2b3342;overflow:hidden;margin:10px 0 6px}
.bar i{display:block;height:100%;background:#4c9bf5}
.warn{background:#3a1f22;border:1px solid #7c3a3f;color:#ffc9c4;border-radius:10px;padding:10px;margin:10px 0;font-size:15px}
img{display:block;width:100%;border-radius:10px;margin:10px 0;background:#0b0d12}
.row{display:flex;gap:10px;margin-top:12px}
button{flex:1;min-height:48px;border-radius:12px;border:1px solid #3a4558;background:#262e3c;color:inherit;font:inherit;font-weight:600}
button.stop{background:#7a2730;border-color:#a33c47}
button:disabled{opacity:.5}
[hidden]{display:none}
`;

const JS = `
'use strict';
const key = decodeURIComponent(location.hash.slice(1));
const list = document.getElementById('list');
const note = document.getElementById('note');
const cards = new Map();
const LABEL = {idle:'Ready',printing:'Printing',paused:'Paused',error:'Error',offline:'Offline',busy:'Busy',unknown:'Not checked yet'};
const OLD = 30;
let fails = 0;
function el(tag, cls, parent) { const e = document.createElement(tag); if (cls) e.className = cls; parent.append(e); return e; }
function ask(path, method) { return fetch(path, {method: method || 'GET', headers: {Authorization: 'Bearer ' + key}, cache: 'no-store', signal: AbortSignal.timeout(20000)}); }
function say(text) { note.textContent = text; note.hidden = !text; }
function time(s) { if (s === null || s === undefined) return ''; const m = Math.round(s / 60); return m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min left' : m + ' min left'; }
function card(p) {
  const root = el('section', 'card', list);
  const head = el('div', 'head', root);
  const c = {root, name: el('span', '', head), state: el('span', 'state', head), file: el('div', 'file', root)};
  c.bar = el('div', 'bar', root); c.fill = el('i', '', c.bar);
  c.info = el('div', 'info', root);
  c.alert = el('div', 'warn', root);
  c.img = el('img', '', root); c.img.alt = 'Camera picture'; c.img.hidden = true;
  c.row = el('div', 'row', root);
  c.pause = el('button', '', c.row); c.stop = el('button', 'stop', c.row); c.stop.textContent = 'Stop print';
  c.error = el('div', 'warn', root); c.error.hidden = true;
  const run = async (action) => {
    c.pause.disabled = c.stop.disabled = true; c.busy = true; c.error.hidden = true;
    try {
      const r = await ask('/api/action?printer=' + encodeURIComponent(p.id) + '&do=' + action, 'POST');
      if (!r.ok) { c.error.textContent = (await r.json()).error; c.error.hidden = false; }
    } catch { c.error.textContent = 'No answer. Check at the printer whether the command worked.'; c.error.hidden = false; }
    await new Promise((done) => setTimeout(done, 1200));
    c.busy = false; await load();
  };
  c.pause.onclick = () => run(c.now === 'paused' ? 'resume' : 'pause');
  c.stop.onclick = () => { if (confirm('Stop the print on ' + c.name.textContent + '? This cannot be undone.')) run('cancel'); };
  return c;
}
function show(p, old) {
  let c = cards.get(p.id);
  if (!c) cards.set(p.id, c = card(p));
  const active = p.state === 'printing' || p.state === 'paused';
  c.now = p.state; c.active = active;
  c.name.textContent = p.name;
  c.state.textContent = old ? 'Unknown' : LABEL[p.state] || p.state; c.state.className = 'state ' + (old ? '' : p.state);
  c.file.textContent = active ? p.file || '' : '';
  c.bar.hidden = !active; c.fill.style.width = Math.max(0, Math.min(100, p.progress || 0)) + '%';
  const bits = [];
  if (active) bits.push(Math.floor(p.progress || 0) + ' %');
  if (active && p.layer !== null && p.layer !== undefined) bits.push('layer ' + p.layer + (p.layers ? ' of ' + p.layers : ''));
  if (active && time(p.left)) bits.push(time(p.left));
  if (typeof p.nozzle === 'number') bits.push('nozzle ' + Math.round(p.nozzle) + '\\u00a0°C');
  if (typeof p.bed === 'number') bits.push('bed ' + Math.round(p.bed) + '\\u00a0°C');
  c.info.textContent = bits.join(' · ');
  c.alert.textContent = p.alert; c.alert.hidden = !p.alert;
  c.row.hidden = !active;
  c.pause.textContent = p.state === 'paused' ? 'Resume' : 'Pause';
  if (!c.busy) c.pause.disabled = c.stop.disabled = false;
  if (!active) c.img.hidden = true;
}
async function load() {
  try {
    const r = await ask('/api/state');
    if (r.status === 401 || r.status === 429) { list.replaceChildren(); cards.clear(); say((await r.json()).error); return; }
    const s = await r.json();
    fails = 0;
    const old = s.ageSec === null || s.ageSec > OLD;
    say(s.ageSec === null ? 'MeshSlice Studio has not checked the printers yet.' : old ? 'This is old: MeshSlice Studio last checked the printers ' + (s.ageSec > 90 ? Math.round(s.ageSec / 60) + ' minutes' : s.ageSec + ' seconds') + ' ago.' : s.printers.length ? '' : 'No printers are set up in MeshSlice Studio.');
    const ids = new Set(s.printers.map((p) => p.id));
    for (const [id, c] of cards) if (!ids.has(id)) { c.root.remove(); cards.delete(id); }
    for (const p of s.printers) show(p, old);
    document.getElementById('queue').textContent = s.queued ? s.queued + (s.queued === 1 ? ' job' : ' jobs') + ' waiting in the queue' : '';
  } catch {
    if (++fails >= 2) say('No connection to MeshSlice Studio. What you see below may be old. Check that the computer is on with MeshSlice Studio running. With Tailscale, check that both devices are signed in to Tailscale. With an unencrypted link, both devices must be on the same network.');
  }
}
async function pictures() {
  for (const [id, c] of cards) {
    if (!c.active) continue;
    try {
      const r = await ask('/api/camera?printer=' + encodeURIComponent(id));
      if (!r.ok) { c.img.hidden = true; continue; }
      const next = URL.createObjectURL(await r.blob());
      const last = c.img.src; c.img.src = next; c.img.hidden = !c.active;
      if (last) URL.revokeObjectURL(last);
    } catch { c.img.hidden = true; }
  }
}
async function every(ms, fn) { for (;;) { if (!document.hidden) await fn(); await new Promise((done) => setTimeout(done, ms)); } }
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
addEventListener('hashchange', () => location.reload());
if (!key) say('Open the full link from MeshSlice Studio, or scan the code there.');
else load().then(() => { every(3000, load); every(5000, pictures); });
`;

const hash = (s: string) => `'sha256-${crypto.createHash('sha256').update(s).digest('base64')}'`;

export const PHONE_PAGE_CSP = `default-src 'none'; script-src ${hash(JS)}; style-src ${hash(CSS)}; img-src blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

export const PHONE_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>MeshSlice Studio printers</title>
<style>${CSS}</style>
</head>
<body><main>
<h1>Printers</h1>
<div id="note" class="warn" hidden></div>
<div id="list"></div>
<div id="queue" class="muted"></div>
</main>
<script>${JS}</script>
</body></html>
`;
