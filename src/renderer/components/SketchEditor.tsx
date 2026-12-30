import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { featureLabel } from '../../core/cadPart';
import {
  addSketchConstraint,
  removeSketchEntity,
  sampleEntity,
  sketchFreedom,
  sketchProfiles,
  type Pt2,
  type Sketch,
  type SketchConstraint,
} from '../../core/sketch';
import {
  arcThrough,
  drag,
  drawArc,
  drawCircle,
  drawLine,
  drawRectangle,
  drawSpline,
  isDimension,
  joinPoints,
  measure,
  pointOf,
  setDimension,
  type Dimension,
  type Spot,
} from '../../core/sketchEdit';
import { useStore } from '../store';
import { SketchStepFields } from './SketchStepFields';

type DrawTool = 'select' | 'line' | 'rectangle' | 'circle' | 'arc' | 'spline';

const TOOLS: { id: DrawTool; label: string; key: string; hint: string }[] = [
  { id: 'select', label: 'Select', key: 'v', hint: 'Click lines or points to pick them. Drag to move them. Click a size to change it.' },
  {
    id: 'line',
    label: 'Line',
    key: 'l',
    hint: 'Click the corners one after another. Click the first corner to close the outline. Press Esc to stop.',
  },
  { id: 'rectangle', label: 'Rectangle', key: 'r', hint: 'Click two opposite corners.' },
  { id: 'circle', label: 'Circle', key: 'c', hint: 'Click the centre, then the edge.' },
  { id: 'arc', label: 'Arc', key: 'a', hint: 'Click the start, the end, and a place on the arc.' },
  {
    id: 'spline',
    label: 'Curve',
    key: 's',
    hint: 'Click places on the curve. Press Enter to finish, or click the first place to close it.',
  },
];

const RULES: { kind: SketchConstraint['kind']; label: string; sign: string; lines: 1 | 2; title: string }[] = [
  { kind: 'horizontal', label: 'Level', sign: 'H', lines: 1, title: 'Keep the picked lines level' },
  { kind: 'vertical', label: 'Upright', sign: 'V', lines: 1, title: 'Keep the picked lines upright' },
  { kind: 'parallel', label: 'Parallel', sign: '∥', lines: 2, title: 'Pick two lines' },
  { kind: 'perpendicular', label: 'Square', sign: '⟂', lines: 2, title: 'Pick two lines that meet at 90°' },
  { kind: 'equal', label: 'Equal', sign: '=', lines: 2, title: 'Pick two lines or two circles of the same size' },
  { kind: 'tangent', label: 'Tangent', sign: 'T', lines: 2, title: 'Pick a line and a circle or arc that touch smoothly' },
];

const round = (v: number, step: number) => Math.round(v / step) * step;
const clean = (v: number) => Math.round(v * 1000) / 1000 + 0;
const near = (a: Pt2, b: Pt2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const path = (pts: Pt2[]) => pts.map(([x, y]) => `${x},${-y}`).join(' ');

/** Smallest round grid step that is at least 10 pixels wide. */
function gridStep(mmPerPx: number): number {
  for (const step of [0.1, 0.5, 1, 5, 10, 50, 100]) if (step / mmPerPx >= 10) return step;
  return 500;
}

/** Full-window editor for one sketch step. Changes stay in the draft until Finish builds the part. */
export function SketchEditor() {
  const draft = useStore((s) => s.cadDraft)!;
  const setDraft = useStore((s) => s.setDraft);
  const closeSketch = useStore((s) => s.closeSketch);
  const finishSketch = useStore((s) => s.finishSketch);
  const busy = useStore((s) => s.cadBusy);
  const buildError = useStore((s) => s.cadError);
  const { sketch } = draft.step;

  const svgRef = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  /** Centre of the view in sketch coordinates and its scale. */
  const [view, setView] = useState({ x: 0, y: 0, mm: 0 });
  const [tool, setTool] = useState<DrawTool>(sketch.entities.length ? 'select' : 'line');
  const [spots, setSpots] = useState<Spot[]>([]);
  const [cursor, setCursor] = useState<Spot | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [sizing, setSizing] = useState<{ id: string; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [past, setPast] = useState<Sketch[]>([]);
  const [future, setFuture] = useState<Sketch[]>([]);
  const dragging = useRef<{ id: string; from: Pt2; start: Sketch; moved: boolean } | { pan: Pt2; view: { x: number; y: number } } | null>(
    null,
  );

  const commit = useCallback(
    (next: Sketch) => {
      if (next === sketch) return;
      setPast((p) => [...p.slice(-99), sketch]);
      setFuture([]);
      setError(null);
      setDraft({ sketch: next });
    },
    [sketch, setDraft],
  );

  const fit = useCallback(() => {
    const el = svgRef.current;
    if (!el) return;
    const pts: Pt2[] = [...sketch.entities.flatMap((e) => sampleEntity(sketch, e)), ...draft.backdrop.flat()];
    if (!pts.length) pts.push([-40, -30], [40, 30]);
    const [xs, ys] = [pts.map((p) => p[0]), pts.map((p) => p[1])];
    const [x0, x1, y0, y1] = [Math.min(...xs, 0), Math.max(...xs, 0), Math.min(...ys, 0), Math.max(...ys, 0)];
    const mm = Math.max((x1 - x0 || 10) / el.clientWidth, (y1 - y0 || 10) / el.clientHeight) * 1.4;
    setView({ x: (x0 + x1) / 2, y: (y0 + y1) / 2, mm });
  }, [sketch, draft.backdrop]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: fit only when the editor opens; after that the view belongs to the user.
  useLayoutEffect(() => {
    const el = svgRef.current!;
    const measureBox = () => setSize({ w: el.clientWidth || 800, h: el.clientHeight || 600 });
    measureBox();
    fit();
    const watch = new ResizeObserver(measureBox);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const mm = view.mm || 0.15;
  const grid = gridStep(mm);
  const box = { x: view.x - (size.w * mm) / 2, y: -view.y - (size.h * mm) / 2, w: size.w * mm, h: size.h * mm };

  const samples = useMemo(() => sketch.entities.map((e) => ({ e, pts: sampleEntity(sketch, e) })), [sketch]);
  const freedom = useMemo(() => sketchFreedom(sketch), [sketch]);
  const profiles = useMemo(() => sketchProfiles(sketch), [sketch]);

  const toSketch = (ev: { clientX: number; clientY: number }): Pt2 => {
    const r = svgRef.current!.getBoundingClientRect();
    return [box.x + (ev.clientX - r.left) * mm, -(box.y + (ev.clientY - r.top) * mm)];
  };

  /** Nearest useful place: a point of the sketch, a corner of the face, a level or upright line, or the grid. */
  const snap = (raw: Pt2): Spot => {
    const reach = 9 * mm;
    const byDistance = <T,>(list: T[], at: (t: T) => Pt2) =>
      list
        .map((t) => ({ t, d: near(at(t), raw) }))
        .filter((x) => x.d < reach)
        .sort((a, b) => a.d - b.d)[0]?.t;
    // Places of the shape that is being drawn come first, so an outline can close on its first corner.
    const own = byDistance(spots, (s) => s.at);
    if (own) return own;
    const point = byDistance(sketch.points, (p) => [p.x, p.y]);
    if (point) return { at: [point.x, point.y], id: point.id };
    const corner = byDistance([[0, 0] as Pt2, ...draft.backdrop.flatMap((l) => [l[0], l[l.length - 1]])], (p) => p);
    if (corner) return { at: [clean(corner[0]), clean(corner[1])] };
    const at: Pt2 = [clean(round(raw[0], grid)), clean(round(raw[1], grid))];
    const last = spots[spots.length - 1]?.at;
    if (tool === 'line' && last) {
      if (Math.abs(raw[1] - last[1]) < reach) at[1] = last[1];
      else if (Math.abs(raw[0] - last[0]) < reach) at[0] = last[0];
    }
    return { at };
  };

  const stopDrawing = () => {
    if (tool === 'spline' && spots.length >= 2) commit(drawSpline(sketch, spots, false));
    setSpots([]);
  };

  const draw = (spot: Spot) => {
    const [first, second] = spots;
    if (tool === 'line') {
      const last = spots[spots.length - 1];
      if (!last) return setSpots([spot]);
      if (near(last.at, spot.at) < 1e-6) return setSpots([]);
      const next = drawLine(sketch, last, spot);
      const e = next.entities[next.entities.length - 1];
      if (e?.kind !== 'line') return;
      commit(next);
      // The chain goes on from the real points, so the outline is closed exactly.
      const start: Spot = { at: first.at, id: spots.length === 1 ? e.a : first.id };
      const end: Spot = { at: pointOf(next, e.b), id: e.b };
      return setSpots(e.b === start.id ? [] : [start, end]);
    }
    if (tool === 'spline') {
      if (spots.length >= 3 && spot === first) {
        commit(drawSpline(sketch, spots, true));
        return setSpots([]);
      }
      return setSpots(spots.includes(spot) ? spots : [...spots, spot]);
    }
    if (!first) return setSpots([spot]);
    if (tool === 'rectangle') commit(drawRectangle(sketch, first, spot));
    else if (tool === 'circle') commit(drawCircle(sketch, first, spot.at));
    else if (!second) return setSpots([first, spot]);
    else commit(drawArc(sketch, first, second, spot.at));
    setSpots([]);
  };

  const undo = () => {
    const last = past[past.length - 1];
    setSpots([]);
    if (!last) return;
    setPast(past.slice(0, -1));
    setFuture([sketch, ...future]);
    setDraft({ sketch: last });
  };
  const redo = () => {
    const [next, ...rest] = future;
    if (!next) return;
    setFuture(rest);
    setPast([...past, sketch]);
    setDraft({ sketch: next });
  };

  const lines = picked.filter((id) => sketch.entities.some((e) => e.id === id));
  const points = picked.filter((id) => sketch.points.some((p) => p.id === id));

  const remove = () => {
    let next = sketch;
    for (const id of lines) next = removeSketchEntity(next, id);
    next = { ...next, constraints: next.constraints.filter((c) => !picked.includes(c.id)) };
    commit(next);
    setPicked([]);
  };

  const pick = (id: string, more: boolean) => {
    setError(null);
    setPicked((cur) => (more ? (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]) : [id]));
  };

  const addRule = (rule: (typeof RULES)[number]) => {
    let next = sketch;
    const targets = rule.lines === 2 ? [{ entity: lines[0], other: lines[1] }] : lines.map((entity) => ({ entity }));
    for (const t of targets) {
      const res = addSketchConstraint(next, rule.kind, t);
      if (res.error) return setError(res.error);
      next = res.sketch;
    }
    commit(next);
  };

  const addSize = (kind?: 'hdistance' | 'vdistance' | 'angle') => {
    const e = sketch.entities.find((x) => x.id === lines[0]);
    const ends = e?.kind === 'line' ? { a: e.a, b: e.b } : { a: points[0], b: points[1] };
    const m = measure(sketch, { entity: lines[0], ...ends });
    if (!m) return setError('Pick a line, a circle, an arc or two points first.');
    let target: Parameters<typeof addSketchConstraint>[2] = m;
    let what: SketchConstraint['kind'] = m.kind;
    if (kind && m.a && m.b) {
      const [p, q] = [pointOf(sketch, m.a), pointOf(sketch, m.b)];
      what = kind;
      target =
        kind === 'angle'
          ? { entity: lines[0], value: (Math.atan2(q[1] - p[1], q[0] - p[0]) * 180) / Math.PI }
          : { ...m, value: Math.abs(kind === 'hdistance' ? q[0] - p[0] : q[1] - p[1]) };
    }
    const res = addSketchConstraint(sketch, what, target);
    if (res.error) return setError(res.error);
    commit(res.sketch);
    // The new size opens for typing, with the measured value in it.
    const c = res.sketch.constraints[res.sketch.constraints.length - 1] as Dimension;
    setSizing({ id: c.id, text: String(clean(c.value)) });
  };

  const applySize = () => {
    if (!sizing) return;
    const c = sketch.constraints.find((x) => x.id === sizing.id);
    const value = Number(sizing.text.replace(',', '.'));
    setSizing(null);
    if (!c || !isDimension(c) || value === clean(c.value)) return;
    const res = setDimension(sketch, sizing.id, sizing.text.trim() ? value : NaN);
    if (res.error) setError(res.error);
    else commit(res.sketch);
  };

  const patchPicked = () => {
    const on = lines.every((id) => sketch.entities.find((e) => e.id === id)?.construction);
    commit({ ...sketch, entities: sketch.entities.map((e) => (lines.includes(e.id) ? { ...e, construction: !on } : e)) });
  };
  const pinPoints = () => {
    const on = points.every((id) => sketch.points.find((p) => p.id === id)?.fixed);
    commit({ ...sketch, points: sketch.points.map((p) => (points.includes(p.id) ? { ...p, fixed: !on } : p)) });
  };
  const join = () => {
    const [a, b] = points.map((id) => sketch.points.find((p) => p.id === id)!);
    const [keep, drop] = b.fixed ? [b, a] : [a, b];
    const res = joinPoints(sketch, keep.id, drop.id);
    if (res.error) return setError(res.error);
    commit(res.sketch);
    setPicked([keep.id]);
  };

  // One listener that always sees the newest state.
  const onKey = useRef<(e: KeyboardEvent) => void>(() => undefined);
  onKey.current = (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    const key = e.key.toLowerCase();
    if (e.metaKey || e.ctrlKey) {
      if (key !== 'z' && key !== 'y') return;
      e.preventDefault();
      if (key === 'y' || e.shiftKey) redo();
      else undo();
      return;
    }
    const next = TOOLS.find((t) => t.key === key);
    if (next) {
      setSpots([]);
      setTool(next.id);
    } else if (key === 'd') addSize();
    else if (key === 'enter') stopDrawing();
    else if (key === 'escape') {
      if (spots.length) stopDrawing();
      else if (tool !== 'select') setTool('select');
      else setPicked([]);
    } else if (key === 'delete' || key === 'backspace') remove();
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const listen = (e: KeyboardEvent) => onKey.current(e);
    window.addEventListener('keydown', listen);
    return () => window.removeEventListener('keydown', listen);
  }, []);

  // React adds wheel listeners as passive, and those cannot stop the page zoom.
  const onWheel = useRef<(e: WheelEvent) => void>(() => undefined);
  onWheel.current = (e) => {
    e.preventDefault();
    const at = toSketch(e);
    const next = Math.min(5, Math.max(0.002, mm * Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * 0.006)));
    const k = next / mm;
    setView({ x: at[0] + (view.x - at[0]) * k, y: at[1] + (view.y - at[1]) * k, mm: next });
  };
  useEffect(() => {
    const el = svgRef.current!;
    const listen = (e: WheelEvent) => onWheel.current(e);
    el.addEventListener('wheel', listen, { passive: false });
    return () => el.removeEventListener('wheel', listen);
  }, []);

  const grab = (id: string) => (ev: React.PointerEvent) => {
    if (tool !== 'select' || ev.button !== 0) return;
    ev.stopPropagation();
    // The click only ends typing a size; leaving the field applies it.
    if (sizing) return;
    svgRef.current!.setPointerCapture(ev.pointerId);
    pick(id, ev.shiftKey || ev.metaKey || ev.ctrlKey);
    dragging.current = { id, from: toSketch(ev), start: sketch, moved: false };
  };

  const onDown = (ev: React.PointerEvent) => {
    if (sizing) return;
    if (tool !== 'select' && ev.button === 0) {
      draw(snap(toSketch(ev)));
      return;
    }
    if (ev.button === 0) setPicked([]);
    svgRef.current!.setPointerCapture(ev.pointerId);
    dragging.current = { pan: [ev.clientX, ev.clientY], view };
  };
  const onMove = (ev: React.PointerEvent) => {
    const d = dragging.current;
    if (!d) {
      setCursor(tool === 'select' ? null : snap(toSketch(ev)));
      return;
    }
    if ('pan' in d) {
      setView({ ...view, x: d.view.x - (ev.clientX - d.pan[0]) * mm, y: d.view.y + (ev.clientY - d.pan[1]) * mm });
      return;
    }
    const to = toSketch(ev);
    // A small shake during a click is not a drag.
    if (!d.moved && near(d.from, to) < 4 * mm) return;
    if (!d.moved) {
      d.moved = true;
      setPast((p) => [...p.slice(-99), d.start]);
      setFuture([]);
    }
    const onPoint = d.start.points.some((p) => p.id === d.id);
    const goal: Pt2 = onPoint ? [clean(round(to[0], grid / 2)), clean(round(to[1], grid / 2))] : to;
    setDraft({ sketch: drag(d.start, d.id, onPoint ? pointOf(d.start, d.id) : d.from, goal) });
  };

  const ghost: Pt2[] | null = (() => {
    if (!cursor || !spots.length) return null;
    const [a, b] = spots;
    const c = cursor.at;
    if (tool === 'line') return [spots[spots.length - 1].at, c];
    if (tool === 'rectangle') return [a.at, [c[0], a.at[1]], c, [a.at[0], c[1]], a.at];
    if (tool === 'spline') {
      const s = drawSpline({ points: [], entities: [], constraints: [] }, [...spots, { at: c }], false);
      return s.entities.length ? sampleEntity(s, s.entities[0]) : null;
    }
    const s =
      tool === 'circle'
        ? drawCircle({ points: [], entities: [], constraints: [] }, { at: a.at }, c)
        : b && arcThrough(a.at, b.at, c)
          ? drawArc({ points: [], entities: [], constraints: [] }, { at: a.at }, { at: b.at }, c)
          : null;
    return s?.entities.length ? sampleEntity(s, s.entities[0]) : [a.at, c];
  })();

  /** A place on a line or curve. Rule signs stand at a quarter, so they do not cover the size in the middle. */
  const along = (id: string, t: number): Pt2 => {
    const pts = samples.find((s) => s.e.id === id)?.pts ?? [[0, 0]];
    if (pts.length !== 2) return pts[Math.floor(pts.length * t * 0.25)];
    return [pts[0][0] + (pts[1][0] - pts[0][0]) * t, pts[0][1] + (pts[1][1] - pts[0][1]) * t];
  };
  /** Place of a size label: beside the middle of what it measures. */
  const labelAt = (c: Dimension): Pt2 => {
    if (c.kind === 'radius' || c.kind === 'angle') {
      const m = along(c.entity, 0.5);
      return [m[0] + 16 * mm, m[1] + (c.kind === 'angle' ? 26 : 12) * mm];
    }
    const [a, b] = [pointOf(sketch, c.a), pointOf(sketch, c.b)];
    const m: Pt2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const l = near(a, b) || 1;
    // Outside of the sketch, as seen from the middle of all points.
    const mid = sketch.points.reduce((s, p) => [s[0] + p.x / sketch.points.length, s[1] + p.y / sketch.points.length] as Pt2, [
      0, 0,
    ] as Pt2);
    const n: Pt2 = c.kind === 'hdistance' ? [0, 1] : c.kind === 'vdistance' ? [1, 0] : [-(b[1] - a[1]) / l, (b[0] - a[0]) / l];
    const side = n[0] * (m[0] - mid[0]) + n[1] * (m[1] - mid[1]) < 0 ? -1 : 1;
    return [m[0] + n[0] * side * 18 * mm, m[1] + n[1] * side * 18 * mm];
  };
  const sizeText = (c: Dimension) => `${c.kind === 'radius' ? 'R' : ''}${clean(c.value)}${c.kind === 'angle' ? '°' : ''}`;

  const grids: React.ReactNode[] = [];
  for (const step of [grid, grid * (String(grid).includes('5') ? 2 : 5)]) {
    const d: string[] = [];
    for (let x = Math.ceil(box.x / step) * step; x < box.x + box.w; x += step) d.push(`M${x} ${box.y}v${box.h}`);
    for (let y = Math.ceil(box.y / step) * step; y < box.y + box.h; y += step) d.push(`M${box.x} ${y}h${box.w}`);
    grids.push(<path key={step} d={d.join('')} className="sketch-grid" />);
  }

  const status = !sketch.entities.length
    ? 'Empty sketch'
    : !profiles.length
      ? 'Open outline: close it to build a shape'
      : freedom === 0
        ? 'Closed and fully defined'
        : `Closed. ${freedom} ${freedom === 1 ? 'size or position is' : 'sizes or positions are'} still free`;
  const wrong = error ?? buildError?.text;

  return (
    <div className="sketch-editor" role="dialog" aria-label="Sketch editor">
      <div className="sketch-main">
        <div className="sketch-bar">
          <div className="seg compact" role="group" aria-label="Drawing tools">
            {TOOLS.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`seg-btn ${tool === t.id ? 'active' : ''}`}
                aria-pressed={tool === t.id}
                title={`${t.hint} (${t.key.toUpperCase()})`}
                onClick={() => {
                  setSpots([]);
                  setTool(t.id);
                }}
              >
                {t.label}
              </button>
            ))}
          </div>
          <button type="button" className="btn" disabled={!past.length} onClick={undo}>
            Undo
          </button>
          <button type="button" className="btn" disabled={!future.length} onClick={redo}>
            Redo
          </button>
          <button type="button" className="btn" onClick={fit}>
            Fit view
          </button>
        </div>
        {/* biome-ignore lint/a11y/noSvgWithoutTitle: a title would show as a tooltip over the drawing. */}
        <svg
          ref={svgRef}
          className={`sketch-canvas ${tool === 'select' ? '' : 'drawing'}`}
          viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`}
          preserveAspectRatio="none"
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={() => (dragging.current = null)}
          onPointerLeave={() => setCursor(null)}
          onDoubleClick={stopDrawing}
        >
          {grids}
          <line x1={box.x} x2={box.x + box.w} y1={0} y2={0} className="sketch-axis x" />
          <line y1={box.y} y2={box.y + box.h} x1={0} x2={0} className="sketch-axis y" />
          {profiles.map((p, i) => (
            <path key={i} className="sketch-fill" fillRule="evenodd" d={[p.outer, ...p.holes].map((l) => `M${path(l.points)}Z`).join('')} />
          ))}
          {draft.backdrop.map((l, i) => (
            <polyline key={i} points={path(l)} className="sketch-backdrop" />
          ))}
          {samples.map(({ e, pts }) => (
            <g key={e.id} data-entity={e.id} onPointerDown={grab(e.id)}>
              <polyline points={path(pts)} className="sketch-hit" />
              <polyline
                points={path(pts)}
                className={`sketch-line ${picked.includes(e.id) ? 'picked' : ''} ${e.construction ? 'construction' : ''} ${freedom === 0 ? 'defined' : ''}`}
              />
            </g>
          ))}
          {sketch.points.map((p) => (
            <circle
              key={p.id}
              data-point={p.id}
              cx={p.x}
              cy={-p.y}
              r={(picked.includes(p.id) ? 5.5 : 4) * mm}
              className={`sketch-point ${picked.includes(p.id) ? 'picked' : ''} ${p.fixed ? 'fixed' : ''}`}
              onPointerDown={grab(p.id)}
            />
          ))}
          {ghost && <polyline points={path(ghost)} className="sketch-ghost" />}
          {cursor && <circle cx={cursor.at[0]} cy={-cursor.at[1]} r={(cursor.id ? 7 : 4) * mm} className="sketch-cursor" />}
          {sketch.constraints.map((c) => {
            if (isDimension(c)) return null;
            const rule = RULES.find((r) => r.kind === c.kind);
            if (!rule || !('entity' in c)) return null;
            return ['other' in c ? c.other : null, c.entity].map((id) => {
              if (!id) return null;
              // Several signs on one line stand next to each other.
              const before = sketch.constraints
                .slice(0, sketch.constraints.indexOf(c))
                .filter((x) => !isDimension(x) && 'entity' in x && (x.entity === id || ('other' in x && x.other === id))).length;
              const m = along(id, 0.25);
              return (
                <text
                  key={c.id + id}
                  x={m[0] + (9 + before * 12) * mm}
                  y={-m[1] + 14 * mm}
                  fontSize={11 * mm}
                  className={`sketch-sign ${picked.includes(c.id) ? 'picked' : ''}`}
                  onPointerDown={(ev) => {
                    if (tool !== 'select') return;
                    ev.stopPropagation();
                    pick(c.id, ev.shiftKey);
                  }}
                >
                  {rule.sign}
                  <title>{`${rule.label}. Click it and press Delete to remove it.`}</title>
                </text>
              );
            });
          })}
        </svg>
        {/* Sizes are HTML on top of the drawing, so they can be typed in place. */}
        <div className="sketch-sizes">
          {sketch.constraints.filter(isDimension).map((c) => {
            const at = labelAt(c);
            const style = { left: (at[0] - box.x) / mm, top: (-at[1] - box.y) / mm };
            return sizing?.id === c.id ? (
              <input
                key={c.id}
                className="sketch-size"
                style={style}
                autoFocus
                aria-label="Size in mm or degrees"
                value={sizing.text}
                onFocus={(e) => e.target.select()}
                onChange={(e) => setSizing({ id: c.id, text: e.target.value })}
                onBlur={applySize}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') applySize();
                  if (e.key === 'Escape') setSizing(null);
                }}
              />
            ) : (
              <button
                key={c.id}
                type="button"
                className={`sketch-size ${picked.includes(c.id) ? 'picked' : ''}`}
                style={style}
                title="Click to change this size. Shift-click to pick it, then press Delete to remove it."
                onClick={(e) => (e.shiftKey ? pick(c.id, true) : setSizing({ id: c.id, text: String(clean(c.value)) }))}
              >
                {sizeText(c)}
              </button>
            );
          })}
        </div>
        <div className="sketch-status">
          <span className={freedom === 0 && profiles.length ? 'ok' : ''}>{status}</span>
          <span className="muted">{TOOLS.find((t) => t.id === tool)!.hint}</span>
          {cursor && (
            <span className="muted">
              X {clean(cursor.at[0])} · Y {clean(cursor.at[1])}
            </span>
          )}
        </div>
      </div>
      <aside className="sketch-side">
        <h3>{draft.edit ? `Edit: ${featureLabel(draft.step)}` : draft.objectId ? 'New step' : 'New CAD part'}</h3>
        {wrong && (
          <p className="notice error small" role="alert">
            {wrong}
          </p>
        )}
        <div className="field-label">Size</div>
        <div className="row-actions">
          <button
            type="button"
            className="btn"
            onClick={() => addSize()}
            title="Length of a line, radius of a circle, or distance of two points (D)"
          >
            Size
          </button>
          <button type="button" className="btn" onClick={() => addSize('hdistance')} title="Distance along X only">
            Across
          </button>
          <button type="button" className="btn" onClick={() => addSize('vdistance')} title="Distance along Y only">
            Up
          </button>
          <button
            type="button"
            className="btn"
            disabled={lines.length !== 1}
            onClick={() => addSize('angle')}
            title="Angle of a line, measured from level"
          >
            Angle
          </button>
        </div>
        <div className="field-label">Rules</div>
        <div className="row-actions">
          {RULES.map((r) => (
            <button
              key={r.kind}
              type="button"
              className="btn"
              disabled={r.lines === 2 ? lines.length !== 2 : !lines.length}
              title={r.title}
              onClick={() => addRule(r)}
            >
              {r.label}
            </button>
          ))}
          <button
            type="button"
            className="btn"
            disabled={points.length !== 2}
            title="Pick two points to make one point of them"
            onClick={join}
          >
            Join
          </button>
          <button
            type="button"
            className="btn"
            disabled={!points.length}
            title="Hold the picked points in place, or let them go"
            onClick={pinPoints}
          >
            Pin
          </button>
          <button
            type="button"
            className="btn"
            disabled={!lines.length}
            title="Use the picked lines only as a guide, not as part of the shape"
            onClick={patchPicked}
          >
            Guide
          </button>
          <button type="button" className="btn" disabled={!picked.length} onClick={remove}>
            Delete
          </button>
        </div>
        <SketchStepFields draft={draft} setStep={setDraft} />
        <div className="sketch-finish">
          <button type="button" className="btn" onClick={closeSketch}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={busy || !profiles.length} onClick={() => void finishSketch()}>
            {busy ? 'Building…' : 'Finish'}
          </button>
        </div>
      </aside>
    </div>
  );
}
