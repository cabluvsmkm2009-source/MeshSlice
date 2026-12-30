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
  const paintFeature = useStore((s) => s.paintFeature);
  const setPaintFeature = useStore((s) => s.setPaintFeature);
  const paintRadius = useStore((s) => s.paintRadius);
  const setPaintRadius = useStore((s) => s.setPaintRadius);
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
  const faceTiltX = useStore((s) => s.faceTiltX);
  const setFaceTiltX = useStore((s) => s.setFaceTiltX);
  const faceTiltY = useStore((s) => s.faceTiltY);
  const setFaceTiltY = useStore((s) => s.setFaceTiltY);
  const holeDiameter = useStore((s) => s.holeDiameter);
  const setHoleDiameter = useStore((s) => s.setHoleDiameter);
  const holeDepth = useStore((s) => s.holeDepth);
  const setHoleDepth = useStore((s) => s.setHoleDepth);
  const holeThrough = useStore((s) => s.holeThrough);
  const setHoleThrough = useStore((s) => s.setHoleThrough);
  const varRadiusStart = useStore((s) => s.varRadiusStart);
  const setVarRadiusStart = useStore((s) => s.setVarRadiusStart);
  const varRadiusEnd = useStore((s) => s.varRadiusEnd);
  const setVarRadiusEnd = useStore((s) => s.setVarRadiusEnd);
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
  const sculptSymmetry = useStore((s) => s.sculptSymmetry);
  const setSculptSymmetry = useStore((s) => s.setSculptSymmetry);
  const sculptDynamic = useStore((s) => s.sculptDynamic);
  const setSculptDynamic = useStore((s) => s.setSculptDynamic);
  const sculptLayers = useStore((s) => s.sculptLayers);
  const sculptMasked = useStore((s) => s.sculptMasked);
  const captureSculptLayer = useStore((s) => s.captureSculptLayer);
  const setSculptLayerVisible = useStore((s) => s.setSculptLayerVisible);
  const setSculptLayerOpacity = useStore((s) => s.setSculptLayerOpacity);
  const removeSculptLayer = useStore((s) => s.removeSculptLayer);
  const clearSculptMask = useStore((s) => s.clearSculptMask);
  const invertSculptMask = useStore((s) => s.invertSculptMask);
  const setBoxUv = useStore((s) => s.setBoxUv);
  const selectMode = useStore((s) => s.selectMode);
  const setSelectMode = useStore((s) => s.setSelectMode);

  // The tool that runs now, when it is one of the tools in the Tools section.
  const activeToolKind: ToolKind | null =
    tool?.kind === 'select' ||
    tool?.kind === 'layflat' ||
    tool?.kind === 'measure' ||
    tool?.kind === 'sketch' ||
    tool?.kind === 'paint' ||
    tool?.kind === 'direct' ||
    tool?.kind === 'sculpt'
      ? tool.kind
      : null;
  const toolDef = activeToolKind ? (RAIL_TOOLS.find((t) => t.id === activeToolKind) ?? null) : null;
  const hasVisibleModel = objects.some((o) => !o.blocker && o.visible);
  // One click turns a tool on at once. A click on the same tool again stops it; another tool takes its place.
  const pickRailTool = (t: (typeof RAIL_TOOLS)[number]) => {
    if (activeToolKind === t.id) cancelTool();
    else if (!t.needsModel || hasVisibleModel) {
      startTool(
        t.tool.kind === 'paint'
          ? { kind: 'paint', erase: paintErase, support: paintSupport, feature: paintFeature }
          : t.tool.kind === 'select'
            ? { kind: 'select', mode: selectMode }
            : t.tool,
      );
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
              title={isActive ? `${t.label} is on. Click again to stop it.` : blocked ? 'Add or show a model on the plate first.' : t.title}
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
          {activeToolKind === 'select' && (
            <>
              <div className="field-label">Pick</div>
              <div className="seg compact tool-seg">
                {(['objects', 'faces', 'edges'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`seg-btn ${selectMode === m ? 'active' : ''}`}
                    aria-pressed={selectMode === m}
                    onClick={() => setSelectMode(m)}
                  >
                    {m === 'objects' ? 'Objects' : m === 'faces' ? 'Faces' : 'Edges'}
                  </button>
                ))}
              </div>
              <p className="muted small tool-help">
                {selectMode === 'objects'
                  ? 'Drag a box over the plate to select objects. Shift-drag adds or removes objects. Click an object to select it, or click empty space to clear. Right-drag turns the view and middle-drag pans while Select is on.'
                  : selectMode === 'faces'
                    ? 'Drag a box over one model to select flat faces. Shift-drag adds faces. Click a face to pick it. Extrude the picked faces from the bar at the bottom of the view.'
                    : 'Drag a box over one model to select sharp edges. Shift-drag adds edges. Click an edge to pick its edge chain. Chamfer or fillet the picked edges from the bar at the bottom of the view.'}
              </p>
            </>
          )}
          {activeToolKind === 'layflat' && (
            <p className="muted small tool-help">Click a face on a model to lay it flat on the bed. The clicked face goes down.</p>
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
                Click corners on the bed to draw the outline, then click Extrude in the bar at the bottom of the view. The bar also has Undo
                point.
              </p>
            </>
          )}
          {activeToolKind === 'paint' && (
            <>
              <NumField
                label="Brush radius (mm)"
                value={paintRadius}
                min={0}
                max={50}
                step={0.5}
                title="Paint every triangle near the click point within this radius. 0 paints the whole flat face; larger paints more at once."
                onChange={setPaintRadius}
              />
              <div className="row-label">Color</div>
              <div className="swatches tool-swatches">
                {PAINT_SWATCHES.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`swatch ${!paintSupport && !paintFeature && !paintErase && paintColor === c ? 'active' : ''}`}
                    style={{ background: c }}
                    title={c}
                    onClick={() => {
                      setPaintColor(c);
                      setPaintErase(false);
                      setPaintSupport(null);
                      setPaintFeature(null);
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
                    setPaintFeature(null);
                  }}
                />
              </label>
              <div className="seg compact tool-seg">
                <button
                  type="button"
                  className={`seg-btn ${!paintSupport && !paintFeature && !paintErase ? 'active' : ''}`}
                  onClick={() => {
                    setPaintSupport(null);
                    setPaintFeature(null);
                    setPaintErase(false);
                  }}
                >
                  Paint
                </button>
                <button
                  type="button"
                  className={`seg-btn ${!paintSupport && !paintFeature && paintErase ? 'active' : ''}`}
                  onClick={() => {
                    setPaintSupport(null);
                    setPaintFeature(null);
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
                  title="Force support under the painted areas, even where the overhang angle needs none"
                >
                  Enforce
                </button>
                <button
                  type="button"
                  className={`seg-btn ${paintSupport === 'block' ? 'active' : ''}`}
                  onClick={() => setPaintSupport(paintSupport === 'block' ? null : 'block')}
                  title="Stop support under the painted areas"
                >
                  Block
                </button>
              </div>
              <div className="row-label">Seam and fuzzy skin</div>
              <div className="seg compact tool-seg">
                <button
                  type="button"
                  className={`seg-btn ${paintFeature === 'seam' ? 'active' : ''}`}
                  onClick={() => setPaintFeature(paintFeature === 'seam' ? null : 'seam')}
                  title="Paint where the seam should start on each layer"
                >
                  Seam
                </button>
                <button
                  type="button"
                  className={`seg-btn ${paintFeature === 'fuzzy' ? 'active' : ''}`}
                  onClick={() => setPaintFeature(paintFeature === 'fuzzy' ? null : 'fuzzy')}
                  title="Paint outer walls that get fuzzy skin, even when fuzzy skin is off for the whole plate"
                >
                  Fuzzy skin
                </button>
              </div>
              <p className="muted small">
                Seam paint moves each layer's seam to the painted area. Fuzzy skin paint makes the outer wall rough there. Painted support,
                seam and fuzzy areas show in orange, green and orange-red on the model.
              </p>
              <button
                type="button"
                className="btn wide subtle"
                disabled={
                  !hasSelection ||
                  (!selected?.paint?.length &&
                    !selected?.supportPaint?.length &&
                    !selected?.seamPaint?.length &&
                    !selected?.fuzzyPaint?.length)
                }
                onClick={() => selectedId && clearPaint(selectedId)}
                title="Remove all paint from the selected model"
              >
                Clear paint
              </button>
              <p className="muted small tool-help">
                {paintFeature === 'seam'
                  ? 'Click or drag on an outer wall to paint where seams should start. The brush paints all triangles near the click point.'
                  : paintFeature === 'fuzzy'
                    ? 'Click or drag on an outer wall to give it fuzzy skin. The brush paints all triangles near the click point.'
                    : paintSupport === 'enforce'
                      ? 'Click or drag on a model to force support under the painted area. The brush paints all triangles near the click point.'
                      : paintSupport === 'block'
                        ? 'Click or drag on a model to block support under the painted area. The brush paints all triangles near the click point.'
                        : paintErase
                          ? 'Click or drag on a model to remove all paint. The brush clears all triangles near the click point.'
                          : 'Click or drag on a model to paint it with this color. The brush paints all triangles near the click point.'}
              </p>
            </>
          )}
          {activeToolKind === 'direct' && (
            <>
              <NumField
                label="Extrude / offset (mm)"
                value={directDist}
                step={1}
                title="Distance to push or pull a face along its normal, or to move the new replacement face. Positive goes out, negative goes in."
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
              <div className="field-label">Replace face tilt</div>
              <NumField
                label="Tilt X (°)"
                value={faceTiltX}
                min={-75}
                max={75}
                step={1}
                title="Tilt the replacement face around its X axis in degrees"
                onChange={setFaceTiltX}
              />
              <NumField
                label="Tilt Y (°)"
                value={faceTiltY}
                min={-75}
                max={75}
                step={1}
                title="Tilt the replacement face around its Y axis in degrees"
                onChange={setFaceTiltY}
              />
              <div className="field-label">Hole</div>
              <NumField
                label="Diameter (mm)"
                value={holeDiameter}
                min={0.5}
                max={500}
                step={0.5}
                title="Diameter of a new hole in a picked face"
                onChange={setHoleDiameter}
              />
              <NumField
                label="Depth (mm)"
                value={holeDepth}
                min={0.1}
                max={1000}
                step={1}
                title="Depth of a blind hole in mm"
                onChange={setHoleDepth}
              />
              <div className="seg compact tool-seg">
                <button
                  type="button"
                  className={`seg-btn ${holeThrough ? 'active' : ''}`}
                  aria-pressed={holeThrough}
                  onClick={() => setHoleThrough(true)}
                >
                  Through
                </button>
                <button
                  type="button"
                  className={`seg-btn ${!holeThrough ? 'active' : ''}`}
                  aria-pressed={!holeThrough}
                  onClick={() => setHoleThrough(false)}
                >
                  Blind
                </button>
              </div>
              <div className="field-label">Variable fillet (mm)</div>
              <NumField
                label="Start radius"
                value={varRadiusStart}
                min={0.1}
                max={200}
                step={0.5}
                title="Radius at the start of a picked edge chain"
                onChange={setVarRadiusStart}
              />
              <NumField
                label="End radius"
                value={varRadiusEnd}
                min={0.1}
                max={200}
                step={0.5}
                title="Radius at the end of a picked edge chain"
                onChange={setVarRadiusEnd}
              />
              <p className="muted small tool-help">
                Click a flat face to extrude it, replace it, or cut a hole. Click an edge to chamfer, round or variable-round it. Curved
                rims and linked edges pick the whole edge chain. Shift-click more edges to add them, or Shift-click a picked edge to remove
                it. The angle limit sets which creases count as edges. Move, turn, size and pattern tools keep the feature list.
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
              <div className="field-label">Symmetry</div>
              <div className="seg compact tool-seg">
                {(['off', 'x', 'y', 'z'] as const).map((axis) => (
                  <button
                    key={axis}
                    type="button"
                    className={`seg-btn ${sculptSymmetry === axis ? 'active' : ''}`}
                    aria-pressed={sculptSymmetry === axis}
                    onClick={() => setSculptSymmetry(axis)}
                    title={axis === 'off' ? 'No symmetry' : `Mirror every brush dab across the ${axis.toUpperCase()} axis`}
                  >
                    {axis === 'off' ? 'Off' : axis.toUpperCase()}
                  </button>
                ))}
              </div>
              <label className="check-row" title="At the end of a stroke, remesh finer when the brush is smaller than the voxel size">
                <input type="checkbox" checked={sculptDynamic} onChange={(e) => setSculptDynamic(e.target.checked)} />
                <span>Dynamic topology</span>
              </label>
              <div className="field-label">Mask {sculptMasked > 0 ? `(${sculptMasked} cells)` : '(paint with the Mask brush)'}</div>
              <div className="row-actions">
                <button type="button" className="btn" onClick={invertSculptMask} title="Invert the sculpt mask">
                  Invert mask
                </button>
                <button type="button" className="btn" onClick={clearSculptMask} title="Clear the sculpt mask">
                  Clear mask
                </button>
              </div>
              <div className="field-label">Detail layers</div>
              <button
                type="button"
                className="btn wide"
                onClick={captureSculptLayer}
                title="Save the sculpted detail since the last layer as a layer you can hide or fade"
              >
                Save detail layer
              </button>
              {sculptLayers.map((layer) => (
                <div className="inline-op" key={layer.id}>
                  <button
                    type="button"
                    className="btn"
                    title={layer.visible ? 'Hide this layer' : 'Show this layer'}
                    onClick={() => setSculptLayerVisible(layer.id, !layer.visible)}
                  >
                    {layer.visible ? 'On' : 'Off'}
                  </button>
                  <span className="row-label">{layer.name}</span>
                  <NumField
                    value={layer.opacity}
                    min={0}
                    max={1}
                    step={0.05}
                    title="Layer strength from 0 to 1"
                    onChange={(v) => setSculptLayerOpacity(layer.id, v)}
                  />
                  <button type="button" className="btn" onClick={() => removeSculptLayer(layer.id)} title="Remove this detail layer">
                    Remove
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="btn wide subtle"
                disabled={!hasSelection}
                onClick={() => setBoxUv(selected?.uv !== 'box')}
                title="Store box-projected UV coordinates for the selected model on OBJ export"
              >
                {selected?.uv === 'box' ? 'Remove box UV' : 'Box UV for OBJ'}
              </button>
              <p className="muted small tool-help">
                Drag on the model to sculpt it. Brushes: Grab, Inflate, Draw, Clay, Flatten, Smooth, Pinch, Crease, Scrape, Twist, Texture
                and Mask. Inflate and Draw push out; negative strength pushes in. Masked cells do not move. Symmetry mirrors each dab.
                Dynamic topology refines the voxel grid at the end of a stroke. The grid limit is 1,500,000 cells. One Undo removes the last
                stroke only and sculpt stays on. Click Sculpt again to stop.
              </p>
            </>
          )}
        </div>
      )}
    </section>
  );
}
