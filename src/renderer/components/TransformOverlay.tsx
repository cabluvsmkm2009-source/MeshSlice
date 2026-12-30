import { useEffect, useState } from 'react';
import { useStore, worldDims, type GizmoMode } from '../store';
import { GIZMO_MODES, ToolIcon } from '../tool-icons';
import type { Vec3 } from '../../core/types';

const AXES = ['X', 'Y', 'Z'] as const;

/** Allowed range for the custom Drag speed (1 is normal; below 1 is finer, above 1 is faster). */
const SPEED_MIN = 0.1;
const SPEED_MAX = 10;
const SPEED_STEP = 0.25;

const fmtNum = (v: number) => {
  const r = Math.round(v * 100) / 100;
  return String(Object.is(r, -0) ? 0 : r);
};

function replaceAxis(vec: Vec3, index: number, value: number): Vec3 {
  const next = [...vec] as Vec3;
  next[index] = value;
  return next;
}

/** Small number box for one axis: the axis letter, then the value. Typing works freely; every valid number is sent. */
function AxisField(props: {
  axis: string;
  value: number;
  min?: number;
  step?: number;
  disabled?: boolean;
  title?: string;
  onChange: (v: number) => void;
}) {
  const [focused, setFocused] = useState(false);
  const [text, setText] = useState(fmtNum(props.value));
  useEffect(() => {
    if (!focused) setText(fmtNum(props.value));
  }, [props.value, focused]);
  const commit = (raw: string) => {
    setText(raw);
    const v = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(v)) return;
    let next = v;
    if (props.min !== undefined) next = Math.max(props.min, next);
    props.onChange(next);
  };
  return (
    <label className="tf-axis" title={props.title}>
      <span className="tf-axis-label">{props.axis}</span>
      <input
        type="number"
        value={text}
        min={props.min}
        step={props.step ?? 1}
        disabled={props.disabled}
        aria-label={`${props.axis}: ${props.title ?? ''}`}
        title={props.title}
        onFocus={() => {
          setFocused(true);
          setText(fmtNum(props.value));
        }}
        onChange={(e) => commit(e.target.value)}
        onBlur={() => {
          setFocused(false);
          setText(fmtNum(props.value));
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
      />
    </label>
  );
}

/** Custom drag speed number box. Typing works freely; every valid number goes to the store, which limits it to 0.1–10. */
function SpeedField(props: { value: number; onChange: (v: number) => void }) {
  const [focused, setFocused] = useState(false);
  const [text, setText] = useState(fmtNum(props.value));
  useEffect(() => {
    if (!focused) setText(fmtNum(props.value));
  }, [props.value, focused]);
  const commit = (raw: string) => {
    setText(raw);
    const v = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(v)) return;
    props.onChange(v);
  };
  const title = `Drag speed: 1 is normal. Below 1 is finer, above 1 is faster (allowed ${SPEED_MIN} to ${SPEED_MAX}).`;
  return (
    <div className="tf-speed" role="group" aria-label="Drag speed">
      <span className="tf-title">Drag speed</span>
      <label className="tf-axis" title={title}>
        <input
          type="number"
          value={text}
          min={SPEED_MIN}
          max={SPEED_MAX}
          step={SPEED_STEP}
          aria-label="Drag speed multiplier"
          title={title}
          onFocus={() => {
            setFocused(true);
            setText(fmtNum(props.value));
          }}
          onChange={(e) => commit(e.target.value)}
          onBlur={() => {
            setFocused(false);
            setText(fmtNum(props.value));
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
        />
        <span className="tf-axis-label">×</span>
      </label>
    </div>
  );
}

function LockIcon({ locked }: { locked: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="5" y="11" width="14" height="9" rx="2" />
      {locked ? <path d="M8 11V8a4 4 0 0 1 8 0v3" /> : <path d="M8 11V8a4 4 0 0 1 7.5-2" />}
      <circle cx="12" cy="15.5" r="1.4" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * Transform bar in the top left corner of the view: the Move, Rotate and Scale icon buttons, then the
 * position, rotation or size boxes for the selected button when one model is selected, then the custom
 * Drag speed. The lock button keeps the three sizes in proportion: change one and the other two follow.
 */
export function TransformOverlay() {
  const selected = useStore((s) => s.objects.find((o) => o.id === s.selectedId) ?? null);
  const selectedIds = useStore((s) => s.selectedIds);
  const tool = useStore((s) => s.tool);
  const gizmoMode = useStore((s) => s.gizmoMode);
  const setGizmoMode = useStore((s) => s.setGizmoMode);
  const gizmoSpeed = useStore((s) => s.gizmoSpeed);
  const setGizmoSpeed = useStore((s) => s.setGizmoSpeed);
  const cancelTool = useStore((s) => s.cancelTool);
  const updateTransform = useStore((s) => s.updateTransform);
  const duplicate = useStore((s) => s.duplicate);
  const [lockScale, setLockScale] = useState(false);

  // The cut, combine shapes and support blocker tools use the gizmo. The other tools hide it.
  const usesGizmo = tool !== null && (tool.kind === 'cut' || tool.kind === 'boolean' || tool.kind === 'blocker');
  const modalTool = tool !== null && !usesGizmo;
  const pick = (mode: GizmoMode) => {
    if (modalTool) cancelTool();
    setGizmoMode(mode);
  };

  const toolActive = tool !== null;
  const single = selected !== null && selectedIds.length === 1;
  const localBox = selected ? selected.manifold.boundingBox() : null;
  const localDims: Vec3 = localBox
    ? [localBox.max[0] - localBox.min[0], localBox.max[1] - localBox.min[1], localBox.max[2] - localBox.min[2]]
    : [1, 1, 1];
  const worldSize = selected && single ? worldDims(selected) : null;

  const setSize = (i: number, v: number) => {
    if (!selected) return;
    const size = Math.max(0.1, v);
    if (!lockScale) {
      updateTransform(selected.id, { scale: replaceAxis(selected.scale, i, size / localDims[i]) });
      return;
    }
    // Locked: all three axes scale by the same factor, so the shape keeps its proportions.
    const sizes = selected.scale.map((s, j) => localDims[j] * s);
    const current = sizes[i] > 0 ? sizes[i] : 1;
    // A proportional change stops at the smallest allowed size (0.1 mm) instead of squashing one axis only.
    const minFactor = Math.max(...sizes.map((d) => (d > 0 ? 0.1 / d : 1)));
    const factor = Math.max(minFactor, size / current);
    updateTransform(selected.id, { scale: selected.scale.map((s) => s * factor) as Vec3 });
  };

  const modeLabel = gizmoMode === 'translate' ? 'Position (mm)' : gizmoMode === 'rotate' ? 'Rotation (°)' : 'Size (mm)';
  const blockedScale = tool?.kind === 'cut' && gizmoMode === 'scale';

  return (
    <div className="transform-overlay" role="group" aria-label="Transform">
      <div className="tf-icons" role="group" aria-label="Move, rotate and scale">
        {GIZMO_MODES.map((m) => {
          const isActive = (tool === null || usesGizmo) && gizmoMode === m.id;
          const blocked = tool?.kind === 'cut' && m.id === 'scale';
          return (
            <button
              key={m.id}
              type="button"
              className={`tf-btn ${isActive ? 'active' : ''}`}
              aria-pressed={isActive}
              aria-label={m.label}
              disabled={blocked}
              onClick={() => pick(m.id)}
              title={blocked ? 'The cut plane can turn, but it cannot scale. Use Rotate.' : m.title}
            >
              <ToolIcon name={m.icon} />
              <span className="tf-btn-label">{m.label}</span>
            </button>
          );
        })}
      </div>

      {single && !toolActive && (
        <div className="tf-icons" role="group" aria-label="Copy">
          <button
            type="button"
            className="tf-btn"
            onClick={() => duplicate(selected.id)}
            title="Add a copy next to the model in a row (Ctrl+D). More copies fill the row, then start the next row."
          >
            <span className="tf-btn-label">Copy</span>
          </button>
        </div>
      )}

      {single && (
        <div className="tf-fields" role="group" aria-label={modeLabel}>
          <span className="tf-title">{modeLabel}</span>
          {AXES.map((label, i) => {
            if (gizmoMode === 'translate') {
              return (
                <AxisField
                  key={label}
                  axis={label}
                  value={selected.position[i]}
                  step={1}
                  disabled={toolActive}
                  title={`Position on ${label} in mm`}
                  onChange={(v) => updateTransform(selected.id, { position: replaceAxis(selected.position, i, v) })}
                />
              );
            }
            if (gizmoMode === 'rotate') {
              return (
                <AxisField
                  key={label}
                  axis={label}
                  value={selected.rotation[i]}
                  step={5}
                  disabled={toolActive}
                  title={`Rotation around ${label} in degrees`}
                  onChange={(v) => updateTransform(selected.id, { rotation: replaceAxis(selected.rotation, i, v) })}
                />
              );
            }
            return (
              <AxisField
                key={label}
                axis={label}
                value={localDims[i] * selected.scale[i]}
                min={0.1}
                step={1}
                disabled={toolActive}
                title={`Size along the object ${label} axis in mm${lockScale ? ' (proportional: the other two sizes follow)' : ''}`}
                onChange={(v) => setSize(i, v)}
              />
            );
          })}
          {gizmoMode === 'scale' && (
            <button
              type="button"
              className={`tf-lock ${lockScale ? 'active' : ''}`}
              aria-pressed={lockScale}
              aria-label={lockScale ? 'Unlock the sizes' : 'Lock the sizes'}
              disabled={blockedScale}
              onClick={() => setLockScale((v) => !v)}
              title={
                lockScale
                  ? 'Sizes are locked in proportion. Click to unlock.'
                  : 'Lock the sizes: change one and the other two follow, so the model stays in proportion.'
              }
            >
              <LockIcon locked={lockScale} />
            </button>
          )}
        </div>
      )}

      <SpeedField value={gizmoSpeed} onChange={setGizmoSpeed} />

      {single && worldSize && (
        <span className="tf-onplate" title="Size on the plate after rounding and turning">
          {worldSize[0].toFixed(1)} × {worldSize[1].toFixed(1)} × {worldSize[2].toFixed(1)} mm
        </span>
      )}
    </div>
  );
}
