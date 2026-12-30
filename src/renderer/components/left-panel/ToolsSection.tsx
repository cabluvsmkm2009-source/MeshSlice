import { PaintSettings } from './PaintSettings';
import { DirectSettings } from './DirectSettings';
import { SculptSettings } from './SculptSettings';
import { useStore } from '../../store';
import { measureText } from '../../tool-options';
import { ToolIcon } from '../../tool-icons';
import { NumField } from './controls';
import { RAIL_TOOLS, type ToolKind } from './constants';

export function ToolsSection({ active }: { active: boolean }) {
  const objects = useStore((s) => s.objects);
  const tool = useStore((s) => s.tool);
  const startTool = useStore((s) => s.startTool);
  const cancelTool = useStore((s) => s.cancelTool);
  const paintErase = useStore((s) => s.paintErase);
  const paintSupport = useStore((s) => s.paintSupport);
  const paintFeature = useStore((s) => s.paintFeature);
  const sketchHeight = useStore((s) => s.sketchHeight);
  const setSketchHeight = useStore((s) => s.setSketchHeight);
  const measurePoints = useStore((s) => s.measurePoints);
  const selectMode = useStore((s) => s.selectMode);
  const setSelectMode = useStore((s) => s.setSelectMode);

  // The tool that runs now, when it is one of the tools in the Tools section.
  const activeToolKind: ToolKind | null =
    tool?.kind === 'select' ||
    tool?.kind === 'layflat' ||
    tool?.kind === 'measure' ||
    tool?.kind === 'sketch' ||
    tool?.kind === 'paint' ||
    tool?.kind === 'direct' ||
    tool?.kind === 'sculpt'
      ? tool.kind
      : null;
  const toolDef = activeToolKind ? (RAIL_TOOLS.find((t) => t.id === activeToolKind) ?? null) : null;
  const hasVisibleModel = objects.some((o) => !o.blocker && o.visible);
  // One click turns a tool on at once. A click on the same tool again stops it; another tool takes its place.
  const pickRailTool = (t: (typeof RAIL_TOOLS)[number]) => {
    if (activeToolKind === t.id) cancelTool();
    else if (!t.needsModel || hasVisibleModel) {
      startTool(
        t.tool.kind === 'paint'
          ? { kind: 'paint', erase: paintErase, support: paintSupport, feature: paintFeature }
          : t.tool.kind === 'select'
            ? { kind: 'select', mode: selectMode }
            : t.tool,
      );
    }
  };
  const measureHelp = measureText(measurePoints, 'Click two points on a model or on the bed to measure the distance.');

  if (!active) return null;

  return (
    <section className="section">
      <div className="section-head">
        <h3>Tools</h3>
      </div>
      <div className="tool-grid">
        {RAIL_TOOLS.map((t) => {
          const isActive = activeToolKind === t.id;
          const blocked = !isActive && t.needsModel && !hasVisibleModel;
          return (
            <button
              key={t.id}
              type="button"
              className={`tool-tile ${isActive ? 'active' : ''}`}
              aria-pressed={isActive}
              aria-controls={isActive ? 'tool-settings' : undefined}
              aria-label={isActive ? `${t.label} (tool is on)` : undefined}
              disabled={blocked}
              onClick={() => pickRailTool(t)}
              title={isActive ? `${t.label} is on. Click again to stop it.` : blocked ? 'Add or show a model on the plate first.' : t.title}
            >
              <span className="tool-tile-icon">
                <ToolIcon name={t.icon} />
              </span>
              <span className="tool-tile-label">{t.label}</span>
            </button>
          );
        })}
      </div>
      {!hasVisibleModel && !toolDef && (
        <p className="muted small">Add or show a model on the plate first. Lay flat, Paint and Face &amp; edge need a model.</p>
      )}
      {!toolDef && <p className="muted small">Click a tool to turn it on. Click the same tool again, or pick another tool, to stop it.</p>}
      {toolDef && (
        <div className="tool-settings" id="tool-settings" role="region" aria-label={`${toolDef.label} settings`}>
          <div className="tool-settings-head">
            <span className="tool-settings-title">{toolDef.label}</span>
            <span className="tool-running">On</span>
          </div>
          {activeToolKind === 'select' && (
            <>
              <div className="field-label">Pick</div>
              <div className="seg compact tool-seg">
                {(['objects', 'faces', 'edges'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`seg-btn ${selectMode === m ? 'active' : ''}`}
                    aria-pressed={selectMode === m}
                    onClick={() => setSelectMode(m)}
                  >
                    {m === 'objects' ? 'Objects' : m === 'faces' ? 'Faces' : 'Edges'}
                  </button>
                ))}
              </div>
              <p className="muted small tool-help">
                {selectMode === 'objects'
                  ? 'Drag a box over the plate to select objects. Shift-drag adds or removes objects. Click an object to select it, or click empty space to clear. Right-drag turns the view and middle-drag pans while Select is on.'
                  : selectMode === 'faces'
                    ? 'Drag a box over one model to select flat faces. Shift-drag adds faces. Click a face to pick it. Extrude the picked faces from the bar at the bottom of the view.'
                    : 'Drag a box over one model to select sharp edges. Shift-drag adds edges. Click an edge to pick its edge chain. Chamfer or fillet the picked edges from the bar at the bottom of the view.'}
              </p>
            </>
          )}
          {activeToolKind === 'layflat' && (
            <p className="muted small tool-help">Click a face on a model to lay it flat on the bed. The clicked face goes down.</p>
          )}
          {activeToolKind === 'measure' && <p className="muted small tool-help">{measureHelp}</p>}
          {activeToolKind === 'sketch' && (
            <>
              <NumField
                label="Height (mm)"
                value={sketchHeight}
                min={0.2}
                max={1000}
                step={1}
                title="Height of the extruded sketch in mm"
                onChange={setSketchHeight}
              />
              <p className="muted small tool-help">
                Click corners on the bed to draw the outline, then click Extrude in the bar at the bottom of the view. The bar also has Undo
                point.
              </p>
            </>
          )}
          {activeToolKind === 'paint' && <PaintSettings />}
          {activeToolKind === 'direct' && <DirectSettings />}
          {activeToolKind === 'sculpt' && <SculptSettings />}
        </div>
      )}
    </section>
  );
}
