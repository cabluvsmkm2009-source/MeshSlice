// Settings of the Face & edge tool.
import { useStore } from '../../store';
import { NumField } from './controls';

/** Distances, holes and fillets for picked faces and edges. */
export function DirectSettings() {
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
  return (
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
        Click a flat face to extrude it, replace it, or cut a hole. Click an edge to chamfer, round or variable-round it. Curved rims and
        linked edges pick the whole edge chain. Shift-click more edges to add them, or Shift-click a picked edge to remove it. The angle
        limit sets which creases count as edges. Move, turn, size and pattern tools keep the feature list.
      </p>
    </>
  );
}
