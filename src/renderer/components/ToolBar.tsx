// The bar over the 3D view: what the running tool does, and its values and buttons.
import { JOINT_STYLES, type JointStyle } from '../../core/split';
import { cadIsCurrent } from '../cad-objects';
import { SHAPE_LABELS, useStore } from '../store';
import type { AppState } from '../store-types';
import { GIZMO_MODES, ToolIcon } from '../tool-icons';
import { measureText, PAINT_SWATCHES } from '../tool-options';

type Tool = NonNullable<AppState['tool']>;
type Pick = NonNullable<AppState['directSelection']>;

function PaintBar() {
  const paintColor = useStore((s) => s.paintColor);
  const setPaintColor = useStore((s) => s.setPaintColor);
  const paintErase = useStore((s) => s.paintErase);
  const setPaintErase = useStore((s) => s.setPaintErase);
  const paintSupport = useStore((s) => s.paintSupport);
  const setPaintSupport = useStore((s) => s.setPaintSupport);
  return (
    <div className="toolbar">
      <span className="toolbar-hint">
        {paintSupport === 'enforce'
          ? 'Click or drag on a model to force support under the painted faces. A click marks the whole flat face.'
          : paintSupport === 'block'
            ? 'Click or drag on a model to block support under the painted faces. A click marks the whole flat face.'
            : paintErase
              ? 'Click or drag on a model to remove the paint. A click clears the whole flat face.'
              : 'Click or drag on a model to paint it with this color. A click colors the whole flat face.'}
      </span>
      <div className="swatches">
        {PAINT_SWATCHES.map((c) => (
          <button
            key={c}
            className={`swatch ${!paintSupport && !paintErase && paintColor === c ? 'active' : ''}`}
            style={{ background: c }}
            title={c}
            aria-label={`Paint color ${c}`}
            aria-pressed={!paintSupport && !paintErase && paintColor === c}
            onClick={() => {
              setPaintColor(c);
              setPaintSupport(null);
              setPaintErase(false);
            }}
          />
        ))}
      </div>
      <label className="toolbar-field">
        Color
        <input
          type="color"
          value={paintColor}
          title="Paint color"
          onChange={(e) => {
            setPaintColor(e.target.value);
            setPaintSupport(null);
          }}
        />
      </label>
      <div className="seg compact">
        <button
          className={`seg-btn ${!paintSupport && !paintErase ? 'active' : ''}`}
          aria-pressed={!paintSupport && !paintErase}
          onClick={() => {
            setPaintSupport(null);
            setPaintErase(false);
          }}
        >
          Paint
        </button>
        <button
          className={`seg-btn ${!paintSupport && paintErase ? 'active' : ''}`}
          aria-pressed={!paintSupport && paintErase}
          onClick={() => {
            setPaintSupport(null);
            setPaintErase(true);
          }}
        >
          Erase
        </button>
        <button
          className={`seg-btn ${paintSupport === 'enforce' ? 'active' : ''}`}
          aria-pressed={paintSupport === 'enforce'}
          onClick={() => setPaintSupport(paintSupport === 'enforce' ? null : 'enforce')}
          title="Force support under the painted faces"
        >
          Enforce
        </button>
        <button
          className={`seg-btn ${paintSupport === 'block' ? 'active' : ''}`}
          aria-pressed={paintSupport === 'block'}
          onClick={() => setPaintSupport(paintSupport === 'block' ? null : 'block')}
          title="Stop support under the painted faces"
        >
          Block
        </button>
      </div>
    </div>
  );
}

function MeasureBar() {
  const measurePoints = useStore((s) => s.measurePoints);
  const clearMeasure = useStore((s) => s.clearMeasure);
  return (
    <div className="toolbar">
      <span className="toolbar-hint">{measureText(measurePoints, 'Click a point on a model or on the bed.')}</span>
      {measurePoints.length > 0 && (
        <button className="btn" onClick={clearMeasure}>
          Clear
        </button>
      )}
    </div>
  );
}

function SketchBar() {
  const sketchPoints = useStore((s) => s.sketchPoints);
  const sketchHeight = useStore((s) => s.sketchHeight);
  const setSketchHeight = useStore((s) => s.setSketchHeight);
  const undoSketchPoint = useStore((s) => s.undoSketchPoint);
  const extrudeSketch = useStore((s) => s.extrudeSketch);
  const n = sketchPoints.length;
  const hint =
    n === 0
      ? 'Click on the bed to add the first corner of the sketch.'
      : n < 3
        ? `${n} corner${n === 1 ? '' : 's'}. Add at least 3 corners.`
        : `${n} corners. Add more corners, undo one, or extrude the shape.`;
  return (
    <div className="toolbar">
      <span className="toolbar-hint">{hint}</span>
      <label className="toolbar-field">
        Height
        <input
          type="number"
          min={0.2}
          max={1000}
          step={1}
          value={sketchHeight}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (Number.isFinite(v)) setSketchHeight(v);
          }}
        />
        mm
      </label>
      <button className="btn" disabled={n === 0} onClick={undoSketchPoint}>
        Undo point
      </button>
      <button className="btn primary" disabled={n < 3} onClick={() => extrudeSketch(sketchHeight)}>
        Extrude
      </button>
    </div>
  );
}

/** Values and buttons for one or more picked faces. */
function FaceActions({ sel }: { sel: Extract<Pick, { kind: 'face' }> }) {
  const directDist = useStore((s) => s.directDist);
  const setDirectDist = useStore((s) => s.setDirectDist);
  const applyDirectEdit = useStore((s) => s.applyDirectEdit);
  const faceTiltX = useStore((s) => s.faceTiltX);
  const faceTiltY = useStore((s) => s.faceTiltY);
  const holeDiameter = useStore((s) => s.holeDiameter);
  const holeDepth = useStore((s) => s.holeDepth);
  const holeThrough = useStore((s) => s.holeThrough);
  const count = sel.faces?.length ?? 1;
  return (
    <>
      <span className="toolbar-hint">
        {count > 1
          ? `${count} faces on ${sel.objectName} · ${sel.area.toFixed(1)} mm²`
          : `Face on ${sel.objectName} · ${sel.area.toFixed(1)} mm² · normal (${sel.normal.map((v) => v.toFixed(2)).join(', ')})`}
      </span>
      <label className="toolbar-field">
        Distance
        <input
          type="number"
          step={1}
          value={directDist}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (Number.isFinite(v)) setDirectDist(v);
          }}
        />
        mm
      </label>
      <button
        className="btn primary"
        onClick={() => applyDirectEdit('extrude', directDist)}
        title="Push or pull the picked face along its normal. Positive goes out, negative goes in."
      >
        {count > 1 ? 'Extrude faces' : 'Extrude face'}
      </button>
      {count === 1 && (
        <>
          <button
            className="btn"
            onClick={() => applyDirectEdit('replaceFace', directDist)}
            title={`Move this face to a new flat face (${directDist} mm, tilt ${faceTiltX}° / ${faceTiltY}°). Set the tilt in Edit > Tools, in the Model panel.`}
          >
            Replace face
          </button>
          <button
            className="btn"
            onClick={() => applyDirectEdit('hole', holeDiameter)}
            title={`Cut a ${holeThrough ? 'through' : `${holeDepth} mm deep`} hole of ${holeDiameter} mm at the picked point. Set size and depth in Edit > Tools, in the Model panel.`}
          >
            Hole
          </button>
        </>
      )}
    </>
  );
}

/** Values and buttons for one or more picked edges. */
function EdgeActions({ sel }: { sel: Extract<Pick, { kind: 'edge' }> }) {
  const directSize = useStore((s) => s.directSize);
  const setDirectSize = useStore((s) => s.setDirectSize);
  const directSegments = useStore((s) => s.directSegments);
  const setDirectSegments = useStore((s) => s.setDirectSegments);
  const applyDirectEdit = useStore((s) => s.applyDirectEdit);
  const varRadiusStart = useStore((s) => s.varRadiusStart);
  const varRadiusEnd = useStore((s) => s.varRadiusEnd);
  /** The CAD engine can also round and bevel inner edges. */
  const onCadPart = useStore((s) => {
    const o = s.objects.find((x) => x.id === sel.objectId);
    return !!o && cadIsCurrent(o);
  });
  const edges = sel.edges ?? [sel.edge];
  const many = edges.length > 1;
  const outer = edges.every((e) => e.convex);
  const total = edges.reduce((sum, e) => sum + e.length, 0);
  return (
    <>
      <span className="toolbar-hint">
        {many ? `Edges on ${sel.objectName} · ${edges.length} edges` : `Edge on ${sel.objectName}`} · {total.toFixed(1)} mm
        {outer ? '' : many ? ' · inner edges' : ' · inner edge'}
      </span>
      <label className="toolbar-field">
        Size
        <input
          type="number"
          min={0.2}
          step={0.5}
          value={directSize}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (Number.isFinite(v)) setDirectSize(Math.max(0.2, v));
          }}
        />
        mm
      </label>
      <label className="toolbar-field">
        Segments
        <input
          type="number"
          min={1}
          max={32}
          step={1}
          value={directSegments}
          title="Flat facets in the round arc (1 to 32)"
          onChange={(e) => {
            const v = Number(e.target.value);
            if (Number.isFinite(v)) setDirectSegments(Math.min(32, Math.max(1, Math.round(v))));
          }}
        />
      </label>
      {onCadPart || outer ? (
        <>
          <button
            className="btn primary"
            onClick={() => applyDirectEdit('chamfer', directSize)}
            title="Cut every picked edge flat, this size back on both faces"
          >
            {many ? 'Chamfer edges' : 'Chamfer edge'}
          </button>
          <button
            className="btn"
            onClick={() => applyDirectEdit('round', directSize)}
            title="Round every picked edge with this radius and segment count"
          >
            {many ? 'Fillet edges' : 'Fillet edge'}
          </button>
          <button
            className="btn"
            onClick={() => applyDirectEdit('vround', varRadiusEnd)}
            title={`Variable fillet from ${varRadiusStart} mm to ${varRadiusEnd} mm along the picked edge chain. Set both radii in Edit > Tools, in the Model panel.`}
          >
            Variable fillet
          </button>
        </>
      ) : (
        <span className="toolbar-hint">Inner edges cannot be chamfered or rounded. Pick an outer edge.</span>
      )}
    </>
  );
}

/** The bar of Face & edge, and of Select for objects, faces or edges. */
function PickBar({ mode }: { mode: 'direct' | 'objects' | 'faces' | 'edges' }) {
  const picked = useStore((s) => s.directSelection);
  const clearDirectSelection = useStore((s) => s.clearDirectSelection);
  const selectedCount = useStore((s) => s.selectedIds.length);
  const sel = mode === 'objects' ? null : picked;
  const hint = {
    direct:
      'Click a flat face to extrude it. Click a sharp edge to chamfer or round it. Shift-click more edges to add them, or Shift-click a picked edge to remove it. The angle limit in the settings sets which creases count as edges.',
    objects:
      'Drag a box over the plate to select objects. Shift-drag adds or removes objects. Click an object to select it, or click empty space to clear. Right-drag turns the view.',
    faces: 'Drag a box over one model to select flat faces. Shift-drag adds faces. Click a face to pick it. Extrude the picked faces here.',
    edges:
      'Drag a box over one model to select sharp edges. Shift-drag adds edges. Click an edge to pick its edge chain. Chamfer or fillet the picked edges here.',
  }[mode];
  return (
    <div className="toolbar">
      {(mode !== 'direct' || !sel) && <span className="toolbar-hint">{hint}</span>}
      {mode === 'objects' && selectedCount > 0 && <span className="toolbar-hint">{selectedCount} selected.</span>}
      {sel?.kind === 'face' && mode !== 'edges' && <FaceActions sel={sel} />}
      {sel?.kind === 'round' && (
        <span className="toolbar-hint">
          Round face, {Math.round(sel.radius * 200) / 100} mm across. Cut a thread in it in the CAD panel.
        </span>
      )}
      {sel?.kind === 'edge' && mode !== 'faces' && <EdgeActions sel={sel} />}
      {sel && (
        <button className="btn" onClick={clearDirectSelection} title="Clear the face or edge pick">
          Clear pick
        </button>
      )}
    </div>
  );
}

/** The bar of the tools that place a shape or a plane: combine, cut and blocker. */
function PlaceBar({ tool }: { tool: Tool }) {
  const gizmoMode = useStore((s) => s.gizmoMode);
  const setGizmoMode = useStore((s) => s.setGizmoMode);
  const applyTool = useStore((s) => s.applyTool);
  const setCutKeep = useStore((s) => s.setCutKeep);
  const cutJoint = useStore((s) => s.cutJoint);
  const setCutJoint = useStore((s) => s.setCutJoint);
  const cutGap = useStore((s) => s.cutGap);
  const setCutGap = useStore((s) => s.setCutGap);
  const cutJointSize = useStore((s) => s.cutJointSize);
  const setCutJointSize = useStore((s) => s.setCutJointSize);
  const isCut = tool.kind === 'cut';
  const isBlocker = tool.kind === 'blocker';
  const cutKeep = tool.kind === 'cut' ? (tool.keep ?? 'both') : 'both';
  const hint = isCut
    ? 'Move and turn the blue plane, then apply the cut. The arrow shows the + side.'
    : isBlocker
      ? 'Move, turn and resize the blocker over the overhang, then apply. Support will not print inside it.'
      : tool.kind === 'boolean'
        ? `${tool.op === 'add' ? 'Union' : tool.op === 'subtract' ? 'Subtract' : 'Intersect'} with ${SHAPE_LABELS[
            tool.shape
          ].toLowerCase()}: move, turn and resize the shape, then apply.`
        : '';
  return (
    <div className="toolbar">
      <span className="toolbar-hint">{hint}</span>
      <div className="seg compact">
        {GIZMO_MODES.filter((m) => !isCut || m.id !== 'scale').map((m) => (
          <button key={m.id} className={`seg-btn ${gizmoMode === m.id ? 'active' : ''}`} onClick={() => setGizmoMode(m.id)} title={m.title}>
            <ToolIcon name={m.icon} />
            {m.label}
          </button>
        ))}
      </div>
      {isCut && (
        <div className="seg compact">
          <button className={`seg-btn ${cutKeep === 'both' ? 'active' : ''}`} onClick={() => setCutKeep('both')} title="Keep both halves">
            Both
          </button>
          <button
            className={`seg-btn ${cutKeep === 'pos' ? 'active' : ''}`}
            onClick={() => setCutKeep('pos')}
            title="Keep only the half on the + side (the arrow side)"
          >
            Keep +
          </button>
          <button
            className={`seg-btn ${cutKeep === 'neg' ? 'active' : ''}`}
            onClick={() => setCutKeep('neg')}
            title="Keep only the half on the - side (against the arrow)"
          >
            Keep −
          </button>
        </div>
      )}
      {isCut && cutKeep === 'both' && (
        <>
          <select
            value={cutJoint}
            onChange={(e) => setCutJoint(e.target.value as JointStyle)}
            title="Connector on the cut faces: flat, pins, tabs, plug, dowel, snap or dovetail. Connectors need both halves."
            aria-label="Cut connector"
          >
            {JOINT_STYLES.map((j) => (
              <option key={j.id} value={j.id}>
                {j.id === 'none' ? 'Flat cut' : j.label}
              </option>
            ))}
          </select>
          {cutJoint !== 'none' && (
            <>
              <input
                type="number"
                value={cutJointSize}
                min={2}
                max={20}
                step={0.5}
                style={{ width: 56 }}
                title="Connector size in mm"
                aria-label="Connector size in mm"
                onChange={(e) => setCutJointSize(Number(e.target.value))}
              />
              <input
                type="number"
                value={cutGap}
                min={0}
                max={2}
                step={0.05}
                style={{ width: 52 }}
                title="Gap around each connector in mm"
                aria-label="Connector gap in mm"
                onChange={(e) => setCutGap(Number(e.target.value))}
              />
            </>
          )}
        </>
      )}
      <button className="btn primary" onClick={applyTool}>
        {isCut ? 'Apply cut' : isBlocker ? 'Add blocker' : 'Apply'}
      </button>
    </div>
  );
}

export function ToolBar() {
  const tool = useStore((s) => s.tool);
  switch (tool?.kind) {
    case undefined:
      return null;
    case 'paint':
      return <PaintBar />;
    case 'layflat':
      return (
        <div className="toolbar">
          <span className="toolbar-hint">Click a face on a model to lay it flat on the bed. The clicked face goes down.</span>
        </div>
      );
    case 'measure':
      return <MeasureBar />;
    case 'sketch':
      return <SketchBar />;
    case 'direct':
      return <PickBar mode="direct" />;
    case 'select':
      return <PickBar mode={tool.mode} />;
    default:
      return <PlaceBar tool={tool!} />;
  }
}
