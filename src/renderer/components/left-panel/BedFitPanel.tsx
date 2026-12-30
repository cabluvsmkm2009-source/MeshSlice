// Settings to split the selected model into parts that fit the bed.
import { useState } from 'react';
import { useStore } from '../../store';
import { BED_JOINT_STYLES, type JointStyle } from '../../../core/split';
import { NumField } from './controls';

/** It keeps its choices while it is closed. */
export function BedFitPanel({ open, setModelAction }: { open: boolean; setModelAction: (action: null) => void }) {
  const selectedId = useStore((s) => s.selectedId);
  const splitForBed = useStore((s) => s.splitForBed);
  const autoSplitConnect = useStore((s) => s.autoSplitConnect);
  const patternBedX = useStore((s) => s.settings.bedX);
  const patternBedY = useStore((s) => s.settings.bedY);
  const bedZ = useStore((s) => s.settings.bedZ);
  const [jointStyle, setJointStyle] = useState<JointStyle>('pins');
  const [jointGap, setJointGap] = useState(0.25);
  const [jointSize, setJointSize] = useState(6);
  const [cutPosition, setCutPosition] = useState(50);
  const [smartCuts, setSmartCuts] = useState(true);
  if (!open) return null;
  return (
    <div className="tool-settings">
      <div className="tool-settings-head">
        <span className="tool-settings-title">Cut to fit bed</span>
      </div>
      <div className="row-label">Joints</div>
      <div className="seg">
        {BED_JOINT_STYLES.map((j) => (
          <button
            key={j.id}
            type="button"
            className={`seg-btn ${jointStyle === j.id ? 'active' : ''}`}
            title={j.title}
            onClick={() => setJointStyle(j.id)}
          >
            {j.label}
          </button>
        ))}
      </div>
      {jointStyle !== 'none' && (
        <>
          <NumField
            label="Joint size (mm)"
            value={jointSize}
            min={2}
            max={20}
            step={0.5}
            title="Pin diameter and depth. Tab width is twice this size, tab height is 4/3 of it."
            onChange={setJointSize}
          />
          <NumField
            label="Joint gap (mm)"
            value={jointGap}
            min={0.05}
            max={2}
            step={0.05}
            title="Small gap around each pin or tab so the parts fit together"
            onChange={setJointGap}
          />
        </>
      )}
      <label className="check-row" title="Moves each cut to a simple cross-section, away from thin walls, small bits and flat faces">
        <input type="checkbox" checked={smartCuts} onChange={(e) => setSmartCuts(e.target.checked)} />
        <span>Find the best places to cut</span>
      </label>
      {!smartCuts && (
        <NumField
          label="Cut position (%)"
          value={cutPosition}
          min={20}
          max={80}
          step={5}
          title="Place of a single cut on an axis, from 20% to 80% of the length. 50% is the middle. Used only on axes that need one cut."
          onChange={setCutPosition}
        />
      )}
      <p className="muted small">
        Cuts the selected model into parts that fit your {patternBedX} × {patternBedY} × {bedZ} mm bed, along the axes that are too long. A
        model that already fits an axis is not cut on it. Flat = plain cut faces. Pins = round pins in matching holes. Tabs = square tabs in
        matching slots. Plug, dowel and snap add the named connectors. The parts are arranged on the plate (turned 90° when that helps them
        fit). Paint stays on the parts that own it. One undo step. Plane cut has dovetail connectors too.
      </p>
      <button
        type="button"
        className="btn primary wide"
        title="Cut the selected model into parts that fit the bed"
        onClick={() => {
          setModelAction(null);
          if (selectedId)
            splitForBed(selectedId, {
              joint: jointStyle,
              gap: jointGap,
              jointSize,
              cutPosition: cutPosition / 100,
              smart: smartCuts,
            });
        }}
      >
        Cut to fit bed
      </button>
      <button
        type="button"
        className="btn wide"
        title="Auto-orient the model, split it to fit the bed with snap connectors, and arrange the parts on the plate"
        onClick={() => {
          setModelAction(null);
          if (selectedId) autoSplitConnect(selectedId);
        }}
      >
        Turn, cut and add snap joints
      </button>
    </div>
  );
}
