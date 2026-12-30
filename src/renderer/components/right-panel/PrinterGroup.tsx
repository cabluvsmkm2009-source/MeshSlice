import { useState } from 'react';
import { useStore } from '../../store';
import { PRINTER_PRESETS, allMaterialPresets, allPrinterPresets, printerChoices } from '../../../core/presets';
import { Findable, Group, Num, Select } from './controls';

export function PrinterGroup({ active }: { active: boolean }) {
  const s = useStore((st) => st.settings);
  const set = useStore((st) => st.setSettings);
  const busy = useStore((st) => st.busy);
  const printerPreset = useStore((st) => st.printerPreset);
  const materialPreset = useStore((st) => st.materialPreset);
  const applyPrinterPreset = useStore((st) => st.applyPrinterPreset);
  const applyMaterialPreset = useStore((st) => st.applyMaterialPreset);
  const userPrinters = useStore((st) => st.userPrinterPresets);
  const userMaterials = useStore((st) => st.userMaterialPresets);
  const recentPrinters = useStore((st) => st.recentPrinterPresets);
  const savePrinterPreset = useStore((st) => st.savePrinterPreset);
  const saveMaterialPreset = useStore((st) => st.saveMaterialPreset);
  const deletePrinterPreset = useStore((st) => st.deletePrinterPreset);
  const deleteMaterialPreset = useStore((st) => st.deleteMaterialPreset);
  const importSettingsProfile = useStore((st) => st.importSettingsProfile);
  const exportSettingsProfile = useStore((st) => st.exportSettingsProfile);

  const [printerName, setPrinterName] = useState('');
  const [materialName, setMaterialName] = useState('');
  const [printerQuery, setPrinterQuery] = useState('');
  const printerUserIds = new Set(userPrinters.map((p) => p.id));
  const printerIsUser = printerUserIds.has(printerPreset);
  const printerNote = PRINTER_PRESETS.find((p) => p.id === printerPreset)?.note;
  const materialIsUser = userMaterials.some((p) => p.id === materialPreset);
  // Printer drop-down: a text search filters the list, and the last picked printers show under Recent.
  const printerList = allPrinterPresets(userPrinters).map((p) => ({
    id: p.id,
    label: p.label,
    group: printerUserIds.has(p.id) ? 'My presets' : (p.group ?? 'Other printers'),
    brand: p.brand,
  }));
  const { options: printerOptions, matched: printerMatchCount } = printerChoices(printerList, printerPreset, recentPrinters, printerQuery);
  const printerQueryText = printerQuery.trim();

  return (
    <Group title="Printer" active={active}>
      <input
        type="search"
        className="printer-search"
        placeholder="Find printer…"
        aria-label="Find printer"
        value={printerQuery}
        onChange={(e) => setPrinterQuery(e.target.value)}
      />
      {printerQueryText && printerMatchCount === 0 && <p className="muted small">No printer matches “{printerQueryText}”.</p>}
      <Findable name="Printer name for external engines">
        <label className="field col">
          <span className="field-label">Printer name for external engines</span>
          <input
            type="text"
            value={s.printerName}
            maxLength={80}
            placeholder="MeshSlice"
            onChange={(e) => set({ printerName: e.target.value })}
          />
        </label>
      </Findable>
      <Select
        label="Printer"
        value={printerPreset}
        options={printerOptions}
        onChange={(id) => {
          applyPrinterPreset(id);
          setPrinterQuery('');
        }}
      />
      {printerNote && <p className="muted small">{printerNote}</p>}
      <div className="preset-row">
        <input
          type="text"
          placeholder="Save this printer as…"
          value={printerName}
          maxLength={40}
          onChange={(e) => setPrinterName(e.target.value)}
        />
        <button
          className="btn small"
          disabled={!printerName.trim()}
          onClick={() => {
            savePrinterPreset(printerName);
            setPrinterName('');
          }}
          title="Save the printer fields below as a preset"
        >
          Save
        </button>
        {printerIsUser && (
          <button className="btn small" onClick={() => deletePrinterPreset(printerPreset)} title="Delete this saved preset">
            Delete
          </button>
        )}
      </div>
      <Select
        label="Material"
        value={materialPreset}
        options={[{ id: '', label: 'Custom' }, ...allMaterialPresets(userMaterials).map((p) => ({ id: p.id, label: p.label }))]}
        onChange={applyMaterialPreset}
      />
      <div className="preset-row">
        <input
          type="text"
          placeholder="Save this material as…"
          value={materialName}
          maxLength={40}
          onChange={(e) => setMaterialName(e.target.value)}
        />
        <button
          className="btn small"
          disabled={!materialName.trim()}
          onClick={() => {
            saveMaterialPreset(materialName);
            setMaterialName('');
          }}
          title="Save the material fields below as a preset"
        >
          Save
        </button>
        {materialIsUser && (
          <button className="btn small" onClick={() => deleteMaterialPreset(materialPreset)} title="Delete this saved preset">
            Delete
          </button>
        )}
      </div>
      <Num label="Bed X" value={s.bedX} min={50} max={1000} step={5} unit="mm" onChange={(v) => set({ bedX: v })} />
      <Num label="Bed Y" value={s.bedY} min={50} max={1000} step={5} unit="mm" onChange={(v) => set({ bedY: v })} />
      <Num label="Bed Z" value={s.bedZ} min={50} max={2000} step={5} unit="mm" onChange={(v) => set({ bedZ: v })} />
      <Num label="Nozzle" value={s.nozzle} min={0.1} max={2} step={0.05} unit="mm" onChange={(v) => set({ nozzle: v })} />
      <Num
        label="Filament"
        value={s.filamentDiameter}
        min={1}
        max={3}
        step={0.05}
        unit="mm"
        onChange={(v) => set({ filamentDiameter: v })}
      />
      <p className="muted small">A preset fills in the printer and material fields. Saved presets and settings are kept between starts.</p>
      <div className="btn-row">
        <button
          className="btn small"
          disabled={busy}
          onClick={() => void importSettingsProfile()}
          title="Read settings from a PrusaSlicer .ini, an OrcaSlicer .json or a MeshSlice Studio settings file"
        >
          Import profile…
        </button>
        <button
          className="btn small"
          disabled={busy}
          onClick={() => void exportSettingsProfile()}
          title="Save all current settings to a JSON file"
        >
          Export settings
        </button>
      </div>
    </Group>
  );
}
