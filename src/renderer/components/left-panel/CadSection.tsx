import { useMemo, useRef, useState } from 'react';
import { useStore } from '../../store';
import { CAD_OPERATIONS } from '../../../core/cad';
import {
  addSketchArc,
  addSketchConstraint,
  addSketchLine,
  addSketchSpline,
  circleSketch,
  emptySketch,
  rectangleSketch,
  removeSketchEntity,
  sampleEntity,
  solveSketch,
  updateSketchPoint,
  type Sketch,
  type SketchConstraint,
  type SketchEntity,
} from '../../../core/sketch';
import { NumField } from './controls';

export function CadSection() {
  const sketch = useStore((s) => s.sketch);
  const cadOp = useStore((s) => s.cadOp);
  const setSketch = useStore((s) => s.setSketch);
  const setCadOp = useStore((s) => s.setCadOp);
  const setCadKind = useStore((s) => s.setCadKind);
  const buildCad = useStore((s) => s.buildCad);
  const loadCadFromSelected = useStore((s) => s.loadCadFromSelected);
  const shellSelected = useStore((s) => s.shellSelected);
  const addThread = useStore((s) => s.addThread);
  const selected = useStore((s) => s.objects.find((o) => o.id === s.selectedId));
  const setNotice = useStore((s) => s.setNotice);
  const svgRef = useRef<SVGSVGElement>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [entityId, setEntityId] = useState<string | null>(null);
  const [pointIds, setPointIds] = useState<string[]>([]);
  const [value, setValue] = useState(20);
  const [error, setError] = useState<string | null>(null);
  const [shellWall, setShellWall] = useState(2);
  const [shellOpen, setShellOpen] = useState(true);
  const [threadDiameter, setThreadDiameter] = useState(12);
  const [threadPitch, setThreadPitch] = useState(2);
  const [threadLength, setThreadLength] = useState(20);
  const [threadDepth, setThreadDepth] = useState(1.2);
  const [threadInternal, setThreadInternal] = useState(false);
  const [threadWall, setThreadWall] = useState(3);

  const extent = useMemo(() => {
    let m = 20;
    for (const p of sketch.points) m = Math.max(m, Math.abs(p.x), Math.abs(p.y));
    return Math.ceil(m * 1.25);
  }, [sketch.points]);

  const samples = useMemo(
    () => sketch.entities.map((e) => ({ id: e.id, kind: e.kind, pts: sampleEntity(sketch, e) })),
    [sketch],
  );

  const apply = (next: Sketch) => {
    setError(null);
    setSketch(next);
  };

  const toModel = (clientX: number, clientY: number): [number, number] | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const r = svg.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return null;
    const fx = (clientX - r.left) / r.width;
    const fy = (clientY - r.top) / r.height;
    // Preserve the square viewBox with letterboxing when the SVG box is not square.
    const side = Math.min(r.width, r.height);
    const ox = (r.width - side) / 2;
    const oy = (r.height - side) / 2;
    const px = (clientX - r.left - ox) / side;
    const py = (clientY - r.top - oy) / side;
    void fx;
    void fy;
    if (px < 0 || px > 1 || py < 0 || py > 1) return null;
    const x = -extent + px * 2 * extent;
    const y = extent - py * 2 * extent;
    return [Math.round(x * 100) / 100, Math.round(y * 100) / 100];
  };

  const addConstraint = (kind: SketchConstraint['kind']) => {
    if (kind === 'horizontal' || kind === 'vertical' || kind === 'angle' || kind === 'radius') {
      if (!entityId) {
        setError('Pick an entity in the sketch first.');
        return;
      }
      const res = addSketchConstraint(sketch, kind, { entity: entityId, value });
      if (res.error) setError(res.error);
      else apply(res.sketch);
      return;
    }
    if (pointIds.length < 2) {
      setError('Pick two points in the sketch first.');
      return;
    }
    const res = addSketchConstraint(sketch, kind, { a: pointIds[pointIds.length - 2], b: pointIds[pointIds.length - 1], value });
    if (res.error) setError(res.error);
    else apply(res.sketch);
  };

  const patchConstraint = (id: string, next: number) => {
    if (!Number.isFinite(next)) return;
    apply(
      solveSketch({
        ...sketch,
        constraints: sketch.constraints.map((c) => (c.id === id && c.kind !== 'horizontal' && c.kind !== 'vertical' && c.kind !== 'coincident' ? { ...c, value: next } : c)),
      }),
    );
  };

  const removeConstraint = (id: string) => apply({ ...sketch, constraints: sketch.constraints.filter((c) => c.id !== id) });

  const constraintLabel = (c: SketchConstraint) => {
    if (c.kind === 'horizontal' || c.kind === 'vertical') return `${c.kind} ${c.entity}`;
    if (c.kind === 'coincident') return `coincident ${c.a} / ${c.b}`;
    if (c.kind === 'radius' || c.kind === 'angle') return `${c.kind} ${c.entity}`;
    if (c.kind === 'distance') return `distance ${c.a} / ${c.b}`;
    return c.kind;
  };

  const entityClass = (e: SketchEntity) => `sketch-entity ${entityId === e.id ? 'selected' : ''}`;

  return (
    <section className="section cad-section">
      <div className="section-head">
        <h3>CAD sketch</h3>
      </div>
      <div className="cad-sketch-wrap">
        <svg
          ref={svgRef}
          className="cad-sketch"
          viewBox={`${-extent} ${-extent} ${2 * extent} ${2 * extent}`}
          role="img"
          aria-label="Constrained 2D sketch"
          onPointerMove={(ev) => {
            if (!dragId) return;
            const p = toModel(ev.clientX, ev.clientY);
            if (!p) return;
            const next = updateSketchPoint(sketch, dragId, { x: p[0], y: p[1], fixed: true });
            setSketch(next);
          }}
          onPointerUp={() => setDragId(null)}
          onPointerLeave={() => setDragId(null)}
        >
          <line x1={-extent} y1={0} x2={extent} y2={0} className="cad-axis" />
          <line x1={0} y1={-extent} x2={0} y2={extent} className="cad-axis" />
          {samples.map((s) => (
            <polyline
              key={s.id}
              points={s.pts.map((p) => `${p[0]},${-p[1]}`).join(' ')}
              className={entityClass({ id: s.id } as SketchEntity)}
              onPointerDown={(ev) => {
                ev.stopPropagation();
                setEntityId(s.id);
                setError(null);
              }}
            />
          ))}
          {sketch.points.map((p) => {
            const isSel = pointIds.includes(p.id);
            return (
              <circle
                key={p.id}
                cx={p.x}
                cy={-p.y}
                r={extent * (isSel ? 0.045 : 0.035)}
                className={`cad-point ${isSel ? 'selected' : ''} ${p.fixed ? 'fixed' : ''}`}
                onPointerDown={(ev) => {
                  ev.stopPropagation();
                  ev.currentTarget.setPointerCapture(ev.pointerId);
                  setDragId(p.id);
                  setEntityId(null);
                  setError(null);
                  setPointIds((prev) => (prev.includes(p.id) ? prev.filter((x) => x !== p.id) : [...prev, p.id].slice(-2)));
                }}
              />
            );
          })}
        </svg>
        <div className="muted small">
          {sketch.points.length} points · {sketch.entities.length} entities · {sketch.constraints.length} constraints. Drag a point to move it. Click an entity or two points to select them for a constraint.
        </div>
      </div>
      <div className="row-actions cad-buttons">
        <button type="button" className="btn" onClick={() => apply(rectangleSketch())}>Rectangle</button>
        <button type="button" className="btn" onClick={() => apply(circleSketch(15, 'arcs'))}>Circle (arcs)</button>
        <button type="button" className="btn" onClick={() => apply(circleSketch(15, 'splines'))}>Circle (spline)</button>
        <button type="button" className="btn" onClick={() => apply(addSketchLine(sketch, 20))}>+ Line</button>
        <button type="button" className="btn" onClick={() => apply(addSketchArc(sketch, 12))}>+ Arc</button>
        <button type="button" className="btn" onClick={() => apply(addSketchSpline(sketch, 24))}>+ Spline</button>
        <button type="button" className="btn" disabled={!entityId} onClick={() => entityId && apply(removeSketchEntity(sketch, entityId))}>Delete entity</button>
        <button type="button" className="btn" onClick={() => apply(emptySketch())}>Clear</button>
      </div>
      <div className="field-label">Add constraint</div>
      <NumField label="Value (mm or °)" value={value} step={1} min={0.1} onChange={setValue} />
      <div className="row-actions">
        <button type="button" className="btn" onClick={() => addConstraint('horizontal')}>Horizontal</button>
        <button type="button" className="btn" onClick={() => addConstraint('vertical')}>Vertical</button>
        <button type="button" className="btn" onClick={() => addConstraint('distance')}>Distance</button>
        <button type="button" className="btn" onClick={() => addConstraint('radius')}>Radius</button>
        <button type="button" className="btn" onClick={() => addConstraint('angle')}>Angle</button>
        <button type="button" className="btn" onClick={() => addConstraint('coincident')}>Coincident</button>
      </div>
      {error && <p className="notice error small">{error}</p>}
      {sketch.constraints.map((c) => (
        <div className="inline-op" key={c.id}>
          <span className="row-label">{constraintLabel(c)}</span>
          {'value' in c ? (
            <NumField value={c.value} step={1} title="Constraint value" onChange={(v) => patchConstraint(c.id, v)} />
          ) : null}
          <button type="button" className="btn" onClick={() => removeConstraint(c.id)}>Remove</button>
        </div>
      ))}
      <div className="field-label">Solid operation</div>
      <div className="seg compact tool-seg">
        {CAD_OPERATIONS.map((o) => (
          <button
            key={o.id}
            type="button"
            className={`seg-btn ${cadOp.kind === o.id ? 'active' : ''}`}
            aria-pressed={cadOp.kind === o.id}
            onClick={() => setCadKind(o.id)}
            title={o.hint}
          >
            {o.label}
          </button>
        ))}
      </div>
      {cadOp.kind === 'extrude' && (
        <>
          <NumField label="Height (mm)" value={cadOp.height} min={0.1} step={1} onChange={(v) => setCadOp({ ...cadOp, height: v })} />
          <NumField label="Twist (°)" value={cadOp.twistDegrees} step={5} onChange={(v) => setCadOp({ ...cadOp, twistDegrees: v })} />
          <NumField label="Draft (°)" value={cadOp.draftAngle} min={-80} max={80} step={1} title="Positive draft narrows the top; negative widens it" onChange={(v) => setCadOp({ ...cadOp, draftAngle: v })} />
        </>
      )}
      {cadOp.kind === 'revolve' && (
        <>
          <NumField label="Angle (°)" value={cadOp.angle} min={1} max={360} step={5} onChange={(v) => setCadOp({ ...cadOp, angle: v })} />
          <NumField label="Segments" value={cadOp.segments} min={8} max={256} step={4} onChange={(v) => setCadOp({ ...cadOp, segments: Math.round(v) })} />
        </>
      )}
      {cadOp.kind === 'sweep' && (
        <>
          <label className="field">
            <span className="field-label">Path</span>
            <select value={cadOp.path} onChange={(e) => setCadOp({ ...cadOp, path: e.target.value as typeof cadOp.path })}>
              <option value="line">Line</option>
              <option value="arc">Arc</option>
              <option value="circle">Circle</option>
              <option value="helix">Helix</option>
            </select>
          </label>
          <NumField label="Length (mm)" value={cadOp.length} min={0.5} step={1} onChange={(v) => setCadOp({ ...cadOp, length: v })} />
          <NumField label="Radius (mm)" value={cadOp.radius} min={0.5} step={1} title="Radius of an arc, circle or helix path" onChange={(v) => setCadOp({ ...cadOp, radius: v })} />
          <NumField label="Angle (°)" value={cadOp.angle} min={1} max={360} step={5} title="Arc sweep angle" onChange={(v) => setCadOp({ ...cadOp, angle: v })} />
          <NumField label="Turns" value={cadOp.turns} min={0.25} step={0.25} title="Helix turns" onChange={(v) => setCadOp({ ...cadOp, turns: v })} />
        </>
      )}
      {cadOp.kind === 'loft' && (
        <>
          <NumField label="Height (mm)" value={cadOp.height} min={0.1} step={1} onChange={(v) => setCadOp({ ...cadOp, height: v })} />
          <NumField label="Mid scale" value={cadOp.midScale} min={0.05} max={3} step={0.05} onChange={(v) => setCadOp({ ...cadOp, midScale: v })} />
          <NumField label="Top scale" value={cadOp.topScale} min={0.05} max={3} step={0.05} onChange={(v) => setCadOp({ ...cadOp, topScale: v })} />
          <NumField label="Twist (°)" value={cadOp.twistDegrees} step={5} onChange={(v) => setCadOp({ ...cadOp, twistDegrees: v })} />
          <div className="seg compact tool-seg">
            <button type="button" className={`seg-btn ${cadOp.sections === 2 ? 'active' : ''}`} onClick={() => setCadOp({ ...cadOp, sections: 2 })}>2 sections</button>
            <button type="button" className={`seg-btn ${cadOp.sections === 3 ? 'active' : ''}`} onClick={() => setCadOp({ ...cadOp, sections: 3 })}>3 sections</button>
          </div>
        </>
      )}
      <div className="row-actions">
        <button type="button" className="btn primary" onClick={() => buildCad(false)} title="Build a new solid from the sketch and operation">
          Build model
        </button>
        <button
          type="button"
          className="btn"
          disabled={!selected?.cad}
          onClick={() => buildCad(true)}
          title="Rebuild the selected CAD model from this sketch and operation"
        >
          Update selected
        </button>
        <button type="button" className="btn" disabled={!selected?.cad} onClick={loadCadFromSelected} title="Load the selected CAD model's sketch into this panel">
          Load selected
        </button>
      </div>
      <div className="field-label">Shell selected model</div>
      <NumField label="Wall (mm)" value={shellWall} min={0.2} step={0.5} onChange={setShellWall} />
      <label className="check-row">
        <input type="checkbox" checked={shellOpen} onChange={(e) => setShellOpen(e.target.checked)} />
        <span>Open top (cup shape)</span>
      </label>
      <button
        type="button"
        className="btn wide"
        disabled={!selected || selected.blocker}
        onClick={() => shellSelected(shellWall, shellOpen)}
        title="Hollow the selected model with a wall of this thickness"
      >
        Shell model
      </button>
      <div className="field-label">Thread rod or nut</div>
      <NumField label="Diameter (mm)" value={threadDiameter} min={1} step={0.5} onChange={setThreadDiameter} />
      <NumField label="Pitch (mm)" value={threadPitch} min={0.2} step={0.1} onChange={setThreadPitch} />
      <NumField label="Length (mm)" value={threadLength} min={1} step={1} onChange={setThreadLength} />
      <NumField label="Thread depth (mm)" value={threadDepth} min={0.1} step={0.1} onChange={setThreadDepth} />
      <div className="seg compact tool-seg">
        <button type="button" className={`seg-btn ${!threadInternal ? 'active' : ''}`} aria-pressed={!threadInternal} onClick={() => setThreadInternal(false)}>
          Rod (outside)
        </button>
        <button type="button" className={`seg-btn ${threadInternal ? 'active' : ''}`} aria-pressed={threadInternal} onClick={() => setThreadInternal(true)}>
          Nut (inside)
        </button>
      </div>
      {threadInternal && <NumField label="Nut wall (mm)" value={threadWall} min={0.5} step={0.5} onChange={setThreadWall} />}
      <button
        type="button"
        className="btn wide"
        onClick={() =>
          addThread({
            diameter: threadDiameter,
            pitch: threadPitch,
            length: threadLength,
            depth: threadDepth,
            internal: threadInternal,
            ...(threadInternal ? { wall: threadWall } : {}),
          })
        }
        title="Add a threaded rod or a threaded nut as a new model"
      >
        Add {threadInternal ? 'threaded nut' : 'threaded rod'}
      </button>
      <p className="muted small">
        Build a sketch, then pull, turn, sweep or loft it into a solid. A profile that sits on the +X side makes a ring with Revolve. Shell hollows the selected model. Thread adds a new threaded rod or nut. STEP export writes faceted planar B-rep solids.
      </p>
    </section>
  );
}
