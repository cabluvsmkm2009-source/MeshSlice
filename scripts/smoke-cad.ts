// CAD part of the smoke check: draw a bracket with the mouse in the sketch editor, add holes and rounded
// edges, change its first sketch, and read the exported STEP file back with the other STEP reader.
import type { connectCdp } from './cdp';
import { poll, sleep } from './cdp';

type Cdp = Awaited<ReturnType<typeof connectCdp>>;
type Shot = (name: string) => Promise<void>;

export async function checkCad(cdp: Cdp, report: (ok: boolean, label: string, detail: string) => void, shot: Shot = async () => undefined) {
  const { evaluate } = cdp;

  const mouse = async (x: number, y: number, modifiers = 0) => {
    const at = { x, y, button: 'left', clickCount: 1, modifiers };
    await cdp.send('Input.dispatchMouseEvent', { ...at, type: 'mouseMoved', button: 'none' });
    await cdp.send('Input.dispatchMouseEvent', { ...at, type: 'mousePressed' });
    await cdp.send('Input.dispatchMouseEvent', { ...at, type: 'mouseReleased' });
    await sleep(40);
  };
  const type = async (text: string) => {
    await cdp.send('Input.insertText', { text });
    for (const t of ['rawKeyDown', 'char', 'keyUp']) {
      await cdp.send('Input.dispatchKeyEvent', {
        type: t,
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        text: t === 'char' ? '\r' : undefined,
      });
    }
    await sleep(60);
  };
  const center = `(el) => { const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }`;
  const press = async (label: string) => {
    const at = await evaluate<[number, number] | null>(`(() => {
      const b = [...document.querySelectorAll('button')].filter((x) => x.offsetParent && !x.disabled);
      const el = b.find((x) => x.textContent.trim() === ${JSON.stringify(label)});
      el?.scrollIntoView({ block: 'nearest' });
      return el ? (${center})(el) : null;
    })()`);
    if (!at) throw new Error(`No button "${label}".`);
    await mouse(...at);
  };
  /** Click a place of the sketch, in mm. */
  const canvas = async (x: number, y: number, modifiers = 0) => {
    const at = await evaluate<[number, number]>(`(() => {
      const svg = document.querySelector('.sketch-canvas');
      const p = new DOMPoint(${x}, ${-y}).matrixTransform(svg.getScreenCTM());
      return [p.x, p.y];
    })()`);
    await mouse(at[0], at[1], modifiers);
  };
  const state = () =>
    evaluate<{ size: number[]; steps: string[]; genus: number; error: string | null; editing: boolean }>(`(() => {
      const s = window.__store.getState();
      const o = s.objects.find((x) => x.id === s.selectedId);
      const b = o?.manifold.boundingBox();
      return {
        size: b ? [0, 1, 2].map((k) => Math.round((b.max[k] - b.min[k]) * 1000) / 1000) : [],
        steps: o?.cad?.features.map((f) => f.kind) ?? [],
        genus: o ? o.manifold.genus() : -1,
        error: s.cadError?.text ?? null,
        editing: !!s.cadDraft,
      };
    })()`);
  const settled = () => poll(() => evaluate<boolean>(`!window.__store.getState().cadBusy`), 60_000);

  await evaluate(`window.__store.getState().openSketch('new')`);
  await evaluate(`window.__store.getState().setDraft({ sketch: { points: [], entities: [], constraints: [] } })`);
  await sleep(300);
  await press('Fit view');
  await press('Line');
  const corners = [
    [0, 0],
    [40, 0],
    [40, 10],
    [10, 10],
    [10, 30],
    [0, 30],
    [0, 0],
  ];
  for (const [x, y] of corners) await canvas(x, y);
  await shot('cad-outline.png');
  await press('Select');
  // Give four sides their real size: pick the side, press Size, type the number.
  for (const [x, y, size] of [
    [22, 0, 50],
    [50, 4, 6],
  ]) {
    await canvas(x, y);
    await press('Size');
    await type(String(size));
  }
  await press('Fit view');
  const sides = await evaluate<{ top: [number, number]; left: [number, number] }>(`(() => {
    const s = window.__store.getState().cadDraft.step.sketch;
    const mid = (i) => { const e = s.entities[i]; const [a, b] = [e.a, e.b].map((id) => s.points.find((p) => p.id === id)); return [(a.x * 2 + b.x) / 3, (a.y * 2 + b.y) / 3]; };
    return { top: mid(4), left: mid(5) };
  })()`);
  await canvas(...sides.top);
  await press('Size');
  await type('6');
  await canvas(...sides.left);
  await press('Size');
  await type('40');
  await press('Fit view');
  await shot('cad-sketch.png');
  const status = await evaluate<string>(`document.querySelector('.sketch-status').innerText`);
  report(status.includes('fully defined'), 'draw a sketch with the mouse', status.split('\n')[0]);

  await press('Front (XZ)');
  await press('Finish');
  await poll(async () => !(await state()).editing, 60_000);
  let now = await state();
  report(now.size.join() === '50,20,40', 'build a CAD part', `${now.size.join(' × ')} mm ${now.error ?? ''}`);

  // Pick places on the part the way a click in the 3D view reports them.
  const add = async (pick: string, step: string) => {
    await evaluate(`(async () => {
      const st = window.__store;
      const o = st.getState().objects.find((x) => x.id === st.getState().selectedId);
      const b = o.manifold.boundingBox();
      const at = (x, y, z) => [o.position[0] + b.min[0] + x, o.position[1] + b.min[1] + y, o.position[2] + z];
      st.setState({ directSelection: { token: 1, objectId: o.id, objectName: o.name, ...(${pick}) } });
      await st.getState().addCadStep(${step});
    })()`);
    await settled();
  };
  const hole = `{ kind: 'hole', diameter: 5, depth: 5, through: true, head: 'counterbore', headDiameter: 9, headDepth: 2 }`;
  const edge = (...e: string[]) => `{ kind: 'edge', edges: [${e.join()}] }`;
  await add(`{ kind: 'face', normal: [0, 0, 1], point: at(22, 10, 6) }`, hole);
  await add(`{ kind: 'face', normal: [0, 0, 1], point: at(38, 10, 6) }`, hole);
  await add(edge('{ a: at(6, 5, 6), b: at(6, 15, 6) }'), `{ kind: 'round', size: 4 }`);
  await add(edge('{ a: at(50, 0, 2), b: at(50, 0, 4) }', '{ a: at(50, 20, 2), b: at(50, 20, 4) }'), `{ kind: 'round', size: 4 }`);
  now = await state();
  report(
    now.steps.join() === 'solid,hole,hole,round,round' && now.genus === 2,
    'add holes and rounded edges',
    `${now.steps.join(', ')} ${now.error ?? ''}`,
  );
  await shot('cad-part.png');

  await evaluate(
    `(() => { const s = window.__store.getState(); const o = s.objects.find((x) => x.id === s.selectedId); return s.openSketch({ featureId: o.cad.features[0].id }); })()`,
  );
  await sleep(300);
  await press('50');
  await type('70');
  await press('Finish');
  await poll(async () => !(await state()).editing, 60_000);
  now = await state();
  report(
    now.size.join() === '70,20,40' && now.genus === 2 && !now.error,
    'change the first sketch',
    `${now.size.join(' × ')} mm, ${now.genus} holes ${now.error ?? ''}`,
  );
  // The history panel lists the steps, and a step opens with its sizes.
  await press('CAD');
  await sleep(200);
  const names = await evaluate<string[]>(`[...document.querySelectorAll('.cad-step-name')].map((e) => e.textContent)`);
  if (names[1]) await press(names[1]);
  await press('Pick a face or edges');
  report(names.length === 5, 'show the history', names.join(' | '));
  await shot('cad-changed.png');

  const step = await evaluate<{ solids: number; round: number; read: number; error?: string }>(`(async () => {
    const s = window.__store.getState();
    const o = s.objects.find((x) => x.id === s.selectedId);
    const res = await window.api.exportCad([{ name: o.name, color: o.color, features: o.cad.features }]);
    if (!res.ok) return { solids: 0, round: 0, read: 0, error: res.error };
    const back = await window.api.parseStep('bracket.step', new TextEncoder().encode(res.text));
    const count = (w) => res.text.split(w + '(').length - 1;
    return { solids: count('MANIFOLD_SOLID_BREP'), round: count('CYLINDRICAL_SURFACE'), read: back.parts?.length ?? 0, error: back.error };
  })()`);
  report(
    step.solids === 1 && step.round === 7 && step.read === 1,
    'export a clean STEP solid',
    `${step.solids} solid, ${step.round} round faces ${step.error ?? ''}`,
  );
}
