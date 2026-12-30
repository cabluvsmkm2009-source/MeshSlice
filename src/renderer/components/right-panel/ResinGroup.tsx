import { useStore } from '../../store';
import { resinSummary } from '../../../core/resin';
import { formatDuration } from '../../../core/printInfo';
import { Group, Num } from './controls';

export function ResinGroup({ active }: { active: boolean }) {
  const job = useStore((st) => st.resinJob);
  const exportResinJob = useStore((st) => st.exportResinJob);
  const sliceNow = useStore((st) => st.sliceNow);
  const busy = useStore((st) => st.busy);
  return (
    <Group title="Resin" active={active}>
      <Num label="Layer height" k="resinLayerHeight" min={0.01} max={0.5} step={0.01} unit="mm" />
      <Num label="Exposure" k="resinExposure" min={0.1} max={120} step={0.1} unit="s" />
      <Num label="Base layers" k="resinBaseLayers" min={0} max={50} step={1} />
      <Num label="Base exposure" k="resinBaseExposure" min={1} max={300} step={1} unit="s" />
      <Num label="Pixel size" k="resinPixelSize" min={0.005} max={2} step={0.005} unit="mm" />
      <Num label="Lift distance" k="resinLiftDistance" min={0} max={50} step={0.5} unit="mm" />
      <Num label="Lift speed" k="resinLiftSpeed" min={1} max={1000} step={5} unit="mm/min" />
      <Num label="Retract speed" k="resinRetractSpeed" min={1} max={1000} step={5} unit="mm/min" />
      <div className="preset-row">
        <button
          className="btn small"
          disabled={busy}
          onClick={() => void sliceNow()}
          title="Slice the plate into PNG layer masks and a manifest"
        >
          Slice resin job
        </button>
        <button className="btn small" disabled={!job} onClick={() => void exportResinJob()} title="Save the resin mask job ZIP">
          Save resin job (.zip)
        </button>
      </div>
      {job && (
        <p className="muted small">
          <strong>{job.fileName}</strong>: {resinSummary(job.stats)} ({formatDuration(job.stats.exposureSec)} exposure),{' '}
          {(job.zip.length / 1024).toFixed(0)} KB, {job.manifest.resolution.width} × {job.manifest.resolution.height} px at{' '}
          {job.manifest.pixelSize.toFixed(4)} mm.
        </p>
      )}
      <details className="help-more">
        <summary>What a resin job holds</summary>
        <p className="muted small">
          Resin slicing makes a generic ZIP with a manifest.json, README and one 1-bit PNG mask per layer (white = exposed). It does not
          write encrypted printer files (CTB, PWMA, VS3 and others). Supports use the normal overhang support planner when support is on;
          support blockers are kept out, but support paint is not applied. Resin support tips, rafts, tool changes, adaptive layers and
          G-code post-processing do not apply. A large job can pause the window while masks are made. Layer height and pixel size are capped
          at 4096 px per mask side.
        </p>
      </details>
    </Group>
  );
}
