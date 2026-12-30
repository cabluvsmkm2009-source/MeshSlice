import { useStore } from '../../store';
import { BED_MESH_OPTIONS, GCODE_FLAVORS, type BedMesh, type GcodeFlavor } from '../../../core/types';
import { TEMPLATE_PLACEHOLDERS, mergeStartTemplate, planEndTemplateUpdate } from '../../../core/gcode';
import {
  flavorTemplates,
  hasPrinterEndGcode,
  hasPrinterStartGcode,
  isStockEndGcode,
  stockEndGcode,
  stockStartGcode,
} from '../../../core/presets';
import { Code, Group, Num, Select } from './controls';
import { ColorSettings } from './PrintGroups';
import { OrcaExtras } from './OrcaExtras';

export function AdvancedGroup({ active }: { active: boolean }) {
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
    <Group title="Advanced" active={active}>
      <ColorSettings />
      <Select<GcodeFlavor> label="G-code flavor" k="flavor" value={s.flavor} options={GCODE_FLAVORS} onChange={(v) => setFlavor(v)} />
      <Select<BedMesh> label="Bed mesh" k="bedMesh" value={s.bedMesh} options={BED_MESH_OPTIONS} />
      <Code label="Start G-code" k="startGcode" rows={8} />
      {startDiffers && (
        <p className="muted small">
          This start G-code is not the stock {stockLabel} template. Projects saved by an older version keep their old text, so new stock
          lines (such as the prime line) are missing.{' '}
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
      <Code label="End G-code" k="endGcode" rows={7} />
      {endDiffers && (
        <p className="muted small">
          This end G-code is not the stock {stockEndLabel} template. Projects saved by an older version keep their old text, so new stock
          lines are missing.{' '}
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
      <button className="btn wide subtle" onClick={() => set(flavorTemplates(s.flavor, printerPreset))}>
        Restore defaults
      </button>
      <details className="help-more">
        <summary>Placeholders for G-code</summary>
        <p className="muted small">
          The built-in engine prints these lines first and last. A flavor fills in its stock templates; your edits stay. Placeholders:{' '}
          <code>{TEMPLATE_PLACEHOLDERS.join(' ')}</code>. PrusaSlicer expressions also work:{' '}
          <code>{'{if layer_height < 0.1}...{else}...{endif}'}</code>, comparisons and math, and profile values such as{' '}
          <code>[nozzle_diameter]</code> or <code>{'{first_layer_temperature[0] - 10}'}</code>.
        </p>
      </details>
      <Num label="Pause at Z" k="pauseAtZ" min={0} max={Math.max(0, s.bedZ)} step={0.5} unit="mm" />
      <Code label="Layer change G-code" k="layerChangeGcode" rows={5} placeholder="; runs at the start of every layer" />
      <OrcaExtras part="advanced" />
    </Group>
  );
}
