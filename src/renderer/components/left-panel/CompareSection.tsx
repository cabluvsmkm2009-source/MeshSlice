import { NumberInput } from '../NumberInput';
import { useState } from 'react';
import { useStore } from '../../store';
import { formatDuration } from '../../../core/printInfo';
import { SLICER_NAMES } from '../../../shared/slicer';
import type { CompareRow } from '../../../core/compare';

function timeText(row: CompareRow): string {
  return row.ok && row.stats ? formatDuration(row.stats.timeSec) : '—';
}
function gramsText(row: CompareRow): string {
  return row.ok && row.grams !== null ? `${row.grams.toFixed(1)} g` : '—';
}
function pctDiff(a: number, b: number): string {
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0) return '';
  const d = ((b - a) / a) * 100;
  if (Math.abs(d) < 0.5) return 'same';
  return `${d > 0 ? '+' : '−'}${Math.abs(d).toFixed(0)}%`;
}

/** Slice Compare: current settings next to alternate settings, with the results side by side. */
export function CompareSection({ active }: { active: boolean }) {
  const settings = useStore((s) => s.settings);
  const result = useStore((s) => s.sliceCompare);
  const busy = useStore((s) => s.busy);
  const runSliceCompare = useStore((s) => s.runSliceCompare);
  const setSettings = useStore((s) => s.setSettings);
  const gcodeCompare = useStore((s) => s.gcodeCompare);
  const openGcodeFile = useStore((s) => s.openGcodeFile);
  const compareGcodeFiles = useStore((s) => s.compareGcodeFiles);
  const [layerHeight, setLayerHeight] = useState(() => Math.round(Math.max(0.04, Math.min(1, settings.layerHeight * 1.5)) * 100) / 100);
  const [infill, setInfill] = useState(() => settings.infillDensity);
  const [support, setSupport] = useState(settings.support);
  const [label, setLabel] = useState('Alternate');

  if (!active) return null;

  const patch = { layerHeight, infillDensity: infill, support };
  const changed = layerHeight !== settings.layerHeight || infill !== settings.infillDensity || support !== settings.support;
  const run = (nextLabel = label) => {
    if (busy) return;
    setLabel(nextLabel);
    void runSliceCompare(patch, nextLabel);
  };
  const preset = (name: 'Draft' | 'Fine' | 'Lighter' | 'Stronger') => {
    let lh = layerHeight;
    let inf = infill;
    if (name === 'Draft') lh = Math.round(Math.min(0.8, settings.layerHeight * 1.5) * 100) / 100;
    if (name === 'Fine') lh = Math.round(Math.max(0.04, settings.layerHeight * 0.66) * 100) / 100;
    if (name === 'Lighter') inf = Math.max(5, Math.round(settings.infillDensity * 0.7));
    if (name === 'Stronger') inf = Math.min(100, Math.round(settings.infillDensity * 1.3));
    setLayerHeight(lh);
    setInfill(inf);
    setLabel(name);
    void runSliceCompare({ layerHeight: lh, infillDensity: inf, support }, name);
  };

  const apply = () => {
    setSettings({ layerHeight, infillDensity: infill, support });
  };

  const tableRows = result
    ? [
        {
          name: 'Print time',
          left: timeText(result.left),
          right: timeText(result.right),
          diff:
            result.left.ok && result.right.ok && result.left.stats && result.right.stats
              ? pctDiff(result.left.stats.timeSec, result.right.stats.timeSec)
              : '',
        },
        {
          name: 'Filament',
          left: gramsText(result.left),
          right: gramsText(result.right),
          diff: result.left.grams !== null && result.right.grams !== null ? pctDiff(result.left.grams, result.right.grams) : '',
        },
        {
          name: 'Layers',
          left: result.left.stats ? String(result.left.stats.layers) : '—',
          right: result.right.stats ? String(result.right.stats.layers) : '—',
          diff: '',
        },
        {
          name: 'Filament length',
          left: result.left.stats ? `${(result.left.stats.filamentMm / 1000).toFixed(2)} m` : '—',
          right: result.right.stats ? `${(result.right.stats.filamentMm / 1000).toFixed(2)} m` : '—',
          diff: '',
        },
        {
          name: 'G-code size',
          left: result.left.ok ? `${(result.left.gcodeBytes / 1024).toFixed(1)} KB` : '—',
          right: result.right.ok ? `${(result.right.gcodeBytes / 1024).toFixed(1)} KB` : '—',
          diff: '',
        },
        {
          name: 'Extrusion moves',
          left: result.left.ok ? String(result.left.segments) : '—',
          right: result.right.ok ? String(result.right.segments) : '—',
          diff: '',
        },
        { name: 'Warnings', left: String(result.left.warnings.length), right: String(result.right.warnings.length), diff: '' },
      ]
    : [];

  return (
    <div className="menu-section compare-section">
      <p className="muted small">
        Slice the plate two ways with {settings.engine === 'builtin' ? 'the built-in engine' : SLICER_NAMES[settings.engine]} and compare
        time, filament, layers and warnings.
        {settings.engine === 'builtin'
          ? ' Pick OrcaSlicer as the engine for the numbers of the real print file.'
          : ' The numbers are those of the real print file.'}
      </p>
      <div className="row-actions">
        <button type="button" className="btn small" onClick={() => preset('Draft')} disabled={busy} title="Coarser layers">
          Draft
        </button>
        <button type="button" className="btn small" onClick={() => preset('Fine')} disabled={busy} title="Finer layers">
          Fine
        </button>
        <button type="button" className="btn small" onClick={() => preset('Lighter')} disabled={busy} title="Less infill">
          Lighter
        </button>
        <button type="button" className="btn small" onClick={() => preset('Stronger')} disabled={busy} title="More infill">
          Stronger
        </button>
      </div>
      <label className="field">
        <span className="field-label">Alternate layer height (mm)</span>
        <span className="field-input">
          <NumberInput min={0.04} max={1} step={0.02} value={layerHeight} onChange={setLayerHeight} />
        </span>
      </label>
      <label className="field">
        <span className="field-label">Alternate infill (%)</span>
        <span className="field-input">
          <input
            type="number"
            min={0}
            max={100}
            step={5}
            value={infill}
            onChange={(e) => setInfill(Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
          />
        </span>
      </label>
      <label className="check-row">
        <input type="checkbox" checked={support} onChange={(e) => setSupport(e.target.checked)} />
        <span>Support in the alternate slice</span>
      </label>
      <button type="button" className="btn primary" onClick={() => run()} disabled={busy || !changed}>
        {busy ? 'Comparing…' : `Compare with ${label}`}
      </button>
      {result && (
        <>
          {!result.left.ok && <p className="sim-result bad">Current: {result.left.error}</p>}
          {!result.right.ok && <p className="sim-result bad">Alternate: {result.right.error}</p>}
          <table className="compare-table">
            <thead>
              <tr>
                <th />
                <th>Current</th>
                <th>{result.right.label}</th>
                <th>Change</th>
              </tr>
            </thead>
            <tbody>
              {tableRows.map((r) => (
                <tr key={r.name}>
                  <td>{r.name}</td>
                  <td>{r.left}</td>
                  <td>{r.right}</td>
                  <td>{r.diff}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="muted small">
            Current: {result.left.settings.layerHeight} mm layers, {result.left.settings.infillDensity}% infill, support{' '}
            {result.left.settings.support ? 'on' : 'off'}.
            <br />
            {result.right.label}: {result.right.settings.layerHeight} mm layers, {result.right.settings.infillDensity}% infill, support{' '}
            {result.right.settings.support ? 'on' : 'off'}.
          </div>
          {changed && (
            <button
              type="button"
              className="btn small"
              onClick={apply}
              title="Copy the alternate layer height, infill and support into the current settings"
            >
              Use alternate settings
            </button>
          )}
        </>
      )}
      <div className="section-head" style={{ marginTop: 14 }}>
        <h3>G-code files</h3>
      </div>
      <p className="muted small">
        Open a G-code file from any slicer in Preview. You can also pick two files to compare their layer count, moves, filament, print time
        and size. Time comes from the slicer time comment when the file has one.
      </p>
      <div className="btn-row">
        <button type="button" className="btn small" onClick={() => void openGcodeFile()} title="Open a .gcode file in Preview">
          Open G-code
        </button>
        <button type="button" className="btn small" onClick={() => void compareGcodeFiles()} title="Pick two .gcode files to compare">
          Compare two files
        </button>
      </div>
      {gcodeCompare && (
        <table className="compare-table">
          <thead>
            <tr>
              <th />
              <th>{gcodeCompare.left.name}</th>
              <th>{gcodeCompare.right.name}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Print time</td>
              <td>{gcodeCompare.left.timeSec !== null ? formatDuration(gcodeCompare.left.timeSec) : '—'}</td>
              <td>{gcodeCompare.right.timeSec !== null ? formatDuration(gcodeCompare.right.timeSec) : '—'}</td>
            </tr>
            <tr>
              <td>Filament</td>
              <td>{gcodeCompare.left.grams.toFixed(1)} g</td>
              <td>{gcodeCompare.right.grams.toFixed(1)} g</td>
            </tr>
            <tr>
              <td>Filament length</td>
              <td>{(gcodeCompare.left.filamentMm / 1000).toFixed(2)} m</td>
              <td>{(gcodeCompare.right.filamentMm / 1000).toFixed(2)} m</td>
            </tr>
            <tr>
              <td>Layers</td>
              <td>{gcodeCompare.left.layers}</td>
              <td>{gcodeCompare.right.layers}</td>
            </tr>
            <tr>
              <td>Extrusion moves</td>
              <td>{gcodeCompare.left.segments}</td>
              <td>{gcodeCompare.right.segments}</td>
            </tr>
            <tr>
              <td>File size</td>
              <td>{(gcodeCompare.left.bytes / 1024).toFixed(1)} KB</td>
              <td>{(gcodeCompare.right.bytes / 1024).toFixed(1)} KB</td>
            </tr>
          </tbody>
        </table>
      )}
    </div>
  );
}
