// Settings of the Sculpt tool.
import { useStore } from '../../store';
import { SCULPT_BRUSHES, type SculptBrush } from '../../../core/sculpt';
import { NumField } from './controls';

/** Brush, voxels, symmetry, mask and detail layers. */
export function SculptSettings() {
  const selectedId = useStore((s) => s.selectedId);
  const selectedIds = useStore((s) => s.selectedIds);
  const selected = useStore((s) => s.objects.find((o) => o.id === s.selectedId));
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
  const selectedBlocker = selected?.blocker === true;
  const hasSelection = selectedIds.length === 1 && !!selectedId && !selectedBlocker;
  return (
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
        Drag on the model to sculpt it. Brushes: Grab, Inflate, Draw, Clay, Flatten, Smooth, Pinch, Crease, Scrape, Twist, Texture and Mask.
        Inflate and Draw push out; negative strength pushes in. Masked cells do not move. Symmetry mirrors each dab. Dynamic topology
        refines the voxel grid at the end of a stroke. The grid limit is 1,500,000 cells. One Undo removes the last stroke only and sculpt
        stays on. Click Sculpt again to stop.
      </p>
    </>
  );
}
