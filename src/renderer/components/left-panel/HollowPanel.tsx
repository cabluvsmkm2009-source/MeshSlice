// Settings to hollow the selected model.
import { useState } from 'react';
import { useStore } from '../../store';
import { NumField } from './controls';

/** It keeps its choices while it is closed. */
export function HollowPanel({ open }: { open: boolean }) {
  const selectedId = useStore((s) => s.selectedId);
  const hollow = useStore((s) => s.hollow);
  const [wall, setWall] = useState(2);
  const [drainDia, setDrainDia] = useState(0);
  const [drainCount, setDrainCount] = useState(2);
  if (!open) return null;
  return (
    <div className="tool-settings">
      <div className="tool-settings-head">
        <span className="tool-settings-title">Hollow</span>
      </div>
      <NumField label="Wall thickness (mm)" value={wall} min={0.4} max={100} step={0.2} title="Wall thickness in mm" onChange={setWall} />
      <NumField
        label="Drain hole diameter (mm)"
        value={drainDia}
        min={0}
        max={50}
        step={0.5}
        title="Diameter of the drain holes through the bottom wall in mm. 0 = no drain holes."
        onChange={setDrainDia}
      />
      <NumField
        label="Drain holes (1 to 6)"
        value={drainCount}
        min={1}
        max={6}
        step={1}
        title="How many drain holes to cut through the bottom wall"
        onChange={setDrainCount}
      />
      <p className="muted small">
        Drain holes go through the bottom wall into the inside, so liquid resin or loose powder can run out. Set the diameter to 0 for no
        holes.
      </p>
      <button
        type="button"
        className="btn primary wide"
        title="Remove the inside, keep this wall, and add the drain holes"
        onClick={() => selectedId && hollow(selectedId, wall, drainDia > 0 ? { diameter: drainDia, count: drainCount } : undefined)}
      >
        Apply
      </button>
    </div>
  );
}
