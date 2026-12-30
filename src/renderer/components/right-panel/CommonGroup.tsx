import { useStore, worldDims } from '../../store';
import { allMaterialPresets, allPrinterPresets, printerChoices } from '../../../core/presets';
import type { AdhesionType, Vec3 } from '../../../core/types';
import { defaultSupportDensity } from '../../../shared/support';
import { OrcaProfilePicker } from '../OrcaProfiles';
import { Check, Findable, Group, Num, Row, Select } from './controls';

const ADHESION: { id: AdhesionType; label: string }[] = [
  { id: 'skirt', label: 'Skirt' },
  { id: 'brim', label: 'Brim' },
  { id: 'none', label: 'None' },
];

/** Largest visible model, or the selected one: its size decides the first support density. */
function supportDims(): Vec3 | null {
  const { objects, selectedIds } = useStore.getState();
  const picked = selectedIds.length === 1 ? objects.find((o) => o.id === selectedIds[0]) : undefined;
  const sizes = (picked ? [picked] : objects.filter((o) => o.visible && !o.blocker)).map(worldDims);
  return sizes.sort((a, b) => Math.max(...b) - Math.max(...a))[0] ?? null;
}

/** Printer and material presets of MeshSlice itself. */
export function PresetPickers() {
  const printerPreset = useStore((st) => st.printerPreset);
  const materialPreset = useStore((st) => st.materialPreset);
  const userPrinters = useStore((st) => st.userPrinterPresets);
  const userMaterials = useStore((st) => st.userMaterialPresets);
  const recent = useStore((st) => st.recentPrinterPresets);
  const applyPrinterPreset = useStore((st) => st.applyPrinterPreset);
  const applyMaterialPreset = useStore((st) => st.applyMaterialPreset);
  const mine = new Set(userPrinters.map((p) => p.id));
  const list = allPrinterPresets(userPrinters).map((p) => ({
    id: p.id,
    label: p.label,
    group: mine.has(p.id) ? 'My presets' : (p.group ?? 'Other printers'),
    brand: p.brand,
  }));
  return (
    <>
      <Select
        label="Printer"
        value={printerPreset}
        options={printerChoices(list, printerPreset, recent, '').options}
        onChange={applyPrinterPreset}
      />
      <Select
        label="Material"
        value={materialPreset}
        options={[{ id: '', label: 'Custom' }, ...allMaterialPresets(userMaterials).map((p) => ({ id: p.id, label: p.label }))]}
        onChange={applyMaterialPreset}
      />
    </>
  );
}

/** The settings most prints need. They stay in view above the groups. */
export function CommonGroup({ detailsOpen, onDetails }: { detailsOpen: boolean; onDetails: () => void }) {
  const s = useStore((st) => st.settings);
  const set = useStore((st) => st.setSettings);
  const orca = s.engine === 'orca' && s.printerType !== 'resin';
  return (
    <Group title="Common" active>
      {orca && (
        <Findable name="OrcaSlicer printer">
          <OrcaProfilePicker />
        </Findable>
      )}
      {!(orca && s.orcaMachine) && <PresetPickers />}
      <Findable name="Printer and engine">
        <button type="button" className="btn wide details-btn" aria-expanded={detailsOpen} onClick={onDetails}>
          {detailsOpen ? 'Close printer and engine' : 'Printer and engine…'}
        </button>
      </Findable>
      {s.printerType !== 'resin' && (
        <>
          <Num label="Layer height" k="layerHeight" min={0.04} max={1} step={0.01} unit="mm" />
          <Num label="Infill density" k="infillDensity" min={0} max={100} step={5} unit="%" />
          <Check
            label="Supports"
            k="support"
            onChange={(v) => {
              // Default density from the object: 50% for small parts, 60% for parts 80 mm or larger.
              const auto = [15, 50, 60].includes(s.supportDensity);
              set({ support: v, ...(v && auto ? { supportDensity: defaultSupportDensity(supportDims()) } : {}) });
            }}
          />
          <Row label="Adhesion" k="adhesion">
            {(id) => (
              <span className="seg compact" id={id} role="group" aria-label="Adhesion">
                {ADHESION.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    className={`seg-btn ${s.adhesion === a.id ? 'active' : ''}`}
                    aria-pressed={s.adhesion === a.id}
                    onClick={() => set({ adhesion: a.id })}
                  >
                    {a.label}
                  </button>
                ))}
              </span>
            )}
          </Row>
        </>
      )}
    </Group>
  );
}
