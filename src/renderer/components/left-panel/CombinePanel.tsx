// Settings to combine the selected model with a shape or another model.
import { useState } from 'react';
import { SHAPE_LABELS, useStore, type BoolOp, type ShapeKind } from '../../store';
import { OPS, SHAPES } from './constants';

/** It keeps its choices while it is closed. */
export function CombinePanel({
  open,
  setModelAction,
  toolActive,
}: {
  open: boolean;
  setModelAction: (action: null) => void;
  toolActive: boolean;
}) {
  const objects = useStore((s) => s.objects);
  const selectedId = useStore((s) => s.selectedId);
  const startTool = useStore((s) => s.startTool);
  const [op, setOp] = useState<BoolOp>('subtract');
  const [shape, setShape] = useState<ShapeKind>('box');
  const [operandMode, setOperandMode] = useState<'shape' | 'object'>('shape');
  const [operandId, setOperandId] = useState('');
  // Second model for the Combine tool: another visible model on the plate.
  const combineChoices = objects.filter((o) => !o.blocker && o.visible && o.id !== selectedId);
  const combineOperand = combineChoices.find((o) => o.id === operandId) ?? combineChoices[0] ?? null;
  if (!open) return null;
  return (
    <div className="tool-settings">
      <div className="tool-settings-head">
        <span className="tool-settings-title">Combine</span>
      </div>
      <div className="seg">
        {OPS.map((o) => (
          <button key={o.id} className={`seg-btn ${op === o.id ? 'active' : ''}`} onClick={() => setOp(o.id)} disabled={toolActive}>
            {o.label}
          </button>
        ))}
      </div>
      <div className="row-label">Operand</div>
      <div className="seg">
        <button
          type="button"
          className={`seg-btn ${operandMode === 'shape' ? 'active' : ''}`}
          onClick={() => setOperandMode('shape')}
          disabled={toolActive}
        >
          Shape
        </button>
        <button
          type="button"
          className={`seg-btn ${operandMode === 'object' ? 'active' : ''}`}
          onClick={() => setOperandMode('object')}
          disabled={toolActive}
        >
          Object
        </button>
      </div>
      {operandMode === 'shape' ? (
        <>
          <div className="row-label">Shape</div>
          <div className="seg">
            {SHAPES.map((k) => (
              <button key={k} className={`seg-btn ${shape === k ? 'active' : ''}`} onClick={() => setShape(k)} disabled={toolActive}>
                {SHAPE_LABELS[k]}
              </button>
            ))}
          </div>
        </>
      ) : combineOperand ? (
        <>
          <div className="row-label">Second object</div>
          <select
            className="combine-select"
            value={combineOperand.id}
            onChange={(e) => setOperandId(e.target.value)}
            disabled={toolActive}
            title="Pick the other model to use as the operand"
            aria-label="Second object"
          >
            {combineChoices.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </>
      ) : (
        <p className="muted small">No other visible model on the plate. Add or show a second model first.</p>
      )}
      <button
        type="button"
        className="btn primary wide"
        disabled={operandMode === 'object' && !combineOperand}
        title={
          operandMode === 'object'
            ? 'Move or turn the second model with the gizmo, then apply the combine'
            : 'Place the shape on the model. Move, turn or resize it with the gizmo, then apply the combine'
        }
        onClick={() => {
          setModelAction(null);
          if (operandMode === 'object' && combineOperand) {
            startTool({ kind: 'boolean', shape, op, operandId: combineOperand.id });
          } else {
            startTool({ kind: 'boolean', shape, op });
          }
        }}
      >
        {operandMode === 'object' && combineOperand
          ? `Combine with ${combineOperand.name}`
          : `Place ${SHAPE_LABELS[shape].toLowerCase()} on model`}
      </button>
    </div>
  );
}
