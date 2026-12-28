import { useStore } from '../../store';
import { GCODE_FLAVORS, type GcodeFlavor } from '../../../core/types';
import { TEMPLATE_PLACEHOLDERS } from '../../../core/gcode';
import { flavorTemplates } from '../../../core/presets';
import { Group, Num, Select } from './controls';

export function GcodeGroup({ active }: { active: boolean }) {
  const s = useStore((st) => st.settings);
  const set = useStore((st) => st.setSettings);
  const setFlavor = useStore((st) => st.setFlavor);
  return (
    <Group title="Start / end G-code" active={active}>
      <Select<GcodeFlavor>
        label="Flavor"
        value={s.flavor}
        options={GCODE_FLAVORS}
        onChange={(v) => setFlavor(v)}
      />
      <p className="muted small">
        The built-in engine prints these lines first and last. A flavor fills in its stock templates; your edits stay.
        Placeholders: <code>{TEMPLATE_PLACEHOLDERS.join(' ')}</code>
      </p>
      <label className="field col">
        <span className="field-label">Start G-code</span>
        <textarea
          className="code-area"
          spellCheck={false}
          rows={8}
          value={s.startGcode}
          onChange={(e) => set({ startGcode: e.target.value })}
        />
      </label>
      <label className="field col">
        <span className="field-label">End G-code</span>
        <textarea
          className="code-area"
          spellCheck={false}
          rows={7}
          value={s.endGcode}
          onChange={(e) => set({ endGcode: e.target.value })}
        />
      </label>
      <button
        className="btn wide subtle"
        onClick={() => set(flavorTemplates(s.flavor))}
      >
        Restore defaults
      </button>
    </Group>
  );
}

export function PostGroup({ active }: { active: boolean }) {
  const s = useStore((st) => st.settings);
  const set = useStore((st) => st.setSettings);
  return (
    <Group title="Post-processing" active={active}>
      <Num
        label="Pause at Z"
        value={s.pauseAtZ}
        min={0}
        max={Math.max(0, s.bedZ)}
        step={0.5}
        unit="mm"
        onChange={(v) => set({ pauseAtZ: Math.max(0, v) })}
      />
      <label className="field col">
        <span className="field-label">Layer change G-code</span>
        <textarea
          className="code-area"
          spellCheck={false}
          rows={5}
          placeholder="; runs at the start of every layer"
          value={s.layerChangeGcode}
          onChange={(e) => set({ layerChangeGcode: e.target.value })}
        />
      </label>
      <p className="muted small">
        These run on every engine, after slicing. Pause at Z = 0 is off. A pause writes M0 on Marlin and RepRap, and
        PAUSE on Klipper, once. Layer change G-code can use {'{layer_z}'} (layer height in mm), {'{layer}'} (layer
        number, starts at 0) and the start G-code placeholders.
      </p>
    </Group>
  );
}
