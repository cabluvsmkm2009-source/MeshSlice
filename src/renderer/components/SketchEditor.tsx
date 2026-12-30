import { SketchBar } from './sketch/SketchBar';
import { SketchSide } from './sketch/SketchSide';
import { RuleSigns, SketchSizes } from './sketch/SketchLabels';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
import { drag, drawSpline, isDimension, measure, pointOf, setDimension, type Dimension, type Spot } from '../../core/sketchEdit';
import { useStore } from '../store';
import { drawStep, TOOLS, clean, ghostOf, gridStep, near, path, round, snapTo, type DrawTool } from './sketch/sketch-view';

type Box = { x: number; y: number; w: number; h: number };

function GridLines({ box, grid }: { box: Box; grid: number }) {
  const grids: React.ReactNode[] = [];
  for (const step of [grid, grid * (String(grid).includes('5') ? 2 : 5)]) {
    const d: string[] = [];
    for (let x = Math.ceil(box.x / step) * step; x < box.x + box.w; x += step) d.push(`M${x} ${box.y}v${box.h}`);
    for (let y = Math.ceil(box.y / step) * step; y < box.y + box.h; y += step) d.push(`M${box.x} ${y}h${box.w}`);
    grids.push(<path key={step} d={d.join('')} className="sketch-grid" />);
  }
  return <>{grids}</>;
}

/** Undo and redo inside the sketch editor. */
function useSketchHistory(sketch: Sketch, setDraft: (patch: { sketch: Sketch }) => void, onChange: () => void) {
  const [past, setPast] = useState<Sketch[]>([]);
  const [future, setFuture] = useState<Sketch[]>([]);
  /** Make `before` the state that Undo goes back to. */
  const remember = (before: Sketch) => {
    setPast((p) => [...p.slice(-99), before]);
    setFuture([]);
  };
  const commit = (next: Sketch) => {
    if (next === sketch) return;
    remember(sketch);
    onChange();
    setDraft({ sketch: next });
  };
  const undo = () => {
    const last = past[past.length - 1];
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
  return { past, future, commit, undo, redo, remember };
}

/** Full-window editor for one sketch step. Changes stay in the draft until Finish builds the part. */
export function SketchEditor() {
  const draft = useStore((s) => s.cadDraft)!;
  const setDraft = useStore((s) => s.setDraft);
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
  const { past, future, commit, undo, redo, remember } = useSketchHistory(sketch, setDraft, () => setError(null));
  const dragging = useRef<{ id: string; from: Pt2; start: Sketch; moved: boolean } | { pan: Pt2; view: { x: number; y: number } } | null>(
    null,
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

  const stopDrawing = () => {
    if (tool === 'spline' && spots.length >= 2) commit(drawSpline(sketch, spots, false));
    setSpots([]);
  };

  const draw = (spot: Spot) => {
    const step = drawStep(tool, sketch, spots, spot);
    if (step.sketch) commit(step.sketch);
    setSpots(step.spots);
  };

  const undoStep = () => {
    setSpots([]);
    undo();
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

  // One listener that always sees the newest state.
  const onKey = useRef<(e: KeyboardEvent) => void>(() => undefined);
  onKey.current = (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    const key = e.key.toLowerCase();
    if (e.metaKey || e.ctrlKey) {
      if (key !== 'z' && key !== 'y') return;
      e.preventDefault();
      if (key === 'y' || e.shiftKey) redo();
      else undoStep();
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
      draw(snapTo(toSketch(ev), { sketch, spots, backdrop: draft.backdrop, tool, mm, grid }));
      return;
    }
    if (ev.button === 0) setPicked([]);
    svgRef.current!.setPointerCapture(ev.pointerId);
    dragging.current = { pan: [ev.clientX, ev.clientY], view };
  };
  const onMove = (ev: React.PointerEvent) => {
    const d = dragging.current;
    if (!d) {
      setCursor(tool === 'select' ? null : snapTo(toSketch(ev), { sketch, spots, backdrop: draft.backdrop, tool, mm, grid }));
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
      remember(d.start);
    }
    const onPoint = d.start.points.some((p) => p.id === d.id);
    const goal: Pt2 = onPoint ? [clean(round(to[0], grid / 2)), clean(round(to[1], grid / 2))] : to;
    setDraft({ sketch: drag(d.start, d.id, onPoint ? pointOf(d.start, d.id) : d.from, goal) });
  };

  const ghost = ghostOf(tool, spots, cursor);
  const status = !sketch.entities.length
    ? 'Empty sketch'
    : !profiles.length
      ? 'Open outline: close it to build a shape'
      : freedom === 0
        ? 'Closed and fully defined'
        : `Closed. ${freedom} ${freedom === 1 ? 'size or position is' : 'sizes or positions are'} still free`;
  const wrong = error ?? buildError?.text;
  const closed = profiles.length > 0;

  return (
    <div className="sketch-editor" role="dialog" aria-label="Sketch editor">
      <div className="sketch-main">
        <SketchBar
          tool={tool}
          setTool={setTool}
          setSpots={setSpots}
          past={past}
          future={future}
          undoStep={undoStep}
          redo={redo}
          fit={fit}
        />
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
          <GridLines box={box} grid={grid} />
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
          <RuleSigns sketch={sketch} samples={samples} picked={picked} tool={tool} mm={mm} pick={pick} />
        </svg>
        {/* Sizes are HTML on top of the drawing, so they can be typed in place. */}
        <SketchSizes
          sketch={sketch}
          samples={samples}
          picked={picked}
          mm={mm}
          box={box}
          sizing={sizing}
          setSizing={setSizing}
          applySize={applySize}
          pick={pick}
        />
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
      <SketchSide
        lines={lines}
        points={points}
        picked={picked}
        setPicked={setPicked}
        commit={commit}
        setError={setError}
        addSize={addSize}
        remove={remove}
        wrong={wrong}
        closed={closed}
      />
    </div>
  );
}
