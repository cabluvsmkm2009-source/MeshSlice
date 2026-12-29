import { useStore } from '../../store';
import { SLICER_NAMES } from '../../../shared/slicer';
import type { SliceEngine } from '../../../core/types';
import { Group, SlicerDownload } from './controls';

const ENGINES: { id: SliceEngine; label: string }[] = [
  { id: 'builtin', label: 'Built-in' },
  { id: 'orca', label: 'OrcaSlicer' },
  { id: 'prusaslicer', label: 'PrusaSlicer' },
];

export function EngineGroup({ active }: { active: boolean }) {
  const s = useStore((st) => st.settings);
  const set = useStore((st) => st.setSettings);
  const detected = useStore((st) => st.detectedSlicers);
  const detect = useStore((st) => st.detectSlicers);
  const selectEngine = useStore((st) => st.selectEngine);
  const busy = useStore((st) => st.busy);

  return (
    <Group title="Slicing engine" active={active}>
      <div className="seg">
        {ENGINES.map((e) => (
          <button
            key={e.id}
            className={`seg-btn ${s.engine === e.id ? 'active' : ''}`}
            onClick={() => selectEngine(e.id)}
          >
            {e.label}
          </button>
        ))}
      </div>
      {s.engine === 'builtin' ? (
        <p className="muted small">
          <strong>Fast preview and simple prints.</strong> The built-in engine slices locally with no extra software. It is not a
          full production slicer. For production prints, pick OrcaSlicer or PrusaSlicer.
        </p>
      ) : (
        <div className="stack">
          <p className="muted small">
            {SLICER_NAMES[s.engine]} does the slicing. MeshSlice Studio sends the plate with per-object settings and support
            blockers, and shows the result in Preview. The program needs its printer profile set up once.
          </p>
          <p className="muted small">
            Support styles, interface pattern, placement, raft, wall generator, scarf seam, precise walls and per-extruder
            temperature, flow and retraction lengths transfer to the external profiles. Adaptive layers and variable layer bands
            use the lowest layer height in the external slicer. Ironing, monotonic top fill, fuzzy skin, seam and fuzzy paint,
            negative and modifier parts and height range modifiers stay with the built-in engine. Purge, ooze, IDEX, IQEX and
            belt printers depend on the printer profile in {SLICER_NAMES[s.engine]}. Windows and Linux downloaded engines are
            not tested on this computer.
          </p>
          <SlicerDownload engine={s.engine} busy={busy} />
          <button className="btn" onClick={() => detect()} disabled={busy}>
            Find installed app
          </button>
          {detected.length > 0 && (
            <div className="chips">
              {detected.map((d) => (
                <button
                  key={d.path}
                  className={`chip ${s.externalPath === d.path ? 'active' : ''}`}
                  onClick={() => set({ externalPath: d.path, engine: d.engine })}
                >
                  {d.label}
                </button>
              ))}
            </div>
          )}
          <label className="field col">
            <span className="field-label">Program path</span>
            <input
              type="text"
              value={s.externalPath}
              placeholder="/path/to/slicer"
              onChange={(e) => set({ externalPath: e.target.value })}
            />
          </label>
        </div>
      )}
    </Group>
  );
}
