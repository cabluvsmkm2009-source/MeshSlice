import { useStore } from '../../store';
import { PRINTER_TYPES, type PrinterType } from '../../../core/types';
import { resinJobFileName, resinSummary } from '../../../core/resin';
import { formatDuration } from '../../../core/printInfo';
import { Group, Num } from './controls';
import { Select } from './controls';

export function ResinGroup({ active }: { active: boolean }) {
  const s = useStore((st) => st.settings);
  const set = useStore((st) => st.setSettings);
  const job = useStore((st) => st.resinJob);
  const exportResinJob = useStore((st) => st.exportResinJob);
  const sliceNow = useStore((st) => st.sliceNow);
  const busy = useStore((st) => st.busy);
  return (
    <Group title="Resin" active={active}>
      <Select<PrinterType> label="Printer type" value={s.printerType} options={PRINTER_TYPES} onChange={(v) => set({ printerType: v })} />
      {s.printerType !== 'resin' && (
        <p className="muted small">
          Switch Printer type to <strong>Resin (mask job)</strong>, or pick a resin printer in Printer, to slice resin masks.
        </p>
      )}
      <Num
        label="Layer height"
        value={s.resinLayerHeight}
        min={0.01}
        max={0.5}
        step={0.01}
        unit="mm"
        onChange={(v) => set({ resinLayerHeight: v })}
      />
      <Num label="Exposure" value={s.resinExposure} min={0.1} max={120} step={0.1} unit="s" onChange={(v) => set({ resinExposure: v })} />
      <Num label="Base layers" value={s.resinBaseLayers} min={0} max={50} step={1} onChange={(v) => set({ resinBaseLayers: v })} />
      <Num
        label="Base exposure"
        value={s.resinBaseExposure}
        min={1}
        max={300}
        step={1}
        unit="s"
        onChange={(v) => set({ resinBaseExposure: v })}
      />
      <Num
        label="Pixel size"
        value={s.resinPixelSize}
        min={0.005}
        max={2}
        step={0.005}
        unit="mm"
        onChange={(v) => set({ resinPixelSize: v })}
      />
      <Num
        label="Lift distance"
        value={s.resinLiftDistance}
        min={0}
        max={50}
        step={0.5}
        unit="mm"
        onChange={(v) => set({ resinLiftDistance: v })}
      />
      <Num
        label="Lift speed"
        value={s.resinLiftSpeed}
        min={1}
        max={1000}
        step={5}
        unit="mm/min"
        onChange={(v) => set({ resinLiftSpeed: v })}
      />
      <Num
        label="Retract speed"
        value={s.resinRetractSpeed}
        min={1}
        max={1000}
        step={5}
        unit="mm/min"
        onChange={(v) => set({ resinRetractSpeed: v })}
      />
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
      <p className="muted small">
        Resin slicing makes a generic ZIP with a manifest.json, README and one 1-bit PNG mask per layer (white = exposed). It does not write
        encrypted printer files (CTB, PWMA, VS3 and others). Supports use the normal overhang support planner when support is on; support
        blockers are kept out, but support paint is not applied. Resin support tips, rafts, tool changes, adaptive layers and G-code
        post-processing do not apply. A large job can pause the window while masks are made. Layer height and pixel size are capped at 4096
        px per mask side.
      </p>
    </Group>
  );
}
