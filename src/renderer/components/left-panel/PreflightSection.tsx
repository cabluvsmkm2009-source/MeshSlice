import { useEffect } from 'react';
import { useStore } from '../../store';
import type { PreflightIssue } from '../../../core/preflight';

/**
 * Pre-slice checks for visible models. Runs again in the background after a model or
 * print-setting change. Warning dots show on the model and each issue has one fix button.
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

  // Live checks: run when the panel opens and whenever the models or any settings change
  // (the store clears the old report on the same changes).
  useEffect(() => {
    if (!active) return;
    const t = setTimeout(() => runPreflight(), 350);
    return () => clearTimeout(t);
  }, [active, objects, settings, runPreflight]);

  if (!active) return null;

  const visible = objects.filter((o) => o.visible && !o.blocker);
  const selected = objects.find((o) => o.id === selectedId && !o.blocker);
  const multiple = visible.length > 1;

  const applyFix = (issue: PreflightIssue) => {
    const targetId = issue.objectId ?? selectedId;
    switch (issue.fix) {
      case 'repair':
        if (targetId) {
          if (targetId !== selectedId) select(targetId);
          repairMesh(targetId);
        }
        break;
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
    }
    // Check again after the state change lands.
    setTimeout(() => runPreflight(), 100);
  };

  return (
    <div className="menu-section preflight-section">
      <div className="row-actions">
        <button type="button" className="btn small" onClick={() => runPreflight()} disabled={visible.length === 0}>
          Run checks
        </button>
        {selected && (
          <button type="button" className="btn small" onClick={() => autoOrient(selected.id)} title="Turn the selected model so the face with the least overhang sits on the bed">
            Auto-orient
          </button>
        )}
      </div>
      {visible.length === 0 && <p className="muted small">Add a visible model to check it before slicing.</p>}
      {visible.length > 0 && !preflight && <p className="muted small">Checking the plate…</p>}
      {preflight && visible.length > 0 && preflight.ok && (
        <p className="sim-result ok">No problems found. {preflight.triangles} triangles checked: walls, overhangs, sharp edges and mesh.</p>
      )}
      {preflight && preflight.issues.length > 0 && (
        <>
          <p className="muted small">
            Warning dots show on the model: <span className="pf-dot thin-wall" /> thin wall, <span className="pf-dot overhang" /> overhang,{' '}
            <span className="pf-dot sharp-edge" /> sharp edge, <span className="pf-dot bad" /> mesh.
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
                    <button type="button" className="btn small" onClick={() => applyFix(issue)}>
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
        Checks look for walls thinner than two line widths, downward faces past the support overhang angle, edges under 20°, faces that cross each
        other and mesh defects. Warnings are guides, not a print guarantee.
      </p>
    </div>
  );
}
