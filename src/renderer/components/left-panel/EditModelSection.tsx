import { CombinePanel } from './CombinePanel';
import { BedFitPanel } from './BedFitPanel';
import { PatternPanel } from './PatternPanel';
import { HollowPanel } from './HollowPanel';
import { useEffect, useState } from 'react';
import { useStore } from '../../store';
import { ActionTile, AXES, NumField } from './controls';
import { MODEL_ACTIONS, type ModelAction } from './constants';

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
  const fillet = useStore((s) => s.fillet);
  const chamfer = useStore((s) => s.chamfer);
  const autoOrient = useStore((s) => s.autoOrient);
  const makeOverhangsPrintable = useStore((s) => s.makeOverhangsPrintable);
  const autoSplitConnect = useStore((s) => s.autoSplitConnect);

  const [modelAction, setModelAction] = useState<ModelAction | null>(null);
  const [roundRadius, setRoundRadius] = useState(2);
  const [bevel, setBevel] = useState(2);

  const selectedBlocker = selected?.blocker === true;
  const hasSelection = selectedIds.length === 1 && !!selectedId && !selectedBlocker;
  const toolActive = tool !== null;
  const canEdit = hasSelection && !toolActive;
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
      <HollowPanel open={modelAction === 'hollow' && canEdit} />
      <CombinePanel open={modelAction === 'combine' && canEdit} setModelAction={setModelAction} toolActive={toolActive} />
      <BedFitPanel open={modelAction === 'bedfit' && canEdit} setModelAction={setModelAction} />
      <PatternPanel open={modelAction === 'pattern' && canEdit} />
      <p className="muted small">
        Hollow, round, chamfer, combine and pattern work on one model. Round and chamfer change the outer edges. Split parts makes one
        object for each separate piece.
      </p>
    </section>
  );
}
