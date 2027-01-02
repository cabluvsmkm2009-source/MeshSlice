import { useEffect } from 'react';
import { useStore } from '../../store';
import { layerViewCut } from '../../scene';
import { thickenAmount } from '../../../core/shapeOps';
import type { PreflightIssue } from '../../../core/preflight';
import { REPAIR_MESH_ACTION } from './repair-copy';

/**
 * Pre-slice checks for visible models. Runs again in the background after a model or
 * print-setting change. Warning dots show on the model and each issue has one fix button.
 * Layer view cuts the models at a layer height so each layer can be checked on its own.
 */
export function PreflightSection({ active }: { active: boolean }) {
  const objects = useStore((s) => s.objects);
  const settings = useStore((s) => s.settings);
  const preflight = useStore((s) => s.preflight);
  const selectedId = useStore((s) => s.selectedId);
  const runPreflight = useStore((s) => s.runPreflight);
  const repairMesh = useStore((s) => s.repairMesh);
  const autoOrient = useStore((s) => s.autoOrient);
  const setSettings = useStore((s) => s.setSettings);
  const select = useStore((s) => s.select);
  const preflightMap = useStore((s) => s.preflightMap);
  const preflightMapData = useStore((s) => s.preflightMapData);
  const setPreflightMap = useStore((s) => s.setPreflightMap);
  const thicken = useStore((s) => s.thicken);
  const checkLayer = useStore((s) => s.checkLayer);
  const setCheckLayer = useStore((s) => s.setCheckLayer);
  const mode = useStore((s) => s.mode);

  // The layer view belongs to this panel: close it when the tab or panel closes.
  useEffect(() => {
    if (!active) return;
    return () => setCheckLayer(null);
  }, [active, setCheckLayer]);

  if (!active) return null;

  const visible = objects.filter((o) => o.visible && !o.blocker && !o.negative && !o.modifier);
  const multiple = visible.length > 1;
  const { layer: shownLayer, layerCount, layerZ } = layerViewCut(visible, settings.layerHeight, checkLayer);

  const applyFix = (issue: PreflightIssue) => {
    const targetId = issue.objectId ?? selectedId;
    switch (issue.fix) {
      case 'repair':
        if (targetId) {
          if (targetId !== selectedId) select(targetId);
          void repairMesh(targetId).then(() => runPreflight());
        }
        return;
      case 'supports':
        setSettings({ support: true });
        break;
      case 'orient':
        if (targetId) autoOrient(targetId);
        break;
      case 'gap-fill':
        setSettings({ gapFill: true });
        break;
      case 'brim':
        setSettings({ adhesion: 'brim', brimWidth: Math.max(settings.brimWidth, 5) });
        break;
      case 'thicken':
        if (targetId) {
          if (targetId !== selectedId) select(targetId);
          void thicken(targetId, thickenAmount(settings.lineWidth)).then(() => runPreflight());
        }
        return;
    }
    // Check again after the state change lands.
    setTimeout(() => void runPreflight(), 100);
  };

  return (
    <div className="menu-section preflight-section">
      <div className="row-actions">
        <button type="button" className="btn small" onClick={() => void runPreflight()} disabled={visible.length === 0}>
          Run checks
        </button>
      </div>
      <div className="row-label">Analysis maps</div>
      <div className="seg compact tool-seg">
        <button
          type="button"
          className={`seg-btn ${preflightMap === 'overhang' ? 'active' : ''}`}
          onClick={() => setPreflightMap(preflightMap === 'overhang' ? 'none' : 'overhang')}
          title="Color every face by how far it hangs over the bed"
        >
          Overhang map
        </button>
        <button
          type="button"
          className={`seg-btn ${preflightMap === 'thickness' ? 'active' : ''}`}
          onClick={() => setPreflightMap(preflightMap === 'thickness' ? 'none' : 'thickness')}
          title="Color every sampled face by the wall thickness behind it"
        >
          Wall thickness map
        </button>
      </div>
      {preflightMap !== 'none' && preflightMapData && (
        <div className="map-legend">
          {preflightMapData.legend.map((item) => (
            <span key={item.label} className="map-legend-item">
              <span className="pf-dot" style={{ background: item.color }} />
              {item.label}
            </span>
          ))}
        </div>
      )}
      {preflightMap !== 'none' && !preflightMapData && visible.length > 0 && <p className="muted small">Building map…</p>}
      {mode === 'model' && <div className="row-label">Layer view</div>}
      {mode === 'model' && (
        <div className="row-actions">
          <button
            type="button"
            className="btn small"
            aria-pressed={checkLayer !== null}
            disabled={visible.length === 0}
            title="Cut the models at a layer height and look through them layer by layer. Warning dots above the height are hidden."
            onClick={() => setCheckLayer(checkLayer === null ? layerCount : null)}
          >
            {checkLayer === null ? 'Show layers' : 'Whole model'}
          </button>
        </div>
      )}
      {mode !== 'model' && <p className="muted small">Layer view is available in Model mode.</p>}
      {mode === 'model' && checkLayer !== null && (
        <>
          <div className="layer-head">
            <span>
              Layer <b>{shownLayer}</b> / {layerCount}
            </span>
            <span className="muted">Z {layerZ.toFixed(2)} mm</span>
          </div>
          <input
            className="slider"
            type="range"
            min={1}
            max={layerCount}
            step={1}
            value={shownLayer}
            onChange={(e) => setCheckLayer(Number(e.target.value))}
            aria-label="Layer view height"
          />
          <div className="layer-btns">
            <button type="button" className="btn small" onClick={() => setCheckLayer(1)}>
              First
            </button>
            <button type="button" className="btn small" onClick={() => setCheckLayer(Math.max(1, shownLayer - 1))}>
              −
            </button>
            <button type="button" className="btn small" onClick={() => setCheckLayer(Math.min(layerCount, shownLayer + 1))}>
              +
            </button>
            <button type="button" className="btn small" onClick={() => setCheckLayer(layerCount)}>
              Last
            </button>
          </div>
          <p className="muted small">
            The view cuts the models at this height, so warning dots above it are hidden. Turn on the Overhang map to color the overhang
            faces, then drag down from the top layer to check one layer at a time.
          </p>
        </>
      )}
      {visible.length === 0 && <p className="muted small">Add a visible model to check it before slicing.</p>}
      {visible.length > 0 && !preflight && <p className="muted small">Checking the plate…</p>}
      {preflight && visible.length > 0 && preflight.ok && (
        <p className="sim-result ok">
          No problems found. {preflight.triangles} triangles checked: walls, overhangs, sharp edges, shells and mesh.
        </p>
      )}
      {preflight && preflight.issues.length > 0 && (
        <>
          <p className="muted small">
            Warning dots show on the model: <span className="pf-dot thin-wall" /> thin wall, <span className="pf-dot overhang" /> overhang,{' '}
            <span className="pf-dot sharp-edge" /> sharp edge, <span className="pf-dot shells" /> separate shells,{' '}
            <span className="pf-dot bad" /> mesh.
          </p>
          <div className="preflight-list">
            {preflight.issues.map((issue, i) => (
              <div key={`${issue.kind}-${issue.objectId ?? 'all'}-${i}`} className={`preflight-issue ${issue.kind}`}>
                <div className="preflight-head">
                  <strong>
                    {issue.label}
                    {multiple && issue.objectName ? ` · ${issue.objectName}` : ''}
                  </strong>
                  {issue.fix && issue.fixLabel && (
                    <button
                      type="button"
                      className="btn small"
                      title={
                        issue.fix === 'repair'
                          ? `${REPAIR_MESH_ACTION}. Same as Repair mesh in Edit.`
                          : issue.fix === 'thicken'
                            ? 'Move every surface out by one line width. Walls get about two line widths thicker, holes get smaller and edges get round. You can undo it.'
                            : undefined
                      }
                      onClick={() => applyFix(issue)}
                    >
                      {issue.fixLabel}
                    </button>
                  )}
                </div>
                <div className="muted small">{issue.message}</div>
              </div>
            ))}
          </div>
        </>
      )}
      <p className="muted small">
        The checks run again after each change while this panel is open. They look for walls thinner than two line widths, downward faces
        past the support overhang angle, edges under 20°, faces that cross each other, separate shells and mesh defects. The maps show
        overhang angle and wall thickness on the model before you slice. Warnings are guides, not a print guarantee.
      </p>
    </div>
  );
}
