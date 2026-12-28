import { useStore } from '../../store';
import { BED_MESH_OPTIONS, GCODE_FLAVORS, type BedMesh, type GcodeFlavor } from '../../../core/types';
import { TEMPLATE_PLACEHOLDERS, mergeStartTemplate, planEndTemplateUpdate } from '../../../core/gcode';
import { flavorTemplates, hasPrinterEndGcode, hasPrinterStartGcode, isStockEndGcode, stockEndGcode, stockStartGcode } from '../../../core/presets';
import { Check, Group, Num, Select } from './controls';

export function GcodeGroup({ active }: { active: boolean }) {
  const s = useStore((st) => st.settings);
  const set = useStore((st) => st.setSettings);
  const setFlavor = useStore((st) => st.setFlavor);
  const printerPreset = useStore((st) => st.printerPreset);
  const flavorLabel = GCODE_FLAVORS.find((f) => f.id === s.flavor)?.label ?? s.flavor;
  const stock = stockStartGcode(s.flavor, printerPreset);
  const stockLabel = hasPrinterStartGcode(s.flavor, printerPreset) ? 'printer profile' : flavorLabel;
  const startDiffers = s.startGcode.trim() !== stock.trim();
  const merge = mergeStartTemplate(s.startGcode, stock);
  const canMerge = startDiffers && merge.matched > 0 && merge.gcode.trim() !== s.startGcode.trim();
  const stockEnd = stockEndGcode(s.flavor, printerPreset);
  const stockEndLabel = hasPrinterEndGcode(s.flavor, printerPreset) ? 'printer profile' : flavorLabel;
  const endDiffers = s.endGcode.trim() !== stockEnd.trim();
  const endPlan = planEndTemplateUpdate(s.endGcode, stockEnd, isStockEndGcode(s.endGcode));
  return (
    <Group title="Start / end G-code" active={active}>
      <Check label="Prime tower" value={s.primeTower} onChange={(v) => set({ primeTower: v })} />
      {s.primeTower && (
        <p className="muted small">
          After each color change, the built-in engine prints a 20 × 20 mm tower in a free corner of the plate first. This
          clears the old color from the nozzle before it prints the model. The tower prints only on layers with a tool
          change. It needs two or more colors. Built-in engine only.
        </p>
      )}
      <Select<GcodeFlavor>
        label="Flavor"
        value={s.flavor}
        options={GCODE_FLAVORS}
        onChange={(v) => setFlavor(v)}
      />
      <Select<BedMesh>
        label="Bed mesh"
        value={s.bedMesh}
        options={BED_MESH_OPTIONS}
        onChange={(v) => set({ bedMesh: v })}
      />
      <p className="muted small">
        {s.bedMesh === 'off' && 'Off: no mesh command is added. Pick this on a printer without a bed probe.'}
        {s.bedMesh === 'load' &&
          'Load saved mesh: adds M420 S1 (Marlin) or BED_MESH_PROFILE LOAD=default (Klipper). The printer must already have a saved mesh. RepRap: no command.'}
        {s.bedMesh === 'probe' &&
          'Probe each print: adds G29 (Marlin, RepRap) or BED_MESH_CALIBRATE (Klipper) after the bed is hot. The printer needs a bed probe.'}
        {' '}The command goes into the start G-code after the wait-for-bed line (or after G28 in your own template).
      </p>
      <p className="muted small">
        The built-in engine prints these lines first and last. A flavor fills in its stock templates; your edits stay.
        Placeholders: <code>{TEMPLATE_PLACEHOLDERS.join(' ')}</code>. PrusaSlicer expressions also work:{' '}
        <code>{'{if layer_height < 0.1}...{else}...{endif}'}</code>, comparisons and math, and profile values such as{' '}
        <code>[nozzle_diameter]</code> or <code>{'{first_layer_temperature[0] - 10}'}</code>.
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
      {startDiffers && (
        <p className="muted small">
          This start G-code is not the stock {stockLabel} template. Projects saved by an older version keep their old
          text, so new stock lines (such as the prime line) are missing.{' '}
          {canMerge
            ? 'Use Update start template to add the stock lines and keep your custom lines.'
            : merge.matched === 0
              ? 'Your text has no stock lines, so Restore defaults is the only way to replace it. That removes your edits.'
              : 'Your text already has the current stock lines and your custom lines.'}
        </p>
      )}
      {canMerge && (
        <button className="btn wide subtle" onClick={() => set({ startGcode: merge.gcode })}>
          Update start template (keep custom lines)
        </button>
      )}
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
      {endDiffers && (
        <p className="muted small">
          This end G-code is not the stock {stockEndLabel} template. Projects saved by an older version keep their old
          text, so new stock lines are missing.{' '}
          {endPlan.oldStock
            ? 'Use Update end template to replace the old stock text with the current stock template.'
            : endPlan.canUpdate
              ? 'Use Update end template to add the stock lines and keep your custom lines.'
              : endPlan.matched === 0
                ? 'Your text has no stock lines, so Restore defaults is the only way to replace it. That removes your edits.'
                : 'Your text already has the current stock lines and your custom lines.'}
        </p>
      )}
      {endPlan.canUpdate && (
        <button className="btn wide subtle" onClick={() => set({ endGcode: endPlan.gcode })}>
          {endPlan.oldStock ? 'Update end template' : 'Update end template (keep custom lines)'}
        </button>
      )}
      <button
        className="btn wide subtle"
        onClick={() => set(flavorTemplates(s.flavor, printerPreset))}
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
