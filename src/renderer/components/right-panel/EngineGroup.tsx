import { useStore } from '../../store';
import type { SliceEngine } from '../../../core/types';
import { OrcaProfilePicker } from '../OrcaProfiles';
import { Findable, Check, Group, SlicerDownload } from './controls';

const ENGINES: { id: SliceEngine; label: string }[] = [
  { id: 'orca', label: 'OrcaSlicer' },
  { id: 'prusaslicer', label: 'PrusaSlicer' },
  { id: 'builtin', label: 'Built-in' },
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
      <Findable name="Slicing engine">
        <div className="field">
          <div className="seg">
            {ENGINES.map((e) => (
              <button key={e.id} className={`seg-btn ${s.engine === e.id ? 'active' : ''}`} onClick={() => selectEngine(e.id)}>
                {e.label}
              </button>
            ))}
          </div>
        </div>
      </Findable>
      {s.engine === 'builtin' ? (
        <p className="muted small">
          <strong>Fast preview and simple prints.</strong> The built-in engine slices locally with no extra software. It is not a full
          production slicer. For production prints, pick OrcaSlicer or PrusaSlicer.
        </p>
      ) : (
        <div className="stack">
          {s.engine === 'orca' ? (
            <>
              <p className="muted small">
                <strong>Default for real prints.</strong> OrcaSlicer slices in the background and the result shows in Preview. Everything
                you set in MeshSlice is sent along. For a fast look, use <strong>Quick preview</strong> at the top.
              </p>
              <OrcaProfilePicker />
              {!s.orcaMachine && (
                <p className="muted small">
                  Without a printer from this list, OrcaSlicer uses only the settings on this panel. Pick your printer to get its full
                  OrcaSlicer settings; changes you make afterwards replace those values.
                </p>
              )}
            </>
          ) : (
            <p className="muted small">
              PrusaSlicer does the slicing and the result shows in Preview. Adaptive and variable layers use the lowest layer height.
              Ironing, monotonic top fill, fuzzy skin, seam and fuzzy paint, negative and modifier parts and height range modifiers are not
              sent to PrusaSlicer.
            </p>
          )}
          <Check label="Print model colors" value={s.objectColors} onChange={(v) => set({ objectColors: v })} />
          <p className="muted small">
            Gives each model color its own filament. This needs a printer that can change filament. Painted models always print in their
            colors.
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
