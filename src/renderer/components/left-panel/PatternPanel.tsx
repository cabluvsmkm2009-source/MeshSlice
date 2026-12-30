// Settings to repeat the selected model in a row or a circle.
import { useState } from 'react';
import { useStore, type PatternOptions } from '../../store';
import { NumField } from './controls';

/** It keeps its choices while it is closed. */
export function PatternPanel({ open }: { open: boolean }) {
  const applyPattern = useStore((s) => s.pattern);
  const patternBedX = useStore((s) => s.settings.bedX);
  const patternBedY = useStore((s) => s.settings.bedY);
  const [patternMode, setPatternMode] = useState<PatternOptions['mode']>('linear');
  const [patternCount, setPatternCount] = useState(3);
  const [patternDx, setPatternDx] = useState(40);
  const [patternDy, setPatternDy] = useState(0);
  const [patternDz, setPatternDz] = useState(0);
  const [patternAngle, setPatternAngle] = useState(120);
  const [patternCx, setPatternCx] = useState<number | null>(null);
  const [patternCy, setPatternCy] = useState<number | null>(null);
  if (!open) return null;
  return (
    <div className="tool-settings">
      <div className="tool-settings-head">
        <span className="tool-settings-title">Pattern</span>
      </div>
      <div className="seg">
        <button type="button" className={`seg-btn ${patternMode === 'linear' ? 'active' : ''}`} onClick={() => setPatternMode('linear')}>
          Linear array
        </button>
        <button
          type="button"
          className={`seg-btn ${patternMode === 'circular' ? 'active' : ''}`}
          onClick={() => setPatternMode('circular')}
        >
          Circular pattern
        </button>
      </div>
      <NumField
        label="Items (with this one)"
        value={patternCount}
        min={2}
        max={50}
        step={1}
        title="Total number of items, including the selected model (2 to 50)"
        onChange={setPatternCount}
      />
      {patternMode === 'linear' ? (
        <>
          <NumField
            label="Spacing X (mm)"
            value={patternDx}
            step={5}
            title="Distance between copies along X in mm"
            onChange={setPatternDx}
          />
          <NumField
            label="Spacing Y (mm)"
            value={patternDy}
            step={5}
            title="Distance between copies along Y in mm"
            onChange={setPatternDy}
          />
          <NumField
            label="Spacing Z (mm)"
            value={patternDz}
            step={5}
            title="Distance between copies along Z in mm"
            onChange={setPatternDz}
          />
        </>
      ) : (
        <>
          <NumField
            label="Spacing (°)"
            value={patternAngle}
            min={-360}
            max={360}
            step={15}
            title="Angle between each copy and the one before it, in degrees. 360 divided by the count makes an even full circle."
            onChange={setPatternAngle}
          />
          <NumField
            label="Center X (mm)"
            value={patternCx ?? patternBedX / 2}
            step={5}
            title="X of the turn center on the plate in mm (0 = left edge). Default is the middle of the plate."
            onChange={setPatternCx}
          />
          <NumField
            label="Center Y (mm)"
            value={patternCy ?? patternBedY / 2}
            step={5}
            title="Y of the turn center on the plate in mm (0 = front edge). Default is the middle of the plate."
            onChange={setPatternCy}
          />
          <p className="muted small">
            Copies turn around the center point. 360 ÷ items gives an even full circle; a smaller spacing makes part of a circle. Negative
            spacing turns the other way. The model keeps its own place and turn.
          </p>
        </>
      )}
      <button
        type="button"
        className="btn primary wide"
        title={
          patternMode === 'linear' ? 'Duplicate the model along the spacing vector' : 'Duplicate and turn the model around the center point'
        }
        onClick={() =>
          applyPattern({
            mode: patternMode,
            count: patternCount,
            dx: patternDx,
            dy: patternDy,
            dz: patternDz,
            angle: patternAngle,
            ...(patternMode === 'circular' ? { cx: patternCx ?? patternBedX / 2, cy: patternCy ?? patternBedY / 2 } : {}),
          })
        }
      >
        Apply pattern
      </button>
    </div>
  );
}
