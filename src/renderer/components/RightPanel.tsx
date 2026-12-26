import { useEffect, useState, type ReactNode } from 'react';
import { useStore, worldDims } from '../store';
import {
  GCODE_FLAVORS,
  type AdhesionType,
  type ExternalEngine,
  type GcodeFlavor,
  type InfillPattern,
  type SeamPosition,
  type SliceEngine,
  type Vec3,
  type WallOrder,
} from '../../core/types';
import { defaultSupportDensity } from '../../shared/support';
import { SLICER_NAMES, slicerPercent } from '../../shared/slicer';
import { TEMPLATE_PLACEHOLDERS } from '../../core/gcode';
import { allMaterialPresets, allPrinterPresets, flavorTemplates, printerChoices } from '../../core/presets';

function Num(props: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
}) {
  const { label, value, onChange, min, max, step, unit } = props;
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <span className="field-input">
        <input
          type="number"
          value={value}
          min={min}
          max={max}
          step={step ?? 1}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (!Number.isFinite(v)) return;
            let clamped = v;
            if (min !== undefined) clamped = Math.max(min, clamped);
            if (max !== undefined) clamped = Math.min(max, clamped);
            onChange(clamped);
          }}
        />
        {unit && <span className="unit">{unit}</span>}
      </span>
    </label>
  );
}

function Select<T extends string>(props: {
  label: string;
  value: T;
  options: { id: T; label: string; group?: string }[];
  onChange: (v: T) => void;
}) {
  // Options with the same group name share one group in the list; options without a group stay at the top.
  const groups = new Map<string, { id: T; label: string }[]>();
  const option = (o: { id: T; label: string }) => (
    <option key={o.id} value={o.id}>
      {o.label}
    </option>
  );
  for (const o of props.options) {
    const key = o.group ?? '';
    const list = groups.get(key);
    if (list) list.push({ id: o.id, label: o.label });
    else groups.set(key, [{ id: o.id, label: o.label }]);
  }
  return (
    <label className="field">
      <span className="field-label">{props.label}</span>
      <span className="field-input">
        <select value={props.value} onChange={(e) => props.onChange(e.target.value as T)}>
          {Array.from(groups.entries()).map(([name, items]) =>
            name ? (
              <optgroup key={name} label={name}>
                {items.map(option)}
              </optgroup>
            ) : (
              items.map(option)
            ),
          )}
        </select>
      </span>
    </label>
  );
}

function Check(props: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="field check">
      <span className="field-label">{props.label}</span>
      <input type="checkbox" checked={props.value} onChange={(e) => props.onChange(e.target.checked)} />
    </label>
  );
}

// One settings group: shown only while its tile is open.
function Group(props: { title: string; active: boolean; children: ReactNode }) {
  if (!props.active) return null;
  return (
    <div
      className="tool-settings right-group"
      role="region"
      aria-label={props.title.endsWith('settings') ? props.title : `${props.title} settings`}
    >
      <div className="tool-settings-head">
        <span className="tool-settings-title">{props.title}</span>
      </div>
      {props.children}
    </div>
  );
}

type SettingsGroupId =
  | 'printer'
  | 'engine'
  | 'temp'
  | 'quality'
  | 'walls'
  | 'infill'
  | 'support'
  | 'adhesion'
  | 'speed'
  | 'retraction'
  | 'gcode'
  | 'post';

const SETTINGS_GROUPS: { id: SettingsGroupId; tile: string; title: string }[] = [
  { id: 'printer', tile: 'Printer', title: 'Printer' },
  { id: 'engine', tile: 'Engine', title: 'Slicing engine' },
  { id: 'temp', tile: 'Temp', title: 'Temp settings' },
  { id: 'quality', tile: 'Quality', title: 'Quality' },
  { id: 'walls', tile: 'Walls', title: 'Walls and solid layers' },
  { id: 'infill', tile: 'Infill', title: 'Infill' },
  { id: 'support', tile: 'Support', title: 'Support' },
  { id: 'adhesion', tile: 'Adhesion', title: 'Adhesion' },
  { id: 'speed', tile: 'Speed', title: 'Speed' },
  { id: 'retraction', tile: 'Retraction', title: 'Retraction and cooling' },
  { id: 'gcode', tile: 'G-code', title: 'Start / end G-code' },
  { id: 'post', tile: 'Post', title: 'Post-processing' },
];

function GroupIcon({ id }: { id: SettingsGroupId }) {
  const paths: Record<SettingsGroupId, ReactNode> = {
    printer: (
      <>
        <path d="M6 3h12" />
        <path d="M6 3v18" />
        <path d="M18 3v18" />
        <rect x="9" y="8" width="6" height="4" rx="1" />
        <path d="M4 21h16" />
      </>
    ),
    engine: (
      <>
        <rect x="7" y="7" width="10" height="10" rx="2" />
        <path d="M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4" />
      </>
    ),
    temp: (
      <>
        <path d="M12 4a2 2 0 0 0-2 2v8a4 4 0 1 0 4 0V6a2 2 0 0 0-2-2z" />
        <path d="M12 10v6" />
      </>
    ),
    quality: (
      <>
        <path d="M12 4l8 4-8 4-8-4 8-4z" />
        <path d="M4 12l8 4 8-4" />
        <path d="M4 16l8 4 8-4" />
      </>
    ),
    walls: (
      <>
        <rect x="4" y="5" width="16" height="14" rx="2" />
        <path d="M4 12h16M12 5v7M8 12v7M16 12v7" />
      </>
    ),
    infill: (
      <>
        <rect x="4" y="4" width="16" height="16" rx="2" />
        <path d="M4 12h16M12 4v16" />
      </>
    ),
    support: (
      <>
        <path d="M5 20h14" />
        <path d="M8 20V9l4-4 4 4v11" />
        <path d="M8 13h8" />
      </>
    ),
    adhesion: (
      <>
        <ellipse cx="12" cy="15" rx="7" ry="3" />
        <ellipse cx="12" cy="15" rx="3" ry="1.2" />
      </>
    ),
    speed: <path d="M13 3L7 13h4l-1 8 7-11h-4l0-7z" />,
    retraction: (
      <>
        <path d="M5 5h14" />
        <path d="M12 20V8" />
        <path d="M8 12l4-4 4 4" />
      </>
    ),
    gcode: (
      <>
        <path d="M9 7l-5 5 5 5" />
        <path d="M15 7l5 5-5 5" />
      </>
    ),
    post: (
      <>
        <circle cx="12" cy="12" r="8" />
        <path d="M12 8v4l3 2" />
      </>
    ),
  };
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[id]}
    </svg>
  );
}

const ENGINES: { id: SliceEngine; label: string }[] = [
  { id: 'builtin', label: 'Built-in' },
  { id: 'orca', label: 'OrcaSlicer' },
  { id: 'prusaslicer', label: 'PrusaSlicer' },
];

const ADHESION: { id: AdhesionType; label: string }[] = [
  { id: 'skirt', label: 'Skirt' },
  { id: 'brim', label: 'Brim' },
  { id: 'none', label: 'None' },
];

/** One-time download of an external slicer into the MeshSlice data folder. */
function SlicerDownload(props: { engine: ExternalEngine; busy: boolean }) {
  const { engine, busy } = props;
  const downloads = useStore((st) => st.slicerDownloads);
  const progress = useStore((st) => st.slicerProgress);
  const download = useStore((st) => st.downloadSlicer);
  const info = downloads.find((d) => d.engine === engine);
  if (!info) return null;
  const label = SLICER_NAMES[engine];
  if (!info.available) {
    return <p className="muted small">No automatic download of {label} is available for this system.</p>;
  }
  let text = info.installed
    ? `Use downloaded ${label}`
    : `Download ${label} (${Math.round(info.sizeBytes / 1e6)} MB)`;
  if (progress?.engine === engine) {
    if (progress.phase === 'unpack') {
      text = 'Unpacking\u2026';
    } else {
      text = `Downloading\u2026 ${slicerPercent(progress)}%`;
    }
  }
  return (
    <>
      <button className="btn" onClick={() => download(engine)} disabled={busy}>
        {text}
      </button>
      <p className="muted small">
        {info.installed
          ? `${label} ${info.version} is already in the MeshSlice data folder. This button selects it.`
          : `MeshSlice Studio downloads ${label} ${info.version} once into its own data folder and sets the program path. You need internet for this.`}
      </p>
    </>
  );
}

export function RightPanel({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const s = useStore((st) => st.settings);
  const set = useStore((st) => st.setSettings);
  const detected = useStore((st) => st.detectedSlicers);
  const detect = useStore((st) => st.detectSlicers);
  const selectEngine = useStore((st) => st.selectEngine);
  const loadSlicerDownloads = useStore((st) => st.loadSlicerDownloads);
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
  const setFlavor = useStore((st) => st.setFlavor);
  const importSettingsProfile = useStore((st) => st.importSettingsProfile);
  const exportSettingsProfile = useStore((st) => st.exportSettingsProfile);
  const objects = useStore((st) => st.objects);
  const selectedIds = useStore((st) => st.selectedIds);

  // Size of the object used for the default support density: the selected object, else the largest visible one.
  const supportDims = (() => {
    const picked = selectedIds.length === 1 ? objects.find((o) => o.id === selectedIds[0]) : undefined;
    const list = picked ? [picked] : objects.filter((o) => o.visible && !o.blocker);
    let best: Vec3 | null = null;
    let bestMax = 0;
    for (const o of list) {
      const d = worldDims(o);
      const m = Math.max(d[0], d[1], d[2]);
      if (m > bestMax) {
        bestMax = m;
        best = d;
      }
    }
    return best;
  })();

  const [printerName, setPrinterName] = useState('');
  const [materialName, setMaterialName] = useState('');
  const [printerQuery, setPrinterQuery] = useState('');
  const [openGroup, setOpenGroup] = useState<SettingsGroupId | null>(null);
  const printerUserIds = new Set(userPrinters.map((p) => p.id));
  const printerIsUser = printerUserIds.has(printerPreset);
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

  useEffect(() => {
    void loadSlicerDownloads();
  }, [loadSlicerDownloads]);

  return (
    <aside className={`panel right settings-panel ${collapsed ? 'collapsed' : ''}`}>
      <button
        className="menu-collapse"
        onClick={onToggle}
        title={collapsed ? 'Open the slicer settings' : 'Collapse the slicer settings'}
        aria-label={collapsed ? 'Open the slicer settings' : 'Collapse the slicer settings'}
        aria-expanded={!collapsed}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={collapsed ? 'M14 6l-6 6 6 6' : 'M10 6l6 6-6 6'} />
        </svg>
      </button>
      <div className="menu-head">
        <h2>Slicer settings</h2>
      </div>
      <div className="menu-body">
        <div className="tool-grid right-group-grid" role="group" aria-label="Settings groups">
          {SETTINGS_GROUPS.map((g) => (
            <button
              key={g.id}
              type="button"
              className={`tool-tile ${openGroup === g.id ? 'active' : ''}`}
              aria-pressed={openGroup === g.id}
              title={`${g.title}: open or close these settings`}
              onClick={() => setOpenGroup(openGroup === g.id ? null : g.id)}
            >
              <span className="tool-tile-icon">
                <GroupIcon id={g.id} />
              </span>
              <span className="tool-tile-label">{g.tile}</span>
            </button>
          ))}
        </div>
        {openGroup === null && (
          <p className="muted small right-group-hint">Click a tile to open its settings. Click the same tile again to close them.</p>
        )}
      <Group title="Printer" active={openGroup === 'printer'}>
        <input
          type="search"
          className="printer-search"
          placeholder="Find printer…"
          aria-label="Find printer"
          value={printerQuery}
          onChange={(e) => setPrinterQuery(e.target.value)}
        />
        {printerQueryText && printerMatchCount === 0 && <p className="muted small">No printer matches “{printerQueryText}”.</p>}
        <Select
          label="Printer"
          value={printerPreset}
          options={printerOptions}
          onChange={(id) => {
            applyPrinterPreset(id);
            setPrinterQuery('');
          }}
        />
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
        <Num label="Filament" value={s.filamentDiameter} min={1} max={3} step={0.05} unit="mm" onChange={(v) => set({ filamentDiameter: v })} />
        <p className="muted small">
          A preset fills in the printer and material fields. Saved presets and settings are kept between starts.
        </p>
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

      <Group title="Slicing engine" active={openGroup === 'engine'}>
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
          <p className="muted small">MeshSlice Studio slices the plate itself. No extra software needed.</p>
        ) : (
          <div className="stack">
            <p className="muted small">
              {SLICER_NAMES[s.engine]} does the slicing. MeshSlice Studio sends the plate with per-object settings and support
              blockers, and shows the result in Preview. The program needs its printer profile set up once.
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

      <Group title="Temp settings" active={openGroup === 'temp'}>
        <Num label="Nozzle temp" value={s.nozzleTemp} min={0} max={400} step={5} unit="°C" onChange={(v) => set({ nozzleTemp: v })} />
        <Num label="Temp step" value={s.layerTempStep} min={-20} max={20} step={5} unit="°C" onChange={(v) => set({ layerTempStep: v })} />
        {s.layerTempStep !== 0 && (
          <>
            <Num
              label="Temp step height"
              value={s.layerTempStepHeight}
              min={1}
              max={100}
              step={1}
              unit="mm"
              onChange={(v) => set({ layerTempStepHeight: v })}
            />
            <p className="muted small">
              Every step height, measured up from the bed, the nozzle temperature changes by this amount (M109 at the
              start of the layer). Temp step 0 is off. Use it for a temperature tower.
            </p>
          </>
        )}
        <Num label="Bed temp" value={s.bedTemp} min={0} max={150} step={5} unit="°C" onChange={(v) => set({ bedTemp: v })} />
        <Num label="Flow" value={s.flow} min={50} max={150} step={1} unit="%" onChange={(v) => set({ flow: v })} />
      </Group>

      <Group title="Quality" active={openGroup === 'quality'}>
        <Num label="Layer height" value={s.layerHeight} min={0.04} max={1} step={0.01} unit="mm" onChange={(v) => set({ layerHeight: v })} />
        <Num label="First layer" value={s.firstLayerHeight} min={0.08} max={1} step={0.01} unit="mm" onChange={(v) => set({ firstLayerHeight: v })} />
        <Check label="Adaptive layers" value={s.adaptiveLayers} onChange={(v) => set({ adaptiveLayers: v })} />
        {s.adaptiveLayers && (
          <>
            <Num
              label="Min layer height"
              value={s.minLayerHeight}
              min={0.04}
              max={Math.max(0.04, s.layerHeight)}
              step={0.01}
              unit="mm"
              onChange={(v) => set({ minLayerHeight: v })}
            />
            <p className="muted small">
              Adaptive layers print thinner layers on slopes and curves, down to the min layer height. Straight walls
              print at the layer height. Built-in engine only.
            </p>
          </>
        )}
        <Check label="Variable layer height" value={s.variableLayerHeight} onChange={(v) => set({ variableLayerHeight: v })} />
        {s.variableLayerHeight && (
          <>
            {s.layerHeightBands.map((b, i) => (
              <div className="band-box" key={i}>
                <div className="band-head">
                  <span>Band {i + 1}</span>
                  <button
                    className="btn small"
                    onClick={() => set({ layerHeightBands: s.layerHeightBands.filter((_, j) => j !== i) })}
                    title="Remove this band"
                  >
                    Remove
                  </button>
                </div>
                <Num
                  label="From Z"
                  value={b.fromZ}
                  min={0}
                  max={s.bedZ}
                  step={0.5}
                  unit="mm"
                  onChange={(v) =>
                    set({ layerHeightBands: s.layerHeightBands.map((x, j) => (j === i ? { ...x, fromZ: v } : x)) })
                  }
                />
                <Num
                  label="To Z"
                  value={b.toZ}
                  min={0}
                  max={s.bedZ}
                  step={0.5}
                  unit="mm"
                  onChange={(v) =>
                    set({ layerHeightBands: s.layerHeightBands.map((x, j) => (j === i ? { ...x, toZ: v } : x)) })
                  }
                />
                <Num
                  label="Layer height"
                  value={b.layerHeight}
                  min={0.04}
                  max={Math.max(0.04, s.layerHeight)}
                  step={0.01}
                  unit="mm"
                  onChange={(v) =>
                    set({ layerHeightBands: s.layerHeightBands.map((x, j) => (j === i ? { ...x, layerHeight: v } : x)) })
                  }
                />
              </div>
            ))}
            <button
              className="btn wide subtle"
              onClick={() =>
                set({
                  layerHeightBands: [
                    ...s.layerHeightBands,
                    { fromZ: 0, toZ: 10, layerHeight: Math.min(s.layerHeight, Math.max(0.04, s.minLayerHeight)) },
                  ],
                })
              }
              title="Add a height band with its own layer height"
            >
              Add height band
            </button>
            <p className="muted small">
              Bands are heights above the bed. Inside a band the layer prints at its layer height; outside it uses the
              normal layer height. Adaptive layers stay on top of bands. Built-in engine only.
            </p>
          </>
        )}
        <Num label="Line width" value={s.lineWidth} min={0.2} max={1.5} step={0.01} unit="mm" onChange={(v) => set({ lineWidth: v })} />
      </Group>

      <Group title="Walls and solid layers" active={openGroup === 'walls'}>
        <Num label="Wall loops" value={s.perimeters} min={0} max={12} step={1} onChange={(v) => set({ perimeters: v })} />
        <Num label="Top layers" value={s.topLayers} min={0} max={30} step={1} onChange={(v) => set({ topLayers: v })} />
        <Num label="Bottom layers" value={s.bottomLayers} min={0} max={30} step={1} onChange={(v) => set({ bottomLayers: v })} />
        <Select<WallOrder>
          label="Wall order"
          value={s.wallOrder}
          options={[
            { id: 'inner-first', label: 'Inner first' },
            { id: 'outer-first', label: 'Outer first' },
          ]}
          onChange={(v) => set({ wallOrder: v })}
        />
        <Select<SeamPosition>
          label="Seam"
          value={s.seamPosition}
          options={[
            { id: 'aligned', label: 'Aligned' },
            { id: 'nearest', label: 'Nearest' },
            { id: 'random', label: 'Random' },
          ]}
          onChange={(v) => set({ seamPosition: v })}
        />
        <Check label="Fill thin gaps" value={s.gapFill} onChange={(v) => set({ gapFill: v })} />
        <p className="muted small">
          Gap fill puts dense single lines in narrow walls where normal infill leaves holes.
        </p>
      </Group>

      <Group title="Infill" active={openGroup === 'infill'}>
        <Num label="Density" value={s.infillDensity} min={0} max={100} step={5} unit="%" onChange={(v) => set({ infillDensity: v })} />
        <Select<InfillPattern>
          label="Pattern"
          value={s.infillPattern}
          options={[
            { id: 'grid', label: 'Grid' },
            { id: 'lines', label: 'Lines' },
            { id: 'concentric', label: 'Concentric' },
          ]}
          onChange={(v) => set({ infillPattern: v })}
        />
      </Group>

      <Group title="Support" active={openGroup === 'support'}>
        <Check
          label="Generate support"
          value={s.support}
          onChange={(v) => {
            if (v && !s.support) {
              // Default density from the object: 50% for small parts, 60% for parts 80 mm or larger.
              const auto = s.supportDensity === 15 || s.supportDensity === 50 || s.supportDensity === 60;
              set({ support: true, supportDensity: auto ? defaultSupportDensity(supportDims) : s.supportDensity });
            } else {
              set({ support: v });
            }
          }}
        />
        <Num label="Overhang angle" value={s.supportOverhangAngle} min={5} max={85} step={5} unit="°" onChange={(v) => set({ supportOverhangAngle: v })} />
        <Num label="Density" value={s.supportDensity} min={5} max={100} step={5} unit="%" onChange={(v) => set({ supportDensity: v })} />
        <Num label="Wall gap" value={s.supportGap} min={0} max={5} step={0.1} unit="mm" onChange={(v) => set({ supportGap: v })} />
        <Num label="Top layers" value={s.supportInterfaceLayers} min={0} max={10} step={1} onChange={(v) => set({ supportInterfaceLayers: v })} />
        <Num label="Speed" value={s.supportSpeed} min={5} max={300} step={5} unit="mm/s" onChange={(v) => set({ supportSpeed: v })} />
        <p className="muted small">
          Support grows from the build plate or from the model top up to overhangs that are flatter than the overhang
          angle. The top layers print solid and sit one layer below the overhang. When you turn support on, Density
          starts at 50%, or 60% for an object 80 mm or larger.
        </p>
      </Group>

      <Group title="Adhesion" active={openGroup === 'adhesion'}>
        <div className="seg">
          {ADHESION.map((a) => (
            <button
              key={a.id}
              className={`seg-btn ${s.adhesion === a.id ? 'active' : ''}`}
              onClick={() => set({ adhesion: a.id })}
            >
              {a.label}
            </button>
          ))}
        </div>
        {s.adhesion === 'skirt' && (
          <>
            <Num label="Skirt loops" value={s.skirtLoops} min={0} max={10} step={1} onChange={(v) => set({ skirtLoops: v })} />
            <Num label="Skirt gap" value={s.skirtDistance} min={0.5} max={40} step={0.5} unit="mm" onChange={(v) => set({ skirtDistance: v })} />
          </>
        )}
        {s.adhesion === 'brim' && (
          <>
            <Num label="Brim width" value={s.brimWidth} min={0} max={30} step={0.5} unit="mm" onChange={(v) => set({ brimWidth: v })} />
            <p className="muted small">The brim prints flat loops around each object on the first layer for better bed grip.</p>
          </>
        )}
        {s.adhesion === 'none' && <p className="muted small">No skirt or brim is printed.</p>}
      </Group>

      <Group title="Speed" active={openGroup === 'speed'}>
        <Num label="Walls" value={s.wallSpeed} min={5} max={600} step={5} unit="mm/s" onChange={(v) => set({ wallSpeed: v })} />
        <Num label="Infill" value={s.infillSpeed} min={5} max={600} step={5} unit="mm/s" onChange={(v) => set({ infillSpeed: v })} />
        <Num label="Solid" value={s.solidSpeed} min={5} max={600} step={5} unit="mm/s" onChange={(v) => set({ solidSpeed: v })} />
        <Num label="Bridge" value={s.bridgeSpeed} min={5} max={600} step={5} unit="mm/s" onChange={(v) => set({ bridgeSpeed: v })} />
        <Num label="First layer" value={s.firstLayerSpeed} min={5} max={200} step={5} unit="mm/s" onChange={(v) => set({ firstLayerSpeed: v })} />
        <Num label="Travel" value={s.travelSpeed} min={20} max={1000} step={10} unit="mm/s" onChange={(v) => set({ travelSpeed: v })} />
        <Num label="Acceleration" value={s.acceleration} min={100} max={20000} step={100} unit="mm/s²" onChange={(v) => set({ acceleration: v })} />
        <p className="muted small">
          Bridge is the speed for lines over air (no model below: walls, solid, infill and gap fill). Those layers also get full fan. Acceleration is
          used for the time estimate only. It is not written to the G-code.
        </p>
      </Group>

      <Group title="Retraction and cooling" active={openGroup === 'retraction'}>
        <Check label="Retraction" value={s.retract} onChange={(v) => set({ retract: v })} />
        <Num label="Retract length" value={s.retractLength} min={0} max={10} step={0.1} unit="mm" onChange={(v) => set({ retractLength: v })} />
        <Num label="Retract speed" value={s.retractSpeed} min={5} max={120} step={5} unit="mm/s" onChange={(v) => set({ retractSpeed: v })} />
        <Num label="Min travel" value={s.retractMinTravel} min={0.2} max={20} step={0.2} unit="mm" onChange={(v) => set({ retractMinTravel: v })} />
        <Num label="Z-hop" value={s.zHop} min={0} max={2} step={0.05} unit="mm" onChange={(v) => set({ zHop: v })} />
        <Num label="Fan" value={s.fanPercent} min={0} max={100} step={5} unit="%" onChange={(v) => set({ fanPercent: v })} />
        <Num label="Fan from layer" value={s.fanFromLayer} min={0} max={20} step={1} onChange={(v) => set({ fanFromLayer: v })} />
      </Group>

      <Group title="Start / end G-code" active={openGroup === 'gcode'}>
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

      <Group title="Post-processing" active={openGroup === 'post'}>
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
      </div>
    </aside>
  );
}

