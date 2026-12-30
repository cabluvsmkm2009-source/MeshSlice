import { useStore } from '../../store';
import { ActionTile } from './controls';

/** Where support goes, and where it does not. */
export function SupportSection({ active }: { active: boolean }) {
  const selectedId = useStore((s) => s.selectedId);
  const selectedIds = useStore((s) => s.selectedIds);
  const selected = useStore((s) => s.objects.find((o) => o.id === s.selectedId));
  const tool = useStore((s) => s.tool);
  const startTool = useStore((s) => s.startTool);
  const cancelTool = useStore((s) => s.cancelTool);
  const makeOverhangsPrintable = useStore((s) => s.makeOverhangsPrintable);
  if (!active) return null;
  const hasSelection = selectedIds.length === 1 && !!selectedId && selected?.blocker !== true;
  const canEdit = hasSelection && tool === null;
  return (
    <section className="section">
      <div className="section-head">
        <h3>Support</h3>
      </div>
      {!hasSelection && <p className="muted small">Select a model first.</p>}
      <div className="tool-grid">
        <ActionTile
          icon="layer"
          label="Paint overhangs"
          title="Paint downward overhang faces as support enforcers and turn support on. This is support paint, not a model shape change."
          disabled={!canEdit || selected?.negative === true || selected?.modifier === true}
          onClick={() => selectedId && makeOverhangsPrintable(selectedId)}
        />
        <ActionTile
          icon="blocker"
          label="Block support"
          title={
            tool?.kind === 'blocker'
              ? 'Blocker is on. Click again to stop it.'
              : 'Add a box that stops support where it sits. Move, turn or resize it after you add it.'
          }
          disabled={!hasSelection}
          active={tool?.kind === 'blocker'}
          onClick={() => {
            if (tool?.kind === 'blocker') cancelTool();
            else startTool({ kind: 'blocker' });
          }}
        />
      </div>
      <p className="muted small">To paint support by hand, use Paint under Tools.</p>
    </section>
  );
}
