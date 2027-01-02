// Repair options for the selected model, with the state of the last mesh check or repair.
import { useEffect, useRef, useState } from 'react';
import type { MeshReport } from '../../../core/repair';
import { useStore } from '../../store';
import { NumField } from './controls';
import { REPAIR_MESH_ACTION, REPAIR_MESH_HELP } from './repair-copy';

type FixMode = 'repair' | 'weld' | 'rebuild';

const MODES: { id: FixMode; label: string; title: string; help: string }[] = [
  {
    id: 'repair',
    label: 'Repair',
    title: REPAIR_MESH_ACTION,
    help: REPAIR_MESH_HELP,
  },
  {
    id: 'weld',
    label: 'Weld cracks',
    title: 'Join points closer than the weld distance, then repair',
    help: 'Joins points closer than the weld distance, then repairs. Good for fine cracks from CAD or STL export.',
  },
  {
    id: 'rebuild',
    label: 'Rebuild surface',
    title: 'Build a new closed surface from a grid',
    help: 'Builds a new closed surface from a grid for badly damaged meshes. Details smaller than the grid are lost; the result says which size.',
  },
];

interface CheckLine {
  label: string;
  ok: boolean | null;
  detail: string;
}

/** The check list of a mesh report: one line for each kind of fault. */
function checkLines(report: MeshReport): CheckLine[] {
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const open = [
    report.holes > 0 ? count(report.holes, 'hole') : '',
    report.nonManifoldEdges > 0 ? count(report.nonManifoldEdges, 'non-manifold edge') : '',
    report.holes === 0 && report.nonManifoldEdges === 0 && report.boundaryEdges > 0 ? count(report.boundaryEdges, 'open edge') : '',
  ].filter(Boolean);
  const bad = [
    report.duplicateTriangles > 0 ? count(report.duplicateTriangles, 'duplicate') : '',
    report.degenerateTriangles > 0 ? count(report.degenerateTriangles, 'flat') : '',
  ].filter(Boolean);
  const directions = report.insideOut
    ? 'inside out'
    : report.inconsistentEdges > 0
      ? count(report.inconsistentEdges, 'flipped edge')
      : 'outward';
  return [
    { label: 'Closed surface', ok: report.watertight, detail: report.watertight ? 'watertight' : open.join(', ') || 'not closed' },
    { label: 'Face directions', ok: report.normalsOk, detail: directions },
    { label: 'Bad triangles', ok: report.duplicateTriangles === 0 && report.degenerateTriangles === 0, detail: bad.join(', ') || 'none' },
    {
      label: 'Self-intersections',
      ok: report.selfIntersections === 0,
      detail: report.selfIntersections > 0 ? count(report.selfIntersections, 'crossing pair') : 'none',
    },
    { label: 'Pieces', ok: null, detail: count(report.shells, 'separate piece') },
  ];
}

/** It keeps its choices while it is closed. */
export function RepairPanel({ open }: { open: boolean }) {
  const selectedId = useStore((s) => s.selectedId);
  const status = useStore((s) => s.repairStatus);
  const modelCount = useStore((s) => s.objects.filter((o) => o.visible && !o.blocker && !o.negative && !o.modifier).length);
  const checkRepairMesh = useStore((s) => s.checkRepairMesh);
  const repairMesh = useStore((s) => s.repairMesh);
  const repairAllMeshes = useStore((s) => s.repairAllMeshes);
  const [mode, setMode] = useState<FixMode>('repair');
  const [weld, setWeld] = useState(0.05);
  const [all, setAll] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const hasStatus = status !== null && status.objectId === selectedId;

  // The Edit tile starts the repair before the panel opens, so its status is already set. Otherwise (for example after Undo) check the mesh now.
  useEffect(() => {
    if (!open || !selectedId || hasStatus) return;
    void checkRepairMesh(selectedId);
  }, [open, selectedId, hasStatus, checkRepairMesh]);

  // The panel opens below the Shape tiles: scroll it into view, and keep the status in view when the check or repair changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a changed status can change the panel height.
  useEffect(() => {
    if (open) panelRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [open, status]);
  if (!open) return null;
  const mine = status && status.objectId === selectedId ? status : null;
  const phase = mine?.phase ?? 'checking';
  const running = phase === 'checking' || phase === 'repairing';
  const report = mine?.report;
  const fraction = mine?.fraction ?? null;
  const pct = fraction === null ? null : Math.round(fraction * 100);
  const label = mine?.label ?? 'Checking the mesh…';
  // Green only when the mesh is clean or the repair made it pass the check.
  const repairedOk = !!mine?.fixed?.length && !!report?.ok;
  const cleanState = mine?.clean === true || repairedOk;
  const tone = phase === 'error' ? 'error' : phase === 'done' && !cleanState ? 'problem' : phase;
  const repairAll = all && modelCount > 1;
  const options = mode === 'weld' ? { weld } : mode === 'rebuild' ? { rebuild: true } : {};
  const run = () => {
    if (repairAll) void repairAllMeshes(options);
    else if (selectedId) void repairMesh(selectedId, options);
  };
  const actionLabel = repairAll
    ? `Repair all ${modelCount} models`
    : mode === 'weld'
      ? 'Weld cracks and repair'
      : mode === 'rebuild'
        ? 'Build a new surface'
        : 'Repair mesh';
  const modeInfo = MODES.find((m) => m.id === mode) ?? MODES[0];
  return (
    <div className="tool-settings repair-panel" ref={panelRef}>
      <div className="tool-settings-head">
        <span className="tool-settings-title">Repair mesh</span>
        <button
          type="button"
          className="btn small"
          disabled={running || !selectedId}
          onClick={() => selectedId && checkRepairMesh(selectedId)}
          title="Check the mesh again"
        >
          Check again
        </button>
      </div>
      <div className={`repair-status ${tone}`} role="status" aria-live="polite">
        <div className="repair-status-head">
          <span className="repair-status-label">{label}</span>
          {running && pct !== null && <span className="repair-status-pct">{pct}%</span>}
        </div>
        {running && (
          <div
            className={`repair-bar ${fraction === null ? 'indeterminate' : ''}`}
            role="progressbar"
            aria-label="Repair progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct ?? undefined}
          >
            <div className="repair-bar-fill" style={pct === null ? undefined : { width: `${Math.max(2, pct)}%` }} />
          </div>
        )}
      </div>
      {report && (
        <ul className="repair-checks">
          {checkLines(report).map((line) => (
            <li key={line.label} className={`repair-check ${line.ok === null ? 'info' : line.ok ? 'ok' : 'bad'}`}>
              <span className="repair-mark" aria-hidden="true">
                {line.ok === null ? '·' : line.ok ? '✓' : '✗'}
              </span>
              <span className="repair-check-label">{line.label}</span>
              <span className="repair-check-detail">{line.detail}</span>
            </li>
          ))}
        </ul>
      )}
      {mine?.fixed && mine.fixed.length > 0 && (
        <div className="repair-fixed">
          <div className="repair-subhead">Last repair</div>
          <ul>
            {mine.fixed.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="seg tool-seg repair-modes">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            className={`seg-btn ${mode === m.id ? 'active' : ''}`}
            disabled={running}
            title={m.title}
            onClick={() => setMode(m.id)}
          >
            {m.label}
          </button>
        ))}
      </div>
      {mode === 'weld' && (
        <NumField
          label="Weld distance (mm)"
          value={weld}
          min={0.01}
          max={2}
          step={0.01}
          disabled={running}
          title="Points closer than this are joined before the repair"
          onChange={setWeld}
        />
      )}
      <p className="muted small repair-help">{modeInfo.help}</p>
      {modelCount > 1 && (
        <label className="check-row repair-toggle" title="Repair every visible model on the plate">
          <input type="checkbox" checked={all} disabled={running} onChange={(e) => setAll(e.target.checked)} />
          <span>Repair all {modelCount} visible models</span>
        </label>
      )}
      <button type="button" className="btn primary wide" disabled={running || !selectedId} onClick={run} title={actionLabel}>
        {actionLabel}
      </button>
    </div>
  );
}
