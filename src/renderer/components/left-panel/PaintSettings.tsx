// Settings of the Paint tool.
import { useStore } from '../../store';
import { PAINT_SWATCHES } from '../../tool-options';
import { NumField } from './controls';

/** Colors, support paint, seams and fuzzy skin. */
export function PaintSettings() {
  const selectedId = useStore((s) => s.selectedId);
  const selectedIds = useStore((s) => s.selectedIds);
  const selected = useStore((s) => s.objects.find((o) => o.id === s.selectedId));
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
  const clearPaint = useStore((s) => s.clearPaint);
  const selectedBlocker = selected?.blocker === true;
  const hasSelection = selectedIds.length === 1 && !!selectedId && !selectedBlocker;
  return (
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
        Seam paint moves each layer's seam to the painted area. Fuzzy skin paint makes the outer wall rough there. Painted support, seam and
        fuzzy areas show in orange, green and orange-red on the model.
      </p>
      <button
        type="button"
        className="btn wide subtle"
        disabled={
          !hasSelection ||
          (!selected?.paint?.length && !selected?.supportPaint?.length && !selected?.seamPaint?.length && !selected?.fuzzyPaint?.length)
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
  );
}
