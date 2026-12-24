import { useEffect, useState, type ReactNode } from 'react';
import { formatDims, SHAPE_LABELS, useStore, worldDims, type BoolOp, type ShapeKind } from '../store';
import { PART_LIBRARY } from '../../core/parts';
import { CALIBRATION_TOOLS } from '../../core/calibration';
import type { InfillPattern, Vec3 } from '../../core/types';

type RailIconName = 'import' | 'scene' | 'add' | 'transform' | 'edit' | 'tools' | 'export' | 'updates' | 'help';

const RAIL_ICONS: Record<RailIconName, ReactNode> = {
  import: (
    <>
      <path d="M12 4v10" />
      <path d="M8 10l4 4 4-4" />
      <path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
    </>
  ),
  scene: (
    <>
      <path d="M12 3l9 5-9 5-9-5 9-5z" />
      <path d="M3 14l9 5 9-5" />
    </>
  ),
  add: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M12 8v8" />
      <path d="M8 12h8" />
    </>
  ),
  transform: (
    <>
      <path d="M12 3v18" />
      <path d="M3 12h18" />
      <path d="M9 6l3-3 3 3" />
      <path d="M9 18l3 3 3-3" />
      <path d="M6 9l-3 3 3 3" />
      <path d="M18 9l3 3-3 3" />
    </>
  ),
  edit: (
    <>
      <path d="M4 20l4.5-1L20 7.5 16.5 4 5 15.5 4 20z" />
      <path d="M14 6.5l3.5 3.5" />
    </>
  ),
  tools: <path d="M5 3l14 8-6.2 1.4L11 19 5 3z" />,
  export: (
    <>
      <path d="M12 15V4" />
      <path d="M8 8l4-4 4 4" />
      <path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" />
    </>
  ),
  updates: (
    <>
      <path d="M20 12a8 8 0 1 1-2.34-5.66" />
      <path d="M20 4v5h-5" />
    </>
  ),
  help: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.6 9.2a2.5 2.5 0 1 1 3.7 2.2c-.8.5-1.3 1-1.3 1.9" />
      <path d="M12 16.8h.01" />
    </>
  ),
};

function RailIcon({ name }: { name: RailIconName }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {RAIL_ICONS[name]}
    </svg>
  );
}

type RailGroup = Exclude<RailIconName, 'import'>;

const RAIL_GROUPS: { id: RailGroup; label: string; title: string }[] = [
  { id: 'scene', label: 'Scene', title: 'Plates and the objects on the current plate' },
  { id: 'add', label: 'Add', title: 'Add shapes, parts, calibration tests, text or an OpenSCAD model' },
  { id: 'transform', label: 'Transform', title: 'Position, rotation, size, align and space evenly' },
  { id: 'edit', label: 'Edit', title: 'Edit the selected model, cut, combine shapes, support blocker, features and object settings' },
  { id: 'tools', label: 'Tools', title: 'Lay flat, measure, sketch, paint, face and edge' },
  { id: 'export', label: 'Export', title: 'Export STL, 3MF or OBJ' },
  { id: 'updates', label: 'Updates', title: 'Update feed, check, download and install' },
  { id: 'help', label: 'Help', title: 'About MeshSlice and updates' },
];

const AXES = ['X', 'Y', 'Z'] as const;

const fmtNum = (v: number) => {
  const r = Math.round(v * 100) / 100;
  return String(Object.is(r, -0) ? 0 : r);
};

/** Number input that lets the user type freely and sends each valid number. */
function NumField(props: {
  label?: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  title?: string;
  onChange: (v: number) => void;
}) {
  const [focused, setFocused] = useState(false);
  const [text, setText] = useState(fmtNum(props.value));
  useEffect(() => {
    if (!focused) setText(fmtNum(props.value));
  }, [props.value, focused]);
  const commit = (raw: string) => {
    setText(raw);
    const v = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(v)) return;
    let next = v;
    if (props.min !== undefined) next = Math.max(props.min, next);
    if (props.max !== undefined) next = Math.min(props.max, next);
    props.onChange(next);
  };
  const input = (
    <span className="field-input">
      <input
        type="number"
        value={text}
        min={props.min}
        max={props.max}
        step={props.step ?? 1}
        disabled={props.disabled}
        title={props.title}
        onFocus={() => {
          setFocused(true);
          setText(fmtNum(props.value));
        }}
        onChange={(e) => commit(e.target.value)}
        onBlur={() => {
          setFocused(false);
          setText(fmtNum(props.value));
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
      />
    </span>
  );
  if (!props.label) return input;
  return (
    <label className="field">
      <span className="field-label">{props.label}</span>
      {input}
    </label>
  );
}

/** One shape edit row: an amount field and the button that runs the edit on the selected model. */
function OpRow(props: {
  label: string;
  title: string;
  button: string;
  tip: string;
  value: number;
  min: number;
  disabled: boolean;
  onChange: (v: number) => void;
  onRun: () => void;
}) {
  return (
    <>
      <div className="row-label">{props.label}</div>
      <div className="inline-op">
        <NumField value={props.value} min={props.min} max={100} step={0.2} onChange={props.onChange} title={props.title} />
        <button className="btn" disabled={props.disabled} onClick={props.onRun} title={props.tip}>
          {props.button}
        </button>
      </div>
    </>
  );
}

function replaceAxis(vec: Vec3, index: number, value: number): Vec3 {
  const next = [...vec] as Vec3;
  next[index] = value;
  return next;
}

/** Feature list of the selected model: change an amount or remove a step, and the model rebuilds. */
function FeatureSection() {
  const selected = useStore((s) => s.objects.find((o) => o.id === s.selectedId) ?? null);
  const updateDirectFeature = useStore((s) => s.updateDirectFeature);
  const removeDirectFeature = useStore((s) => s.removeDirectFeature);
  const features = selected?.features ?? [];
  if (!selected || features.length === 0) return null;
  return (
    <section className="section">
      <div className="section-head">
        <h3>Features</h3>
      </div>
      {features.map((f) => {
        const label = f.kind === 'extrude' ? 'Extrude' : f.kind === 'chamfer' ? 'Chamfer' : 'Round';
        const edgeCount = f.kind === 'extrude' ? 0 : f.edges.length;
        return (
          <div className="inline-op" key={f.id}>
            <span className="row-label">
              {label}
              {edgeCount > 1 ? ` (${edgeCount} edges)` : ''}
            </span>
            <NumField
              value={f.amount}
              step={0.5}
              title={`${label} amount in mm`}
              onChange={(v) => updateDirectFeature(selected.id, f.id, v)}
            />
            <button
              className="btn"
              onClick={() => removeDirectFeature(selected.id, f.id)}
              title="Remove this feature and rebuild the model"
            >
              Remove
            </button>
          </div>
        );
      })}
      <p className="muted small">
        Change an amount to rebuild the model from its base shape. Two or more steps replay in order. A change that would split the model apart is refused. Turn or size a model clears its list.
      </p>
    </section>
  );
}

const SHAPES: ShapeKind[] = ['box', 'cylinder', 'sphere', 'cone'];
const OPS: { id: BoolOp; label: string }[] = [
  { id: 'add', label: 'Union' },
  { id: 'subtract', label: 'Subtract' },
  { id: 'intersect', label: 'Intersect' },
];

/** OpenSCAD panel part: program path, parameters and a button to render a .scad file. */
function OpenScadSection() {
  const openScadPath = useStore((s) => s.openScadPath);
  const openScadParams = useStore((s) => s.openScadParams);
  const openScadVersion = useStore((s) => s.openScadVersion);
  const openScadChecked = useStore((s) => s.openScadChecked);
  const setOpenScadPath = useStore((s) => s.setOpenScadPath);
  const setOpenScadParams = useStore((s) => s.setOpenScadParams);
  const detectOpenScad = useStore((s) => s.detectOpenScad);
  const findOpenScad = useStore((s) => s.findOpenScad);
  const importFiles = useStore((s) => s.importFiles);
  const busy = useStore((s) => s.busy);
  const [finding, setFinding] = useState(false);
  useEffect(() => {
    void detectOpenScad();
  }, [detectOpenScad]);
  const openScad = async () => {
    const files = await window.api.openScad();
    if (files.length) void importFiles(files);
  };
  return (
    <section className="section">
      <div className="section-head">
        <h3>OpenSCAD</h3>
      </div>
      <label className="field col">
        <span className="field-label">Program path</span>
        <input
          type="text"
          value={openScadPath}
          placeholder="/path/to/openscad"
          onChange={(e) => setOpenScadPath(e.target.value)}
        />
      </label>
      <button
        className="btn wide"
        disabled={finding}
        onClick={async () => {
          setFinding(true);
          try {
            await findOpenScad();
          } finally {
            setFinding(false);
          }
        }}
        title="Look for OpenSCAD at the path above, then in the usual install places"
      >
        {finding ? 'Looking…' : 'Find OpenSCAD'}
      </button>
      <p className="muted small">
        {openScadVersion
          ? openScadVersion === 'of an unknown version'
            ? 'OpenSCAD is ready.'
            : `OpenSCAD ${openScadVersion} is ready.`
          : openScadChecked
            ? 'OpenSCAD was not found. Install it from openscad.org, or type the program path.'
            : openScadPath
              ? 'OpenSCAD is not checked yet. Click Find OpenSCAD.'
              : 'OpenSCAD is not set. Install it from openscad.org, or type the program path.'}
      </p>
      <label className="field col">
        <span className="field-label">Parameters</span>
        <input
          type="text"
          value={openScadParams}
          placeholder="size=30; holes=4"
          onChange={(e) => setOpenScadParams(e.target.value)}
        />
      </label>
      <p className="muted small">
        Optional name=value pairs for the .scad file, separated by ; (one per line also works). They are passed to
        OpenSCAD with -D.
      </p>
      <button
        className="btn wide"
        disabled={busy}
        onClick={() => void openScad()}
        title="Pick a .scad file and render it with OpenSCAD"
      >
        Render .scad file…
      </button>
      <p className="muted small">Import also reads .scad files. The rendered mesh lands in the middle of the plate.</p>
    </section>
  );
}

/** Updates panel part: update feed address, check, download and install. */
function UpdateSection() {
  const updateFeedUrl = useStore((s) => s.updateFeedUrl);
  const updateAutoCheck = useStore((s) => s.updateAutoCheck);
  const updateInfo = useStore((s) => s.updateInfo);
  const updateChecking = useStore((s) => s.updateChecking);
  const updateDownloading = useStore((s) => s.updateDownloading);
  const updateProgress = useStore((s) => s.updateProgress);
  const downloadedUpdate = useStore((s) => s.downloadedUpdate);
  const updateInstallMessage = useStore((s) => s.updateInstallMessage);
  const setUpdateFeedUrl = useStore((s) => s.setUpdateFeedUrl);
  const setUpdateAutoCheck = useStore((s) => s.setUpdateAutoCheck);
  const checkForUpdate = useStore((s) => s.checkForUpdate);
  const downloadUpdate = useStore((s) => s.downloadUpdate);
  const installDownloadedUpdate = useStore((s) => s.installDownloadedUpdate);
  const mb = (n: number) => `${(n / (1024 * 1024)).toFixed(1)} MB`;
  const status = (() => {
    if (updateChecking) return <p className="muted small update-status">Checking for updates…</p>;
    if (!updateInfo) return null;
    if (!updateInfo.ok) {
      return <p className="update-status err small">{updateInfo.error ?? 'The update check failed.'}</p>;
    }
    if (!updateInfo.updateAvailable) {
      return <p className="muted small update-status">MeshSlice {updateInfo.currentVersion} is up to date.</p>;
    }
    return (
      <>
        <p className="update-status small">
          MeshSlice <strong>{updateInfo.latestVersion}</strong> is available (you have {updateInfo.currentVersion}).
        </p>
        {updateInfo.notes && <p className="muted small update-notes">{updateInfo.notes}</p>}
        {!updateInfo.asset ? (
          <p className="muted small update-status">
            The update feed has no download for this system ({updateInfo.platform}).
          </p>
        ) : downloadedUpdate ? (
          <button className="btn wide primary" onClick={() => void installDownloadedUpdate()}>
            Install update
          </button>
        ) : updateDownloading ? (
          <>
            <div className="update-bar">
              <div
                className="update-bar-fill"
                style={{
                  width: updateProgress?.total ? `${Math.min(100, (100 * updateProgress.received) / updateProgress.total)}%` : '100%',
                }}
              />
            </div>
            <p className="muted small update-status">
              Downloading… {updateProgress ? mb(updateProgress.received) : '0.0 MB'}
              {updateProgress?.total ? ` of ${mb(updateProgress.total)}` : ''}
            </p>
          </>
        ) : (
          <button className="btn wide" onClick={() => void downloadUpdate()}>
            Download update
          </button>
        )}
      </>
    );
  })();
  return (
    <section className="section">
      <div className="section-head">
        <h3>Updates</h3>
      </div>
      <label className="field col">
        <span className="field-label">Update feed address</span>
        <input
          type="text"
          value={updateFeedUrl}
          placeholder="https://example.com/meshslice/latest.json"
          onChange={(e) => setUpdateFeedUrl(e.target.value)}
        />
      </label>
      <label className="check-row">
        <input
          type="checkbox"
          checked={updateAutoCheck}
          onChange={(e) => setUpdateAutoCheck(e.target.checked)}
        />
        <span className="small">Check when MeshSlice starts</span>
      </label>
      <button
        className="btn wide"
        disabled={updateChecking || updateDownloading || !updateFeedUrl.trim()}
        onClick={() => void checkForUpdate(false)}
        title="Read the update feed and look for a newer version"
      >
        {updateChecking ? 'Checking…' : 'Check for updates'}
      </button>
      {status}
      {downloadedUpdate && !updateInstallMessage && (
        <p className="muted small update-status">
          MeshSlice {downloadedUpdate.version} is downloaded and checked.
        </p>
      )}
      {updateInstallMessage && <p className="update-status err small">{updateInstallMessage}</p>}
      <p className="muted small">
        The feed is a small JSON file (latest.json) with the version, notes and download links. A new address
        needs your OK in a MeshSlice dialog before MeshSlice uses it. Downloads are checked with SHA-256, and the
        install asks before it starts.
      </p>
    </section>
  );
}

/** Small About window: app name, version and a short description. */
function AboutDialog({ onClose }: { onClose: () => void }) {
  const [version, setVersion] = useState('');
  useEffect(() => {
    void window.api
      .appVersion()
      .then((v) => setVersion(v))
      .catch(() => {});
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal-card narrow"
        role="dialog"
        aria-label="About MeshSlice"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div className="modal-title">About MeshSlice</div>
          <button className="icon-btn" onClick={onClose} title="Close">
            ✕
          </button>
        </div>
        <div className="modal-body">
          <p className="small">
            MeshSlice <strong>{version ? `version ${version}` : 'version…'}</strong>
          </p>
          <p className="muted small">3D modeling and slicing in one desktop app.</p>
          <p className="muted small">
            Built with Electron, React, Three.js and the open-source Manifold geometry kernel.
          </p>
          <div className="print-actions">
            <button className="btn" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function LeftPanel() {
  const objects = useStore((s) => s.objects);
  const selectedId = useStore((s) => s.selectedId);
  const selectedIds = useStore((s) => s.selectedIds);
  const tool = useStore((s) => s.tool);
  const gizmoMode = useStore((s) => s.gizmoMode);
  const setGizmoMode = useStore((s) => s.setGizmoMode);
  const select = useStore((s) => s.select);
  const addShape = useStore((s) => s.addShape);
  const toggleVisible = useStore((s) => s.toggleVisible);
  const remove = useStore((s) => s.remove);
  const removeMany = useStore((s) => s.removeMany);
  const duplicate = useStore((s) => s.duplicate);
  const duplicateMany = useStore((s) => s.duplicateMany);
  const dropToBed = useStore((s) => s.dropToBed);
  const centerOnPlate = useStore((s) => s.centerOnPlate);
  const autoArrange = useStore((s) => s.autoArrange);
  const smooth = useStore((s) => s.smooth);
  const simplify = useStore((s) => s.simplify);
  const mirror = useStore((s) => s.mirror);
  const clearPaint = useStore((s) => s.clearPaint);
  const startTool = useStore((s) => s.startTool);
  const cancelTool = useStore((s) => s.cancelTool);
  const selected = useStore((s) => s.objects.find((o) => o.id === s.selectedId));
  const toggleObjectCustom = useStore((s) => s.toggleObjectCustom);
  const patchObjectSettings = useStore((s) => s.patchObjectSettings);
  const updateTransform = useStore((s) => s.updateTransform);
  const otherPlates = useStore((s) => s.otherPlates);
  const activePlateId = useStore((s) => s.activePlateId);
  const activePlateName = useStore((s) => s.activePlateName);
  const addPlate = useStore((s) => s.addPlate);
  const switchPlate = useStore((s) => s.switchPlate);
  const renamePlate = useStore((s) => s.renamePlate);
  const deletePlate = useStore((s) => s.deletePlate);
  const alignSelection = useStore((s) => s.alignSelection);
  const distributeSelection = useStore((s) => s.distributeSelection);
  const addPart = useStore((s) => s.addPart);
  const addCalibration = useStore((s) => s.addCalibration);
  const addTextObject = useStore((s) => s.addTextObject);
  const embossText = useStore((s) => s.embossText);
  const userFonts = useStore((s) => s.userFonts);
  const textFontId = useStore((s) => s.textFontId);
  const addFont = useStore((s) => s.addFont);
  const setTextFont = useStore((s) => s.setTextFont);
  const removeFont = useStore((s) => s.removeFont);
  const hollow = useStore((s) => s.hollow);
  const fillet = useStore((s) => s.fillet);
  const chamfer = useStore((s) => s.chamfer);
  const exportModelStl = useStore((s) => s.exportModelStl);
  const exportModelObj = useStore((s) => s.exportModelObj);
  const exportModel3mf = useStore((s) => s.exportModel3mf);
  const exportSelectedFiles = useStore((s) => s.exportSelectedFiles);
  const busy = useStore((s) => s.busy);
  const importFiles = useStore((s) => s.importFiles);

  const [openGroup, setOpenGroup] = useState<RailGroup | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const checkForUpdate = useStore((s) => s.checkForUpdate);
  const updateChecking = useStore((s) => s.updateChecking);
  const [op, setOp] = useState<BoolOp>('subtract');
  const [shape, setShape] = useState<ShapeKind>('box');
  const [wall, setWall] = useState(2);
  const [roundRadius, setRoundRadius] = useState(2);
  const [bevel, setBevel] = useState(2);
  const [partId, setPartId] = useState(PART_LIBRARY[0].id);
  const [calId, setCalId] = useState(CALIBRATION_TOOLS[0].id);
  const [textValue, setTextValue] = useState('Hello');
  const [textHeight, setTextHeight] = useState(10);
  const [textDepth, setTextDepth] = useState(2);

  // Escape closes an open left menu, except while a tool is active (Escape cancels the tool first).
  useEffect(() => {
    if (!openGroup) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || useStore.getState().tool) return;
      setOpenGroup(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openGroup]);

  const selectedBlocker = selected?.blocker === true;
  // Model edit tools work on exactly one selected model. A support blocker can be moved,
  // turned, resized and deleted, but not edited as a model.
  const multi = selectedIds.length > 1;
  const hasSelection = selectedIds.length === 1 && !!selectedId && !selectedBlocker;
  const toolActive = tool !== null;
  const canEdit = hasSelection && !toolActive;
  const plates = 1 + otherPlates.length;
  const modelIds = selectedIds.filter((id) => objects.some((o) => o.id === id && !o.blocker));
  const localBox = selected ? selected.manifold.boundingBox() : null;
  const localDims: Vec3 = localBox
    ? [localBox.max[0] - localBox.min[0], localBox.max[1] - localBox.min[1], localBox.max[2] - localBox.min[2]]
    : [1, 1, 1];
  const worldSize = selected ? worldDims(selected) : null;
  const partDef = PART_LIBRARY.find((p) => p.id === partId);
  const calDef = CALIBRATION_TOOLS.find((c) => c.id === calId);

  const openImport = async () => {
    const files = await window.api.openModels();
    if (files.length) void importFiles(files);
  };

  return (
    <aside className="panel left rail-panel">
      <nav className="rail" aria-label="Left panel menu">
        <button
          className="rail-btn"
          onClick={() => void openImport()}
          disabled={busy}
          title="Import an STL, OBJ, 3MF, STEP or OpenSCAD model"
        >
          <span className="rail-icon">
            <RailIcon name="import" />
          </span>
          <span className="rail-label">Import</span>
        </button>
        {RAIL_GROUPS.map((g) => (
          <button
            key={g.id}
            className={`rail-btn ${openGroup === g.id ? 'active' : ''}`}
            onClick={() => setOpenGroup(openGroup === g.id ? null : g.id)}
            title={g.title}
            aria-pressed={openGroup === g.id}
          >
            <span className="rail-icon">
              <RailIcon name={g.id} />
            </span>
            <span className="rail-label">{g.label}</span>
          </button>
        ))}
      </nav>
      {openGroup && (
        <div className="rail-flyout">
          <div className="rail-flyout-head">
            <h2>{RAIL_GROUPS.find((g) => g.id === openGroup)?.label}</h2>
            <button
              className="rail-collapse"
              onClick={() => setOpenGroup(null)}
              title="Collapse this menu"
              aria-label="Collapse this menu"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M14 6l-6 6 6 6" />
              </svg>
            </button>
          </div>
          <div className="rail-flyout-body">
      {openGroup === 'scene' && (
      <section className="section">
        <div className="section-head">
          <h3>Plates</h3>
          <span className="count">{plates}</span>
        </div>
        <label className="field">
          <span className="field-label">Current plate</span>
          <span className="field-input">
            <select
              value={activePlateId}
              onChange={(e) => switchPlate(e.target.value)}
              disabled={toolActive || busy}
              title="Switch to another plate"
            >
              <option value={activePlateId}>
                {activePlateName.trim() || 'Plate'} ({objects.length} object{objects.length === 1 ? '' : 's'})
              </option>
              {otherPlates.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name.trim() || 'Plate'} ({p.objects.length} object{p.objects.length === 1 ? '' : 's'})
                </option>
              ))}
            </select>
          </span>
        </label>
        <label className="field">
          <span className="field-label">Plate name</span>
          <span className="field-input">
            <input
              type="text"
              value={activePlateName}
              disabled={busy}
              onChange={(e) => renamePlate(e.target.value)}
              onBlur={() => {
                if (!activePlateName.trim()) renamePlate('Plate');
              }}
            />
          </span>
        </label>
        <div className="btn-row">
          <button className="btn" onClick={addPlate} disabled={toolActive || busy} title="Start a new empty plate and keep this one">
            Add plate
          </button>
          <button
            className="btn"
            onClick={() => deletePlate(activePlateId)}
            disabled={toolActive || busy || plates === 1}
            title={plates === 1 ? 'A project needs at least one plate' : 'Delete the current plate. Undo can bring it back.'}
          >
            Delete plate
          </button>
        </div>
        <p className="muted small">
          Each plate has its own objects and settings. Slice and export use the current plate only. Save keeps all plates.
        </p>
      </section>
      )}

      {openGroup === 'scene' && (
      <section className="section">
        <div className="section-head">
          <h3>Plate objects</h3>
          <span className="count">{objects.length}</span>
        </div>
        {objects.length === 0 && <p className="muted small">No models yet. Import a file or add a shape.</p>}
        <ul className="object-list">
          {objects.map((o) => (
            <li
              key={o.id}
              className={`object-row ${selectedIds.includes(o.id) ? 'selected' : ''}`}
              onClick={(e) => select(o.id, e.shiftKey || e.metaKey || e.ctrlKey)}
            >
              <span className="dot" style={{ background: o.color }} />
              <div className="object-meta">
                <div className="object-name" title={o.name}>
                  {o.name}
                </div>
                <div className="object-dims">
                  {formatDims(o.manifold)}
                  {o.paint && o.paint.length > 0 ? ` · ${o.paint.length + 1} colors` : ''}
                </div>
              </div>
              <div className="object-actions" onClick={(e) => e.stopPropagation()}>
                <button className="icon-btn" title={o.visible ? 'Hide' : 'Show'} onClick={() => toggleVisible(o.id)}>
                  {o.visible ? '◉' : '○'}
                </button>
                <button className="icon-btn" title="Duplicate" onClick={() => duplicate(o.id)}>
                  ⧉
                </button>
                <button className="icon-btn danger" title="Delete" onClick={() => remove(o.id)}>
                  ✕
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>
      )}

      {openGroup === 'transform' && !selected && (
        <p className="muted small">
          Select an object to change its position, rotation or size. Select two or more objects to align or space them.
        </p>
      )}

      {openGroup === 'transform' && selected && !multi && (
        <section className="section">
          <div className="section-head">
            <h3>Transform</h3>
          </div>
          <div className="row-label">Position (mm)</div>
          <div className="vec-row">
            {AXES.map((label, i) => (
              <NumField
                key={label}
                label={label}
                value={selected.position[i]}
                step={1}
                disabled={toolActive}
                title={`Position on ${label} in mm`}
                onChange={(v) => updateTransform(selected.id, { position: replaceAxis(selected.position, i, v) })}
              />
            ))}
          </div>
          <div className="row-label">Rotation (degrees)</div>
          <div className="vec-row">
            {AXES.map((label, i) => (
              <NumField
                key={label}
                label={label}
                value={selected.rotation[i]}
                step={5}
                disabled={toolActive}
                title={`Rotation around ${label} in degrees`}
                onChange={(v) => updateTransform(selected.id, { rotation: replaceAxis(selected.rotation, i, v) })}
              />
            ))}
          </div>
          <div className="row-label">Size (mm)</div>
          <div className="vec-row">
            {AXES.map((label, i) => (
              <NumField
                key={label}
                label={label}
                value={localDims[i] * selected.scale[i]}
                min={0.1}
                step={1}
                disabled={toolActive}
                title={`Size along the object ${label} axis in mm`}
                onChange={(v) =>
                  updateTransform(selected.id, {
                    scale: replaceAxis(selected.scale, i, Math.max(0.1, v) / localDims[i]),
                  })
                }
              />
            ))}
          </div>
          <p className="muted small">
            {worldSize ? `On plate: ${worldSize[0].toFixed(1)} × ${worldSize[1].toFixed(1)} × ${worldSize[2].toFixed(1)} mm. ` : ''}
            {selectedBlocker ? 'Support blocker.' : 'Size uses the object axes before rotation.'}
          </p>
        </section>
      )}

      {openGroup === 'transform' && multi && (
        <section className="section">
          <div className="section-head">
            <h3>Selection</h3>
            <span className="count">{selectedIds.length}</span>
          </div>
          <p className="muted small">
            Drag the gizmo to move all selected objects. In turn mode they turn around the first one.
          </p>
          <div className="btn-row">
            <button className="btn" disabled={toolActive} onClick={() => duplicateMany(selectedIds)}>
              Duplicate
            </button>
            <button className="btn" disabled={toolActive} onClick={() => removeMany(selectedIds)}>
              Delete
            </button>
          </div>
          <div className="row-label">Align centers to the first selected</div>
          <div className="btn-row">
            {AXES.map((label, i) => (
              <button
                key={label}
                className="btn"
                disabled={toolActive || modelIds.length < 2}
                title={`Align the centers of the selected models on ${label}`}
                onClick={() => alignSelection(i as 0 | 1 | 2)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="row-label">Space evenly</div>
          <div className="btn-row">
            {(['X', 'Y'] as const).map((label, i) => (
              <button
                key={label}
                className="btn"
                disabled={toolActive || modelIds.length < 3}
                title={`Space the selected models evenly on ${label} (needs 3 or more models)`}
                onClick={() => distributeSelection(i as 0 | 1)}
              >
                {label}
              </button>
            ))}
          </div>
        </section>
      )}

      {openGroup === 'add' && (
      <section className="section">
        <div className="section-head">
          <h3>Add shape</h3>
        </div>
        <div className="btn-grid">
          {SHAPES.map((k) => (
            <button key={k} className="btn" onClick={() => addShape(k)} disabled={toolActive}>
              {SHAPE_LABELS[k]}
            </button>
          ))}
        </div>
      </section>
      )}

      {openGroup === 'add' && (
      <section className="section">
        <div className="section-head">
          <h3>Part library</h3>
        </div>
        <label className="field">
          <span className="field-label">Part</span>
          <span className="field-input">
            <select value={partId} onChange={(e) => setPartId(e.target.value)} disabled={toolActive}>
              {PART_LIBRARY.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </span>
        </label>
        <p className="muted small">{partDef?.description}</p>
        <button
          className="btn wide"
          disabled={toolActive}
          onClick={() => addPart(partId)}
          title="Add the part to the current plate"
        >
          Add part
        </button>
      </section>
      )}

      {openGroup === 'add' && (
      <section className="section">
        <div className="section-head">
          <h3>Calibration</h3>
        </div>
        <label className="field">
          <span className="field-label">Test</span>
          <span className="field-input">
            <select value={calId} onChange={(e) => setCalId(e.target.value)} disabled={toolActive}>
              {CALIBRATION_TOOLS.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </span>
        </label>
        <p className="muted small">{calDef?.description}</p>
        <button
          className="btn wide"
          disabled={toolActive}
          onClick={() => addCalibration(calId)}
          title="Add the calibration test to the center of the plate"
        >
          Add test
        </button>
        <p className="muted small">Add one test per plate. Each test goes in the middle of the bed.</p>
      </section>
      )}

      {openGroup === 'add' && <OpenScadSection />}

      {openGroup === 'updates' && <UpdateSection />}

      {openGroup === 'add' && (
      <section className="section">
        <div className="section-head">
          <h3>Text</h3>
        </div>
        <label className="field col">
          <span className="field-label">Text</span>
          <input
            type="text"
            value={textValue}
            maxLength={120}
            placeholder="Hello"
            onChange={(e) => setTextValue(e.target.value)}
          />
        </label>
        <NumField label="Height (mm)" value={textHeight} min={2} max={100} step={1} onChange={setTextHeight} />
        <NumField label="Depth (mm)" value={textDepth} min={0.2} max={50} step={0.5} onChange={setTextDepth} />
        <label className="field">
          <span className="field-label">Font</span>
          <span className="field-input">
            <select value={textFontId} onChange={(e) => setTextFont(e.target.value)} disabled={toolActive}>
              <option value="block">Block (built-in)</option>
              {userFonts.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </span>
        </label>
        <div className="btn-row">
          <button
            className="btn"
            disabled={toolActive}
            onClick={() => void addFont()}
            title="Add a TTF, OTF or WOFF font file"
          >
            Add font…
          </button>
          {textFontId !== 'block' && (
            <button
              className="btn danger"
              disabled={toolActive}
              onClick={() => void removeFont(textFontId)}
              title="Remove this font from the list"
            >
              Remove font
            </button>
          )}
        </div>
        <div className="btn-row">
          <button
            className="btn"
            disabled={toolActive}
            onClick={() => void addTextObject(textValue, textHeight, textDepth, textFontId)}
            title="Add the text as a new object on the plate"
          >
            Add as object
          </button>
          <button
            className="btn"
            disabled={!canEdit}
            onClick={() => selectedId && void embossText(selectedId, textValue, textHeight, textDepth, textFontId)}
            title="Raise the text on the top of the selected model"
          >
            Emboss on top
          </button>
        </div>
        <p className="muted small">
          The built-in block font has A–Z, 0–9 and common symbols. Added fonts (TTF, OTF or WOFF; not TTC or WOFF2) print in
          their own style, with upper and lower case. Height is the height of a capital letter. Emboss puts the text on the top of
          the selected model.
        </p>
      </section>
      )}

      {openGroup === 'edit' && (
      <section className="section">
        <div className="section-head">
          <h3>Edit model</h3>
        </div>
        {!hasSelection && <p className="muted small">Select an object to edit it.</p>}
        <div className="btn-grid">
          <button className="btn" disabled={!canEdit} onClick={() => selectedId && smooth(selectedId)} title="Soften the surface">
            Smooth
          </button>
          <button className="btn" disabled={!canEdit} onClick={() => selectedId && simplify(selectedId)} title="Reduce triangle count">
            Simplify
          </button>
          <button className="btn" disabled={!canEdit} onClick={() => selectedId && dropToBed(selectedId)}>
            Drop to bed
          </button>
          <button className="btn" disabled={!canEdit} onClick={() => selectedId && centerOnPlate(selectedId)}>
            Center
          </button>
        </div>
        {selectedIds.length > 0 && !toolActive && (
          <>
            <div className="row-label">Gizmo</div>
            <div className="seg compact">
              <button className={`seg-btn ${gizmoMode === 'translate' ? 'active' : ''}`} onClick={() => setGizmoMode('translate')}>
                Move
              </button>
              <button className={`seg-btn ${gizmoMode === 'rotate' ? 'active' : ''}`} onClick={() => setGizmoMode('rotate')}>
                Turn
              </button>
              <button className={`seg-btn ${gizmoMode === 'scale' ? 'active' : ''}`} onClick={() => setGizmoMode('scale')}>
                Size
              </button>
            </div>
          </>
        )}
        <div className="row-label">Mirror</div>
        <div className="btn-row">
          {(['X', 'Y', 'Z'] as const).map((label, i) => (
            <button
              key={label}
              className="btn"
              disabled={!canEdit}
              onClick={() => selectedId && mirror(selectedId, i as 0 | 1 | 2)}
            >
              {label}
            </button>
          ))}
          <button className="btn" disabled={objects.length < 2 || toolActive} onClick={autoArrange} title="Lay objects out on the plate">
            Auto-arrange
          </button>
        </div>

        <OpRow
          label="Hollow (wall thickness, mm)"
          title="Wall thickness in mm"
          button="Hollow"
          tip="Remove the inside and keep a wall of this thickness"
          value={wall}
          min={0.4}
          disabled={!canEdit}
          onChange={setWall}
          onRun={() => selectedId && hollow(selectedId, wall)}
        />
        <OpRow
          label="Round edges (radius, mm)"
          title="Radius in mm"
          button="Round"
          tip="Round the sharp outer edges"
          value={roundRadius}
          min={0.2}
          disabled={!canEdit}
          onChange={setRoundRadius}
          onRun={() => selectedId && fillet(selectedId, roundRadius)}
        />
        <OpRow
          label="Chamfer edges (size, mm)"
          title="Chamfer size in mm"
          button="Chamfer"
          tip="Cut the sharp outer edges at 45 degrees"
          value={bevel}
          min={0.2}
          disabled={!canEdit}
          onChange={setBevel}
          onRun={() => selectedId && chamfer(selectedId, bevel)}
        />
        <p className="muted small">
          Hollow, round and chamfer work on one model. Round and chamfer change the outer edges.
        </p>
      </section>
      )}

      {openGroup === 'tools' && (
      <section className="section">
        <div className="section-head">
          <h3>Tools</h3>
        </div>
        <div className="btn-grid">
          <button
            className="btn"
            disabled={toolActive || objects.length === 0}
            onClick={() => startTool({ kind: 'layflat' })}
            title="Click a face on a model to set that face on the bed"
          >
            Lay flat
          </button>
          <button
            className="btn"
            disabled={toolActive}
            onClick={() => startTool({ kind: 'measure' })}
            title="Click two points to measure the distance between them"
          >
            Measure
          </button>
          <button
            className="btn"
            disabled={toolActive}
            onClick={() => startTool({ kind: 'sketch' })}
            title="Click corners on the bed, then extrude a solid"
          >
            Sketch &amp; extrude
          </button>
          <button
            className="btn"
            disabled={toolActive || !objects.some((o) => !o.blocker && o.visible)}
            onClick={() => startTool({ kind: 'paint', erase: false })}
            title="Click or drag on a model to paint it"
          >
            Paint
          </button>
          <button
            className="btn"
            disabled={toolActive || !objects.some((o) => !o.blocker && o.visible)}
            onClick={() => startTool({ kind: 'direct' })}
            title="Click a face to extrude it, or an edge to chamfer or round it"
          >
            Face &amp; edge
          </button>
        </div>
        <button
          className="btn wide subtle"
          disabled={!canEdit || !selected?.paint?.length}
          onClick={() => selectedId && clearPaint(selectedId)}
          title="Remove all paint from the selected model"
        >
          Clear paint
        </button>
        <p className="muted small">
          Lay flat: click a face on a model. Measure: click two points on a model or the bed. Sketch: click corners on the bed, then extrude. Paint: click or drag on a model. A click colors the whole flat face. Pick the color and Erase in the bar above the plate. Face & edge: click a face to extrude it, or an edge to chamfer or round it. A curved rim or linked edge picks the whole edge chain.
        </p>
      </section>
      )}

      {openGroup === 'edit' && <FeatureSection />}

      {openGroup === 'export' && (
      <section className="section">
        <div className="section-head">
          <h3>Export</h3>
        </div>
        <div className="btn-grid">
          {[
            { label: 'STL', run: exportModelStl, title: 'Export the selected models to one STL file, or all models when nothing is selected' },
            { label: '3MF', run: exportModel3mf, title: 'Export the selected models to one 3MF file with their settings' },
            { label: 'OBJ', run: exportModelObj, title: 'Export the selected models to one OBJ file' },
          ].map((x) => (
            <button key={x.label} className="btn" disabled={busy || objects.length === 0} onClick={() => x.run()} title={x.title}>
              {x.label}
            </button>
          ))}
        </div>
        <button
          className="btn wide"
          disabled={busy || modelIds.length === 0}
          onClick={() => exportSelectedFiles()}
          title="Save each selected model as its own STL file in a folder you pick"
        >
          Export selected as files
        </button>
        <p className="muted small">
          STL, 3MF and OBJ take the selected models, or all models when nothing is selected. 3MF keeps object names and settings.
        </p>
      </section>
      )}

      {openGroup === 'edit' && (
      <section className="section">
        <div className="section-head">
          <h3>Cut</h3>
        </div>
        <button
          className="btn wide"
          disabled={!canEdit}
          onClick={() => startTool({ kind: 'cut' })}
          title="Split the selected object in two with a plane"
        >
          Plane cut
        </button>
        {toolActive && (
          <button className="btn wide subtle" onClick={cancelTool}>
            Cancel active tool
          </button>
        )}
      </section>
      )}

      {openGroup === 'edit' && (
      <section className="section">
        <div className="section-head">
          <h3>Combine shapes</h3>
        </div>
        <div className="seg">
          {OPS.map((o) => (
            <button
              key={o.id}
              className={`seg-btn ${op === o.id ? 'active' : ''}`}
              onClick={() => setOp(o.id)}
              disabled={toolActive}
            >
              {o.label}
            </button>
          ))}
        </div>
        <div className="row-label">Shape</div>
        <div className="seg">
          {SHAPES.map((k) => (
            <button
              key={k}
              className={`seg-btn ${shape === k ? 'active' : ''}`}
              onClick={() => setShape(k)}
              disabled={toolActive}
            >
              {SHAPE_LABELS[k]}
            </button>
          ))}
        </div>
        <button
          className="btn primary wide"
          disabled={!canEdit}
          onClick={() => startTool({ kind: 'boolean', shape, op })}
        >
          Place {SHAPE_LABELS[shape].toLowerCase()} on model
        </button>
      </section>
      )}

      {openGroup === 'edit' && (
      <section className="section">
        <div className="section-head">
          <h3>Support blocker</h3>
        </div>
        <button
          className="btn wide"
          disabled={!canEdit}
          onClick={() => startTool({ kind: 'blocker' })}
          title="Add a box that stops support where it sits"
        >
          Place support blocker
        </button>
        <p className="muted small">
          A blocker box stops support inside it. Move, turn or resize it after you add it. Works with all engines.
        </p>
      </section>
      )}

      {openGroup === 'edit' && selected && hasSelection && (
        <section className="section">
          <div className="section-head">
            <h3>Object settings</h3>
          </div>
          <label className="field check">
            <span className="field-label">Custom for this object</span>
            <input
              type="checkbox"
              checked={!!selected.settings}
              onChange={(e) => toggleObjectCustom(selected.id, e.target.checked)}
            />
          </label>
          {selected.settings ? (
            <>
              <NumField
                label="Wall loops"
                value={selected.settings.perimeters}
                min={0}
                max={12}
                onChange={(v) => patchObjectSettings(selected.id, { perimeters: Math.round(v) })}
              />
              <NumField
                label="Top layers"
                value={selected.settings.topLayers}
                min={0}
                max={30}
                onChange={(v) => patchObjectSettings(selected.id, { topLayers: Math.round(v) })}
              />
              <NumField
                label="Bottom layers"
                value={selected.settings.bottomLayers}
                min={0}
                max={30}
                onChange={(v) => patchObjectSettings(selected.id, { bottomLayers: Math.round(v) })}
              />
              <NumField
                label="Infill density"
                value={selected.settings.infillDensity}
                min={0}
                max={100}
                step={5}
                onChange={(v) => patchObjectSettings(selected.id, { infillDensity: v })}
              />
              <label className="field">
                <span className="field-label">Infill pattern</span>
                <span className="field-input">
                  <select
                    value={selected.settings.infillPattern}
                    onChange={(e) =>
                      patchObjectSettings(selected.id, { infillPattern: e.target.value as InfillPattern })
                    }
                  >
                    <option value="grid">Grid</option>
                    <option value="lines">Lines</option>
                    <option value="concentric">Concentric</option>
                  </select>
                </span>
              </label>
              <p className="muted small">These settings apply to this object with all engines.</p>
            </>
          ) : (
            <p className="muted small">
              This object uses the plate settings. Turn this on to give it its own walls, solid layers and infill.
            </p>
          )}
        </section>
      )}

      {openGroup === 'help' && (
        <section className="section">
          <div className="section-head">
            <h3>Help</h3>
          </div>
          <button
            className="btn wide"
            onClick={() => setAboutOpen(true)}
            title="Show the MeshSlice version and information"
          >
            About MeshSlice
          </button>
          <button
            className="btn wide"
            disabled={updateChecking}
            onClick={() => {
              setOpenGroup('updates');
              void checkForUpdate(false);
            }}
            title="Open the Updates menu and look for a newer version"
          >
            {updateChecking ? 'Checking…' : 'Check for updates'}
          </button>
          <p className="muted small">
            About MeshSlice shows the app version. Check for updates opens the Updates menu and looks for a newer
            version.
          </p>
        </section>
      )}
          </div>
        </div>
      )}
      {aboutOpen && <AboutDialog onClose={() => setAboutOpen(false)} />}
    </aside>
  );
}
