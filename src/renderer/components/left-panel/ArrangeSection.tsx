import { useStore } from '../../store';
import { ActionTile, AXES } from './controls';
import { AlignTools } from './SceneSections';
/** Where models stand on the plate. */
export function ArrangeSection({ active }: { active: boolean }) {
  const selectedId = useStore((s) => s.selectedId);
  const selectedIds = useStore((s) => s.selectedIds);
  const selected = useStore((s) => s.objects.find((o) => o.id === s.selectedId));
  const tool = useStore((s) => s.tool);
  const dropToBed = useStore((s) => s.dropToBed);
  const centerOnPlate = useStore((s) => s.centerOnPlate);
  const autoArrange = useStore((s) => s.autoArrange);
  const mirror = useStore((s) => s.mirror);
  const autoOrient = useStore((s) => s.autoOrient);
  const objects = useStore((s) => s.objects);
  if (!active) return null;
  const hasSelection = selectedIds.length === 1 && !!selectedId && selected?.blocker !== true;
  const toolActive = tool !== null;
  const canEdit = hasSelection && !toolActive;
  return (
    <section className="section">
      <div className="section-head">
        <h3>Arrange</h3>
      </div>
      {!hasSelection && selectedIds.length < 2 && (
        <p className="muted small">Select a model to move, turn or mirror it. Select two or more to line them up.</p>
      )}
      <div className="tool-grid">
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
        <ActionTile
          icon="layflat"
          label="Auto-orient"
          title="Turn the selected model so the face with the least overhang sits on the bed"
          disabled={!hasSelection || toolActive}
          onClick={() => selectedId && autoOrient(selectedId)}
        />
        <ActionTile
          icon="arrange"
          label="Auto-arrange"
          title="Lay objects out on the plate"
          disabled={objects.length < 2 || toolActive}
          onClick={autoArrange}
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
      </div>
      <AlignTools />
    </section>
  );
}
