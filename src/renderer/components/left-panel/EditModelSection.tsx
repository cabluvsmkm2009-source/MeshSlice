import { CombinePanel } from './CombinePanel';
import { BedFitPanel } from './BedFitPanel';
import { PatternPanel } from './PatternPanel';
import { HollowPanel } from './HollowPanel';
import { RepairPanel } from './RepairPanel';
import { useEffect, useState } from 'react';
import { useStore } from '../../store';
import { ActionTile, NumField } from './controls';
import { REPAIR_MESH_ACTION } from './repair-copy';
import { MODEL_ACTIONS, type ModelAction } from './constants';

export function EditModelSection({ active }: { active: boolean }) {
  const selectedId = useStore((s) => s.selectedId);
  const selectedIds = useStore((s) => s.selectedIds);
  const selected = useStore((s) => s.objects.find((o) => o.id === s.selectedId));
  const tool = useStore((s) => s.tool);
  const startTool = useStore((s) => s.startTool);
  const cancelTool = useStore((s) => s.cancelTool);
  const splitParts = useStore((s) => s.splitParts);
  const smooth = useStore((s) => s.smooth);
  const simplify = useStore((s) => s.simplify);
  const fillet = useStore((s) => s.fillet);
  const chamfer = useStore((s) => s.chamfer);
  const repairMesh = useStore((s) => s.repairMesh);

  const [modelAction, setModelAction] = useState<ModelAction | null>(null);
  const [edgeStyle, setEdgeStyle] = useState<'round' | 'chamfer'>('round');
  const [edgeSize, setEdgeSize] = useState(2);

  const selectedBlocker = selected?.blocker === true;
  const hasSelection = selectedIds.length === 1 && !!selectedId && !selectedBlocker;
  const toolActive = tool !== null;
  const canEdit = hasSelection && !toolActive;
  // The open Edit model settings box belongs to the selected model: close it when the selection changes or editing stops.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change of the selection closes the box.
  useEffect(() => {
    setModelAction(null);
  }, [selectedId, selectedIds.length, canEdit]);
  if (!active) return null;

  return (
    <section className="section">
      <div className="section-head">
        <h3>Shape</h3>
      </div>
      {!hasSelection && <p className="muted small">Select an object to edit it.</p>}
      <div className="tool-grid">
        <ActionTile
          icon="split"
          label="Separate pieces"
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
          label="Repair mesh"
          title={modelAction === 'repair' ? 'Repair mesh is open. Click again to close it.' : REPAIR_MESH_ACTION}
          disabled={!canEdit}
          active={modelAction === 'repair' && canEdit}
          onClick={() => {
            if (modelAction === 'repair') {
              setModelAction(null);
            } else {
              setModelAction('repair');
              // The same action as Repair mesh in the Checks panel; the panel shows the result and options.
              if (selectedId) void repairMesh(selectedId);
            }
          }}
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
      </div>
      {canEdit && modelAction === 'edges' && selectedId && (
        <div className="tool-settings">
          <div className="tool-settings-head">
            <span className="tool-settings-title">Round edges</span>
          </div>
          <div className="seg compact tool-seg">
            {(['round', 'chamfer'] as const).map((m) => (
              <button key={m} type="button" className={`seg-btn ${edgeStyle === m ? 'active' : ''}`} onClick={() => setEdgeStyle(m)}>
                {m === 'round' ? 'Round' : 'Chamfer'}
              </button>
            ))}
          </div>
          <NumField
            label={edgeStyle === 'round' ? 'Radius (mm)' : 'Size (mm)'}
            value={edgeSize}
            min={0.2}
            max={100}
            step={0.2}
            onChange={setEdgeSize}
          />
          <button
            type="button"
            className="btn primary wide"
            onClick={() => (edgeStyle === 'round' ? fillet(selectedId, edgeSize) : chamfer(selectedId, edgeSize))}
          >
            {edgeStyle === 'round' ? 'Round all outer edges' : 'Chamfer all outer edges'}
          </button>
          <p className="muted small">For single edges, use Face &amp; edge under Tools.</p>
        </div>
      )}
      <RepairPanel open={modelAction === 'repair' && canEdit} />
      <HollowPanel open={modelAction === 'hollow' && canEdit} />
      <CombinePanel open={modelAction === 'combine' && canEdit} setModelAction={setModelAction} toolActive={toolActive} />
      <BedFitPanel open={modelAction === 'bedfit' && canEdit} setModelAction={setModelAction} />
      <PatternPanel open={modelAction === 'pattern' && canEdit} />
    </section>
  );
}
