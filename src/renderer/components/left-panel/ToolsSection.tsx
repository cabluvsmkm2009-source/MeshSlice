import { useStore } from '../../store';
import { PAINT_SWATCHES, measureText } from '../../tool-options';
import { ToolIcon } from '../../tool-icons';
import { SCULPT_BRUSHES, type SculptBrush } from '../../../core/sculpt';
import { NumField } from './controls';
import { RAIL_TOOLS, type ToolKind } from './constants';

export function ToolsSection({ active }: { active: boolean }) {
  const objects = useStore((s) => s.objects);
  const selectedId = useStore((s) => s.selectedId);
  const selectedIds = useStore((s) => s.selectedIds);
  const selected = useStore((s) => s.objects.find((o) => o.id === s.selectedId));
  const tool = useStore((s) => s.tool);
  const startTool = useStore((s) => s.startTool);
  const cancelTool = useStore((s) => s.cancelTool);
  const paintColor = useStore((s) => s.paintColor);
  const setPaintColor = useStore((s) => s.setPaintColor);
  const paintErase = useStore((s) => s.paintErase);
  const setPaintErase = useStore((s) => s.setPaintErase);
  const paintSupport = useStore((s) => s.paintSupport);
  const setPaintSupport = useStore((s) => s.setPaintSupport);
  const sketchHeight = useStore((s) => s.sketchHeight);
  const setSketchHeight = useStore((s) => s.setSketchHeight);
  const directDist = useStore((s) => s.directDist);
  const setDirectDist = useStore((s) => s.setDirectDist);
  const directSize = useStore((s) => s.directSize);
  const setDirectSize = useStore((s) => s.setDirectSize);
  const directSegments = useStore((s) => s.directSegments);
  const setDirectSegments = useStore((s) => s.setDirectSegments);
  const directAngle = useStore((s) => s.directAngle);
  const setDirectAngle = useStore((s) => s.setDirectAngle);
  const measurePoints = useStore((s) => s.measurePoints);
  const clearPaint = useStore((s) => s.clearPaint);
  const sculptBrush = useStore((s) => s.sculptBrush);
  const setSculptBrush = useStore((s) => s.setSculptBrush);
  const sculptRadius = useStore((s) => s.sculptRadius);
  const setSculptRadius = useStore((s) => s.setSculptRadius);
  const sculptStrength = useStore((s) => s.sculptStrength);
  const setSculptStrength = useStore((s) => s.setSculptStrength);
  const sculptVoxel = useStore((s) => s.sculptVoxel);
  const setSculptVoxel = useStore((s) => s.setSculptVoxel);
  const remeshSculpt = useStore((s) => s.remeshSculpt);

  // The tool that runs now, when it is one of the tools in the Tools section.
  const activeToolKind: ToolKind | null =
    tool?.kind === 'layflat' || tool?.kind === 'measure' || tool?.kind === 'sketch' || tool?.kind === 'paint' || tool?.kind === 'direct' || tool?.kind === 'sculpt'
      ? tool.kind
      : null;
  const toolDef = activeToolKind ? RAIL_TOOLS.find((t) => t.id === activeToolKind) ?? null : null;
  const hasVisibleModel = objects.some((o) => !o.blocker && o.visible);
  // One click turns a tool on at once. A click on the same tool again stops it; another tool takes its place.
  const pickRailTool = (t: (typeof RAIL_TOOLS)[number]) => {
    if (activeToolKind === t.id) cancelTool();
    else if (!t.needsModel || hasVisibleModel) {
      startTool(t.tool.kind === 'paint' ? { kind: 'paint', erase: paintErase, support: paintSupport } : t.tool);
    }
  };
  const measureHelp = measureText(measurePoints, 'Click two points on a model or on the bed to measure the distance.');
  const selectedBlocker = selected?.blocker === true;
  const hasSelection = selectedIds.length === 1 && !!selectedId && !selectedBlocker;

  if (!active) return null;

  return (
    <section className="section">
      <div className="section-head">
        <h3>Tools</h3>
      </div>
      <div className="tool-grid">
        {RAIL_TOOLS.map((t) => {
          const isActive = activeToolKind === t.id;
          const blocked = !isActive && t.needsModel && !hasVisibleModel;
          return (
            <button
              key={t.id}
              type="button"
              className={`tool-tile ${isActive ? 'active' : ''}`}
              aria-pressed={isActive}
              aria-controls={isActive ? 'tool-settings' : undefined}
              aria-label={isActive ? `${t.label} (tool is on)` : undefined}
              disabled={blocked}
              onClick={() => pickRailTool(t)}
              title={
                isActive
                  ? `${t.label} is on. Click again to stop it.`
                  : blocked
                    ? 'Add or show a model on the plate first.'
                    : t.title
              }
            >
              <span className="tool-tile-icon">
                <ToolIcon name={t.icon} />
              </span>
              <span className="tool-tile-label">{t.label}</span>
            </button>
          );
        })}
      </div>
      {!hasVisibleModel && !toolDef && (
        <p className="muted small">Add or show a model on the plate first. Lay flat, Paint and Face &amp; edge need a model.</p>
      )}
      {!toolDef && <p className="muted small">Click a tool to turn it on. Click the same tool again, or pick another tool, to stop it.</p>}
      {toolDef && (
        <div className="tool-settings" id="tool-settings" role="region" aria-label={`${toolDef.label} settings`}>
          <div className="tool-settings-head">
            <span className="tool-settings-title">{toolDef.label}</span>
            <span className="tool-running">On</span>
          </div>
          {activeToolKind === 'layflat' && (
            <p className="muted small tool-help">
              Click a face on a model to lay it flat on the bed. The clicked face goes down.
            </p>
          )}
          {activeToolKind === 'measure' && <p className="muted small tool-help">{measureHelp}</p>}
          {activeToolKind === 'sketch' && (
            <>
              <NumField
                label="Height (mm)"
                value={sketchHeight}
                min={0.2}
                max={1000}
                step={1}
                title="Height of the extruded sketch in mm"
                onChange={setSketchHeight}
              />
              <p className="muted small tool-help">
                Click corners on the bed to draw the outline, then click Extrude in the bar at the bottom of the view. The bar also has Undo point.
              </p>
            </>
          )}
          {activeToolKind === 'paint' && (
            <>
              <div className="row-label">Color</div>
              <div className="swatches tool-swatches">
                {PAINT_SWATCHES.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`swatch ${!paintSupport && !paintErase && paintColor === c ? 'active' : ''}`}
                    style={{ background: c }}
                    title={c}
                    onClick={() => {
                      setPaintColor(c);
                      setPaintErase(false);
                      setPaintSupport(null);
                    }}
                  />
                ))}
              </div>
              <label className="field">
                <span className="field-label">Custom color</span>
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
              <div className="seg compact tool-seg">
                <button
                  type="button"
                  className={`seg-btn ${!paintSupport && !paintErase ? 'active' : ''}`}
                  onClick={() => {
                    setPaintSupport(null);
                    setPaintErase(false);
                  }}
                >
                  Paint
                </button>
                <button
                  type="button"
                  className={`seg-btn ${!paintSupport && paintErase ? 'active' : ''}`}
                  onClick={() => {
                    setPaintSupport(null);
                    setPaintErase(true);
                  }}
                >
                  Erase
                </button>
              </div>
              <div className="row-label">Support paint</div>
              <div className="seg compact tool-seg">
                <button
                  type="button"
                  className={`seg-btn ${paintSupport === 'enforce' ? 'active' : ''}`}
                  onClick={() => setPaintSupport(paintSupport === 'enforce' ? null : 'enforce')}
                  title="Force support under the painted faces, even where the overhang angle needs none"
                >
                  Enforce
                </button>
                <button
                  type="button"
                  className={`seg-btn ${paintSupport === 'block' ? 'active' : ''}`}
                  onClick={() => setPaintSupport(paintSupport === 'block' ? null : 'block')}
                  title="Stop support under the painted faces"
                >
                  Block
                </button>
              </div>
              <p className="muted small">
                Enforce paints areas orange and adds supports under them. Block paints areas blue and stops supports
                under them. Click the active button again to go back to color paint.
              </p>
              <button
                type="button"
                className="btn wide subtle"
                disabled={!hasSelection || (!selected?.paint?.length && !selected?.supportPaint?.length)}
                onClick={() => selectedId && clearPaint(selectedId)}
                title="Remove all color paint and support paint from the selected model"
              >
                Clear paint
              </button>
              <p className="muted small tool-help">
                {paintSupport === 'enforce'
                  ? 'Click or drag on a model to force support under the painted faces. A click marks the whole flat face.'
                  : paintSupport === 'block'
                    ? 'Click or drag on a model to block support under the painted faces. A click marks the whole flat face.'
                    : paintErase
                      ? 'Click or drag on a model to remove the paint. A click clears the whole flat face.'
                      : 'Click or drag on a model to paint it with this color. A click colors the whole flat face.'}
              </p>
            </>
          )}
          {activeToolKind === 'direct' && (
            <>
              <NumField
                label="Extrude distance (mm)"
                value={directDist}
                step={1}
                title="Distance to push or pull a face along its normal. Positive goes out, negative goes in."
                onChange={setDirectDist}
              />
              <NumField
                label="Edge size (mm)"
                value={directSize}
                min={0.2}
                step={0.5}
                title="Chamfer size or round radius for a picked edge in mm"
                onChange={setDirectSize}
              />
              <NumField
                label="Segments (round)"
                value={directSegments}
                min={1}
                max={32}
                step={1}
                title="Flat facets in the round arc. 1 is one flat bevel; more segments make a smoother round."
                onChange={setDirectSegments}
              />
              <NumField
                label="Angle limit (°)"
                value={directAngle}
                min={5}
                max={85}
                step={1}
                title="Edges whose faces meet at a sharper angle than this count as sharp edges. A lower value picks more creases."
                onChange={setDirectAngle}
              />
              <p className="muted small tool-help">
                Click a flat face to extrude it, or an edge to chamfer or fillet it. Curved rims and linked edges pick the whole edge chain. Shift-click more edges to add them, or Shift-click a picked edge to remove it. The angle limit sets which creases count as edges.
              </p>
            </>
          )}
          {activeToolKind === 'sculpt' && (
            <>
              <div className="field-label">Brush</div>
              <div className="seg compact tool-seg sculpt-brushes">
                {SCULPT_BRUSHES.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    className={`seg-btn ${sculptBrush === b.id ? 'active' : ''}`}
                    aria-pressed={sculptBrush === b.id}
                    onClick={() => setSculptBrush(b.id as SculptBrush)}
                  >
                    {b.label}
                  </button>
                ))}
              </div>
              <NumField
                label="Brush radius (mm)"
                value={sculptRadius}
                min={1}
                max={200}
                step={1}
                title="Size of the brush circle on the model, in mm"
                onChange={setSculptRadius}
              />
              <NumField
                label="Strength"
                value={sculptStrength}
                min={-1}
                max={1}
                step={0.05}
                title="How far one dab moves the surface. For Grab, 1 follows the pointer and lower values move less. Negative strength pushes in for Inflate and Pinch."
                onChange={setSculptStrength}
              />
              <NumField
                label="Voxel size (mm)"
                value={sculptVoxel}
                min={0.5}
                max={20}
                step={0.5}
                title="Size of one voxel for the next voxel remesh. Smaller voxels keep finer detail and use more memory."
                onChange={setSculptVoxel}
              />
              <button type="button" className="btn wide" onClick={remeshSculpt}>
                Voxel remesh
              </button>
              <p className="muted small tool-help">
                Drag on the model to sculpt it. Grab pulls the surface with your drag (Strength 1 follows the pointer). Inflate pushes it out (negative strength pushes in). Flatten presses it to the plane under the cursor. Smooth softens bumps. Pinch pulls the surface toward the brush centre. A ring shows the brush radius on the model. Right-drag turns the view, middle-drag pans and the wheel zooms while sculpt is on. Each dab rebuilds the solid from the voxel grid. One Undo removes the last stroke only and sculpt stays on. After the last stroke, the next Undo brings back the model from before sculpt started. Click Sculpt again to stop.
              </p>
            </>
          )}
        </div>
      )}
    </section>
  );
}
