import { useEffect, useState } from 'react';
import { SHAPE_LABELS, useStore, type BoolOp, type PatternOptions, type ShapeKind } from '../../store';
import { BED_JOINT_STYLES, type JointStyle } from '../../../core/split';
import { ActionTile, AXES, NumField } from './controls';
import { MODEL_ACTIONS, OPS, SHAPES, type ModelAction } from './constants';

export function EditModelSection({ active }: { active: boolean }) {
  const objects = useStore((s) => s.objects);
  const selectedId = useStore((s) => s.selectedId);
  const selectedIds = useStore((s) => s.selectedIds);
  const selected = useStore((s) => s.objects.find((o) => o.id === s.selectedId));
  const tool = useStore((s) => s.tool);
  const startTool = useStore((s) => s.startTool);
  const cancelTool = useStore((s) => s.cancelTool);
  const splitParts = useStore((s) => s.splitParts);
  const smooth = useStore((s) => s.smooth);
  const simplify = useStore((s) => s.simplify);
  const repairMesh = useStore((s) => s.repairMesh);
  const dropToBed = useStore((s) => s.dropToBed);
  const centerOnPlate = useStore((s) => s.centerOnPlate);
  const autoArrange = useStore((s) => s.autoArrange);
  const mirror = useStore((s) => s.mirror);
  const hollow = useStore((s) => s.hollow);
  const fillet = useStore((s) => s.fillet);
  const chamfer = useStore((s) => s.chamfer);
  const applyPattern = useStore((s) => s.pattern);
  const splitForBed = useStore((s) => s.splitForBed);
  const autoOrient = useStore((s) => s.autoOrient);
  const makeOverhangsPrintable = useStore((s) => s.makeOverhangsPrintable);
  const autoSplitConnect = useStore((s) => s.autoSplitConnect);
  const patternBedX = useStore((s) => s.settings.bedX);
  const patternBedY = useStore((s) => s.settings.bedY);
  const bedZ = useStore((s) => s.settings.bedZ);

  const [modelAction, setModelAction] = useState<ModelAction | null>(null);
  const [op, setOp] = useState<BoolOp>('subtract');
  const [shape, setShape] = useState<ShapeKind>('box');
  const [operandMode, setOperandMode] = useState<'shape' | 'object'>('shape');
  const [operandId, setOperandId] = useState('');
  const [patternMode, setPatternMode] = useState<PatternOptions['mode']>('linear');
  const [patternCount, setPatternCount] = useState(3);
  const [patternDx, setPatternDx] = useState(40);
  const [patternDy, setPatternDy] = useState(0);
  const [patternDz, setPatternDz] = useState(0);
  const [patternAngle, setPatternAngle] = useState(120);
  const [patternCx, setPatternCx] = useState<number | null>(null);
  const [patternCy, setPatternCy] = useState<number | null>(null);
  const [jointStyle, setJointStyle] = useState<JointStyle>('pins');
  const [jointGap, setJointGap] = useState(0.25);
  const [jointSize, setJointSize] = useState(6);
  const [cutPosition, setCutPosition] = useState(50);
  const [smartCuts, setSmartCuts] = useState(true);
  const [wall, setWall] = useState(2);
  const [drainDia, setDrainDia] = useState(0);
  const [drainCount, setDrainCount] = useState(2);
  const [roundRadius, setRoundRadius] = useState(2);
  const [bevel, setBevel] = useState(2);

  const selectedBlocker = selected?.blocker === true;
  const hasSelection = selectedIds.length === 1 && !!selectedId && !selectedBlocker;
  const toolActive = tool !== null;
  const canEdit = hasSelection && !toolActive;
  // Second model for the Combine tool: another visible model on the plate.
  const combineChoices = objects.filter((o) => !o.blocker && o.visible && o.id !== selectedId);
  const combineOperand = combineChoices.find((o) => o.id === operandId) ?? combineChoices[0] ?? null;
  // The open Edit model settings box belongs to the selected model: close it when the selection changes or editing stops.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change of the selection closes the box.
  useEffect(() => {
    setModelAction(null);
  }, [selectedId, selectedIds.length, canEdit]);
  // Amount settings for the Hollow, Round and Chamfer tiles: one settings box for all three.
  const amountAction =
    modelAction === 'round'
      ? {
          label: 'Round',
          field: 'Radius (mm)',
          title: 'Radius in mm',
          value: roundRadius,
          min: 0.2,
          tip: 'Round the sharp outer edges',
          onChange: setRoundRadius,
          run: (id: string, v: number) => fillet(id, v),
        }
      : modelAction === 'chamfer'
        ? {
            label: 'Chamfer',
            field: 'Size (mm)',
            title: 'Chamfer size in mm',
            value: bevel,
            min: 0.2,
            tip: 'Cut the sharp outer edges at 45 degrees',
            onChange: setBevel,
            run: (id: string, v: number) => chamfer(id, v),
          }
        : null;

  if (!active) return null;

  return (
    <section className="section">
      <div className="section-head">
        <h3>Edit model</h3>
      </div>
      {!hasSelection && <p className="muted small">Select an object to edit it.</p>}
      <div className="tool-grid">
        <ActionTile
          icon="split"
          label="Split parts"
          title="Split the model into one object for each separate piece"
          disabled={!canEdit}
          onClick={() => selectedId && splitParts(selectedId)}
        />
        <ActionTile
          icon="smooth"
          label="Smooth"
          title="Soften the surface"
          disabled={!canEdit}
          onClick={() => selectedId && smooth(selectedId)}
        />
        <ActionTile
          icon="simplify"
          label="Simplify"
          title="Reduce triangle count"
          disabled={!canEdit}
          onClick={() => selectedId && simplify(selectedId)}
        />
        <ActionTile
          icon="repair"
          label="Repair"
          title="Check the mesh, close holes, fix flipped normals, remove bad triangles and clean self-intersections"
          disabled={!canEdit}
          onClick={() => selectedId && repairMesh(selectedId)}
        />
        <ActionTile
          icon="drop"
          label="Drop to bed"
          title="Move the model down onto the bed"
          disabled={!canEdit}
          onClick={() => selectedId && dropToBed(selectedId)}
        />
        <ActionTile
          icon="center"
          label="Center"
          title="Move the model to the middle of the plate"
          disabled={!canEdit}
          onClick={() => selectedId && centerOnPlate(selectedId)}
        />
        {AXES.map((label, i) => (
          <ActionTile
            key={label}
            icon="mirror"
            label={`Mirror ${label}`}
            title={`Mirror the model on ${label}`}
            disabled={!canEdit}
            onClick={() => selectedId && mirror(selectedId, i as 0 | 1 | 2)}
          />
        ))}
        <ActionTile
          icon="arrange"
          label="Auto-arrange"
          title="Lay objects out on the plate"
          disabled={objects.length < 2 || toolActive}
          onClick={autoArrange}
        />
        {MODEL_ACTIONS.map((a) => {
          // While a combined shape is being placed, the Combine tile stays lit and a click on it stops the tool.
          const combineRunning = a.id === 'combine' && tool?.kind === 'boolean';
          return (
            <ActionTile
              key={a.id}
              icon={a.icon}
              label={a.label}
              title={
                combineRunning
                  ? 'Combine is on. Click again to stop it.'
                  : modelAction === a.id
                    ? `${a.label} is open. Click again to close it.`
                    : a.title
              }
              disabled={combineRunning ? false : !canEdit}
              active={combineRunning || (modelAction === a.id && canEdit)}
              onClick={() => {
                if (combineRunning) {
                  setModelAction(null);
                  cancelTool();
                } else {
                  setModelAction(modelAction === a.id ? null : a.id);
                }
              }}
            />
          );
        })}
        <ActionTile
          icon="cut"
          label="Plane cut"
          title={tool?.kind === 'cut' ? 'Plane cut is on. Click again to stop it.' : 'Split the selected object in two with a plane'}
          disabled={!hasSelection}
          active={tool?.kind === 'cut'}
          onClick={() => {
            setModelAction(null);
            if (tool?.kind === 'cut') cancelTool();
            else startTool({ kind: 'cut' });
          }}
        />
        <ActionTile
          icon="layflat"
          label="Auto-orient"
          title="Turn the selected model so the face with the least overhang sits on the bed"
          disabled={!hasSelection || toolActive}
          onClick={() => selectedId && autoOrient(selectedId)}
        />
        <ActionTile
          icon="bedfit"
          label="Auto split"
          title="Auto-orient, split to fit the bed with snap connectors and lay the parts out on the plate"
          disabled={!hasSelection || toolActive}
          onClick={() => selectedId && autoSplitConnect(selectedId)}
        />
        <ActionTile
          icon="layer"
          label="Overhang support"
          title="Paint downward overhang faces as support enforcers and turn support on. This is support paint, not a model shape change."
          disabled={!canEdit || selected?.negative === true || selected?.modifier === true}
          onClick={() => selectedId && makeOverhangsPrintable(selectedId)}
        />
        <ActionTile
          icon="blocker"
          label="Blocker"
          title={
            tool?.kind === 'blocker'
              ? 'Blocker is on. Click again to stop it.'
              : 'Add a box that stops support where it sits. Move, turn or resize it after you add it.'
          }
          disabled={!hasSelection}
          active={tool?.kind === 'blocker'}
          onClick={() => {
            setModelAction(null);
            if (tool?.kind === 'blocker') cancelTool();
            else startTool({ kind: 'blocker' });
          }}
        />
      </div>
      {canEdit && amountAction && (
        <div className="tool-settings">
          <div className="tool-settings-head">
            <span className="tool-settings-title">{amountAction.label}</span>
          </div>
          <NumField
            label={amountAction.field}
            value={amountAction.value}
            min={amountAction.min}
            max={100}
            step={0.2}
            title={amountAction.title}
            onChange={amountAction.onChange}
          />
          <button
            type="button"
            className="btn primary wide"
            onClick={() => selectedId && amountAction.run(selectedId, amountAction.value)}
            title={amountAction.tip}
          >
            Apply
          </button>
        </div>
      )}
      {modelAction === 'hollow' && canEdit && (
        <div className="tool-settings">
          <div className="tool-settings-head">
            <span className="tool-settings-title">Hollow</span>
          </div>
          <NumField
            label="Wall thickness (mm)"
            value={wall}
            min={0.4}
            max={100}
            step={0.2}
            title="Wall thickness in mm"
            onChange={setWall}
          />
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
            Drain holes go through the bottom wall into the inside, so liquid resin or loose powder can run out. Set the diameter to 0 for
            no holes.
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
      )}
      {modelAction === 'combine' && canEdit && (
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
      )}
      {modelAction === 'bedfit' && canEdit && (
        <div className="tool-settings">
          <div className="tool-settings-head">
            <span className="tool-settings-title">Fit to bed</span>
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
            Cuts the selected model into parts that fit your {patternBedX} × {patternBedY} × {bedZ} mm bed, along the axes that are too
            long. A model that already fits an axis is not cut on it. Flat = plain cut faces. Pins = round pins in matching holes. Tabs =
            square tabs in matching slots. Plug, dowel and snap add the named connectors. The parts are arranged on the plate (turned 90°
            when that helps them fit). Paint stays on the parts that own it. One undo step. Plane cut has dovetail connectors too.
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
            Split to fit bed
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
            Auto split &amp; connect
          </button>
        </div>
      )}
      {modelAction === 'pattern' && canEdit && (
        <div className="tool-settings">
          <div className="tool-settings-head">
            <span className="tool-settings-title">Pattern</span>
          </div>
          <div className="seg">
            <button
              type="button"
              className={`seg-btn ${patternMode === 'linear' ? 'active' : ''}`}
              onClick={() => setPatternMode('linear')}
            >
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
                Copies turn around the center point. 360 ÷ items gives an even full circle; a smaller spacing makes part of a circle.
                Negative spacing turns the other way. The model keeps its own place and turn.
              </p>
            </>
          )}
          <button
            type="button"
            className="btn primary wide"
            title={
              patternMode === 'linear'
                ? 'Duplicate the model along the spacing vector'
                : 'Duplicate and turn the model around the center point'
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
      )}
      <p className="muted small">
        Hollow, round, chamfer, combine and pattern work on one model. Round and chamfer change the outer edges. Split parts makes one
        object for each separate piece.
      </p>
    </section>
  );
}
