import { useEffect, useState } from 'react';
import { formatDims, SHAPE_LABELS, useStore, type BoolOp, type PatternOptions, type ShapeKind, type Tool } from '../store';
import { PART_LIBRARY } from '../../core/parts';
import { CALIBRATION_TOOLS } from '../../core/calibration';
import { SVG_DEFAULT_DEPTH, SVG_DEFAULT_WIDTH } from '../../core/svg';
import { PAINT_SWATCHES, measureText } from '../tool-options';
import { ToolIcon, type ToolIconName } from '../tool-icons';
import { SCULPT_BRUSHES, type SculptBrush } from '../../core/sculpt';
import type { InfillPattern } from '../../core/types';

type ModelAction = 'hollow' | 'round' | 'chamfer' | 'combine' | 'pattern';

/** Icon tiles in the Edit model grid that open a small settings box below the grid. */
const MODEL_ACTIONS: { id: ModelAction; label: string; title: string; icon: ToolIconName }[] = [
  { id: 'hollow', label: 'Hollow', title: 'Remove the inside, keep a wall and add drain holes', icon: 'hollow' },
  { id: 'round', label: 'Round', title: 'Round the sharp outer edges', icon: 'round' },
  { id: 'chamfer', label: 'Chamfer', title: 'Cut the sharp outer edges at 45 degrees', icon: 'chamfer' },
  { id: 'combine', label: 'Combine', title: 'Combine the model with a shape or a second model on the plate', icon: 'combine' },
  { id: 'pattern', label: 'Pattern', title: 'Add copies of the model in a row or a ring around the plate middle', icon: 'pattern' },
];

type ToolKind = 'layflat' | 'measure' | 'sketch' | 'paint' | 'direct' | 'sculpt';

/** Icon tiles in the Tools section: one for each tool. Click a tool to turn it on; click it again to stop it. */
const RAIL_TOOLS: { id: ToolKind; label: string; title: string; icon: ToolIconName; needsModel: boolean; tool: NonNullable<Tool> }[] = [
  { id: 'layflat', label: 'Lay flat', title: 'Click a face on a model to set that face on the bed', icon: 'layflat', needsModel: true, tool: { kind: 'layflat' } },
  { id: 'measure', label: 'Measure', title: 'Click two points to measure the distance between them', icon: 'measure', needsModel: false, tool: { kind: 'measure' } },
  { id: 'sketch', label: 'Sketch & extrude', title: 'Click corners on the bed, then extrude a solid', icon: 'sketch', needsModel: false, tool: { kind: 'sketch' } },
  { id: 'paint', label: 'Paint', title: 'Click or drag on a model to paint it', icon: 'paint', needsModel: true, tool: { kind: 'paint', erase: false } },
  { id: 'direct', label: 'Face & edge', title: 'Click a face to extrude it, or an edge to chamfer or round it', icon: 'direct', needsModel: true, tool: { kind: 'direct' } },
  { id: 'sculpt', label: 'Sculpt', title: 'Voxel remesh the model, then drag on it with a brush', icon: 'smooth', needsModel: true, tool: { kind: 'sculpt' } },
];

/** One icon tile of the Edit menu: click to run the action or open its settings. */
function ActionTile(props: {
  icon: ToolIconName;
  label: string;
  title: string;
  disabled?: boolean;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`tool-tile ${props.active ? 'active' : ''}`}
      aria-pressed={props.active === undefined ? undefined : props.active}
      disabled={props.disabled}
      onClick={props.onClick}
      title={props.title}
    >
      <span className="tool-tile-icon">
        <ToolIcon name={props.icon} />
      </span>
      <span className="tool-tile-label">{props.label}</span>
    </button>
  );
}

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

type MenuGroupId = 'scene' | 'add' | 'edit';
type MenuItemId =
  | 'plates'
  | 'objects'
  | 'shape'
  | 'parts'
  | 'calibration'
  | 'openscad'
  | 'text'
  | 'svg'
  | 'selection'
  | 'tools'
  | 'edit-model'
  | 'features'
  | 'object-settings'
  | 'height-ranges';

/** Group tiles of the left menu, like the settings tiles on the right: one group opens at a time. */
const MENU_GROUPS: { id: MenuGroupId; label: string; title: string; items: { id: MenuItemId; label: string; title: string }[] }[] = [
  {
    id: 'scene',
    label: 'Scene',
    title: 'Plates and objects',
    items: [
      { id: 'plates', label: 'Plates', title: 'Plates of the project' },
      { id: 'objects', label: 'Objects', title: 'Objects on the current plate' },
    ],
  },
  {
    id: 'add',
    label: 'Add',
    title: 'Add shapes, parts, tests and text',
    items: [
      { id: 'shape', label: 'Shape', title: 'Add a box, cylinder, sphere or cone' },
      { id: 'parts', label: 'Parts', title: 'Add a part from the part library' },
      { id: 'calibration', label: 'Calibration', title: 'Add a calibration test print' },
      { id: 'openscad', label: 'OpenSCAD', title: 'Render a .scad file' },
      { id: 'text', label: 'Text', title: 'Add or emboss text' },
      { id: 'svg', label: 'SVG logo', title: 'Import an SVG logo and extrude it into a solid' },
    ],
  },
  {
    id: 'edit',
    label: 'Edit',
    title: 'Select, edit and change objects',
    items: [
      { id: 'selection', label: 'Selection', title: 'Duplicate, delete, align and space objects' },
      { id: 'tools', label: 'Tools', title: 'Lay flat, measure, sketch, paint and face & edge' },
      { id: 'edit-model', label: 'Edit model', title: 'Smooth, simplify, drop to bed, center, mirror and more' },
    ],
  },
];

/** Simple icons for the three left menu group tiles. */
function MenuGroupIcon({ id }: { id: MenuGroupId }) {
  if (id === 'scene') {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z" />
        <path d="M12 12l8-4.5" />
        <path d="M12 12v9" />
        <path d="M12 12L4 7.5" />
      </svg>
    );
  }
  if (id === 'add') {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="4" y="4" width="16" height="16" rx="3" />
        <path d="M12 8v8" />
        <path d="M8 12h8" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 7h10" />
      <circle cx="17" cy="7" r="2.5" />
      <path d="M20 17H10" />
      <circle cx="7" cy="17" r="2.5" />
    </svg>
  );
}

export function LeftPanel({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const objects = useStore((s) => s.objects);
  const selectedId = useStore((s) => s.selectedId);
  const selectedIds = useStore((s) => s.selectedIds);
  const tool = useStore((s) => s.tool);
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
  const paintColor = useStore((s) => s.paintColor);
  const setPaintColor = useStore((s) => s.setPaintColor);
  const paintErase = useStore((s) => s.paintErase);
  const setPaintErase = useStore((s) => s.setPaintErase);
  const paintSupport = useStore((s) => s.paintSupport);
  const setPaintSupport = useStore((s) => s.setPaintSupport);
  const sketchHeight = useStore((s) => s.sketchHeight);
  const setSketchHeight = useStore((s) => s.setSketchHeight);
  const directDist = useStore((s) => s.directDist);
  const setDirectDist = useStore((s) => s.setDirectDist);
  const directSize = useStore((s) => s.directSize);
  const setDirectSize = useStore((s) => s.setDirectSize);
  const directSegments = useStore((s) => s.directSegments);
  const setDirectSegments = useStore((s) => s.setDirectSegments);
  const directAngle = useStore((s) => s.directAngle);
  const setDirectAngle = useStore((s) => s.setDirectAngle);
  const pattern = useStore((s) => s.pattern);
  const splitParts = useStore((s) => s.splitParts);
  const measurePoints = useStore((s) => s.measurePoints);
  const selected = useStore((s) => s.objects.find((o) => o.id === s.selectedId));
  const toggleObjectCustom = useStore((s) => s.toggleObjectCustom);
  const patchObjectSettings = useStore((s) => s.patchObjectSettings);
  const addHeightRange = useStore((s) => s.addHeightRange);
  const patchHeightRange = useStore((s) => s.patchHeightRange);
  const removeHeightRange = useStore((s) => s.removeHeightRange);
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
  const importSvg = useStore((s) => s.importSvg);
  const [svgWidth, setSvgWidth] = useState(SVG_DEFAULT_WIDTH);
  const [svgDepth, setSvgDepth] = useState(SVG_DEFAULT_DEPTH);
  const embossText = useStore((s) => s.embossText);
  const userFonts = useStore((s) => s.userFonts);
  const textFontId = useStore((s) => s.textFontId);
  const addFont = useStore((s) => s.addFont);
  const setTextFont = useStore((s) => s.setTextFont);
  const removeFont = useStore((s) => s.removeFont);
  const hollow = useStore((s) => s.hollow);
  const fillet = useStore((s) => s.fillet);
  const chamfer = useStore((s) => s.chamfer);
  const busy = useStore((s) => s.busy);

  // Group tiles (Scene, Add, Edit) open and close like the settings tiles; one group and one item show at a time.
  const [openGroup, setOpenGroup] = useState<MenuGroupId | null>('scene');
  const [openItem, setOpenItem] = useState<MenuItemId | null>('plates');
  const pickSvg = async () => {
    try {
      const files = await window.api.openSvg();
      if (files.length) void importSvg(files[0], svgWidth, svgDepth);
    } catch (err) {
      useStore.setState({
        notice: { kind: 'error', text: err instanceof Error ? err.message : 'Could not open the SVG file dialog.' },
      });
    }
  };
  const chooseGroup = (g: MenuGroupId) => {
    if (openGroup === g) {
      setOpenGroup(null);
      setOpenItem(null);
    } else {
      setOpenGroup(g);
      setOpenItem(MENU_GROUPS.find((x) => x.id === g)?.items[0].id ?? null);
    }
  };
  const [modelAction, setModelAction] = useState<ModelAction | null>(null);
  const [op, setOp] = useState<BoolOp>('subtract');
  const [shape, setShape] = useState<ShapeKind>('box');
  const [operandMode, setOperandMode] = useState<'shape' | 'object'>('shape');
  const [operandId, setOperandId] = useState('');
  const [patternMode, setPatternMode] = useState<PatternOptions['mode']>('linear');
  const [patternCount, setPatternCount] = useState(3);
  const [patternDx, setPatternDx] = useState(40);
  const [patternDy, setPatternDy] = useState(0);
  const [patternDz, setPatternDz] = useState(0);
  const [patternAngle, setPatternAngle] = useState(120);
  const [patternCx, setPatternCx] = useState<number | null>(null);
  const [patternCy, setPatternCy] = useState<number | null>(null);
  const patternBedX = useStore((s) => s.settings.bedX);
  const patternBedY = useStore((s) => s.settings.bedY);
  const [wall, setWall] = useState(2);
  const [drainDia, setDrainDia] = useState(0);
  const [drainCount, setDrainCount] = useState(2);
  const [roundRadius, setRoundRadius] = useState(2);
  const [bevel, setBevel] = useState(2);
  const [partId, setPartId] = useState(PART_LIBRARY[0].id);
  const [calId, setCalId] = useState(CALIBRATION_TOOLS[0].id);
  const [textValue, setTextValue] = useState('Hello');
  const [textHeight, setTextHeight] = useState(10);
  const [textDepth, setTextDepth] = useState(2);

  // The tool that runs now, when it is one of the tools in the Tools section.
  const activeToolKind: ToolKind | null =
    tool?.kind === 'layflat' || tool?.kind === 'measure' || tool?.kind === 'sketch' || tool?.kind === 'paint' || tool?.kind === 'direct' || tool?.kind === 'sculpt'
      ? tool.kind
      : null;
  const sculptBrush = useStore((s) => s.sculptBrush);
  const setSculptBrush = useStore((s) => s.setSculptBrush);
  const sculptRadius = useStore((s) => s.sculptRadius);
  const setSculptRadius = useStore((s) => s.setSculptRadius);
  const sculptStrength = useStore((s) => s.sculptStrength);
  const setSculptStrength = useStore((s) => s.setSculptStrength);
  const sculptVoxel = useStore((s) => s.sculptVoxel);
  const setSculptVoxel = useStore((s) => s.setSculptVoxel);
  const remeshSculpt = useStore((s) => s.remeshSculpt);
  const toolDef = activeToolKind ? RAIL_TOOLS.find((t) => t.id === activeToolKind) ?? null : null;
  const hasVisibleModel = objects.some((o) => !o.blocker && o.visible);
  // Second model for the Combine tool: another visible model on the plate.
  const combineChoices = objects.filter((o) => !o.blocker && o.visible && o.id !== selectedId);
  const combineOperand = combineChoices.find((o) => o.id === operandId) ?? combineChoices[0] ?? null;
  // One click turns a tool on at once. A click on the same tool again stops it; another tool takes its place.
  const pickRailTool = (t: (typeof RAIL_TOOLS)[number]) => {
    if (activeToolKind === t.id) cancelTool();
    else if (!t.needsModel || hasVisibleModel) {
      setModelAction(null);
      startTool(t.tool.kind === 'paint' ? { kind: 'paint', erase: paintErase, support: paintSupport } : t.tool);
    }
  };
  const measureHelp = measureText(measurePoints, 'Click two points on a model or on the bed to measure the distance.');
  const selectedBlocker = selected?.blocker === true;
  // Model edit tools work on exactly one selected model. A support blocker can be moved,
  // turned, resized and deleted, but not edited as a model.
  const multi = selectedIds.length > 1;
  const hasSelection = selectedIds.length === 1 && !!selectedId && !selectedBlocker;
  const toolActive = tool !== null;
  const canEdit = hasSelection && !toolActive;
  // The open Edit model settings box belongs to the selected model: close it when the selection changes or editing stops.
  useEffect(() => {
    setModelAction(null);
  }, [selectedId, selectedIds.length, canEdit]);
  // Amount settings for the Hollow, Round and Chamfer tiles: one settings box for all three.
  const amountAction =
    modelAction === 'round'
      ? { label: 'Round', field: 'Radius (mm)', title: 'Radius in mm', value: roundRadius, min: 0.2, tip: 'Round the sharp outer edges', onChange: setRoundRadius, run: (id: string, v: number) => fillet(id, v) }
      : modelAction === 'chamfer'
        ? { label: 'Chamfer', field: 'Size (mm)', title: 'Chamfer size in mm', value: bevel, min: 0.2, tip: 'Cut the sharp outer edges at 45 degrees', onChange: setBevel, run: (id: string, v: number) => chamfer(id, v) }
        : null;
  const plates = 1 + otherPlates.length;
  const modelIds = selectedIds.filter((id) => objects.some((o) => o.id === id && !o.blocker));
  const partDef = PART_LIBRARY.find((p) => p.id === partId);
  const calDef = CALIBRATION_TOOLS.find((c) => c.id === calId);
  // Sub-buttons of the open group. Object settings, height ranges and features show only when a model is selected.
  const groupItems = MENU_GROUPS.find((g) => g.id === openGroup)?.items ?? [];
  const subItems: { id: MenuItemId; label: string; title: string }[] = [
    ...groupItems,
    ...(openGroup === 'edit' && selected && hasSelection
      ? [
          ...((selected.features?.length ?? 0) > 0
            ? [{ id: 'features' as const, label: 'Features', title: 'Steps of the selected model' }]
            : []),
          { id: 'object-settings' as const, label: 'Object settings', title: "Walls, solid layers and infill for this object" },
          { id: 'height-ranges' as const, label: 'Height ranges', title: 'Height range modifiers for this object' },
        ]
      : []),
  ];

  return (
    <aside className={`panel left menu-panel ${collapsed ? 'collapsed' : ''}`}>
      <button
        className="menu-collapse"
        onClick={onToggle}
        title={collapsed ? 'Open the menu' : 'Collapse the menu'}
        aria-label={collapsed ? 'Open the menu' : 'Collapse the menu'}
        aria-expanded={!collapsed}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={collapsed ? 'M10 6l6 6-6 6' : 'M14 6l-6 6 6 6'} />
        </svg>
      </button>
      <div className="menu-head">
        <h2>Menu</h2>
      </div>
      <div className="menu-body">
      <div className="tool-grid menu-group-grid" role="group" aria-label="Menu groups">
        {MENU_GROUPS.map((g) => (
          <button
            key={g.id}
            type="button"
            className={`tool-tile ${openGroup === g.id ? 'active' : ''}`}
            aria-pressed={openGroup === g.id}
            title={`${g.title}: open or close these items`}
            onClick={() => chooseGroup(g.id)}
          >
            <span className="tool-tile-icon">
              <MenuGroupIcon id={g.id} />
            </span>
            <span className="tool-tile-label">{g.label}</span>
          </button>
        ))}
      </div>
      {openGroup && (
        <div className="menu-sub-row" role="group" aria-label={`${openGroup} items`}>
          {subItems.map((it) => (
            <button
              key={it.id}
              type="button"
              className={`menu-sub-btn ${openItem === it.id ? 'active' : ''}`}
              aria-pressed={openItem === it.id}
              title={it.title}
              onClick={() => setOpenItem(it.id)}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
      {openGroup === null && (
        <p className="muted small right-group-hint">Click a tile to open its items. Click the same tile again to close them.</p>
      )}
      {openItem === 'plates' && (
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

      {openItem === 'objects' && (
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

      {openItem === 'shape' && (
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

      {openItem === 'parts' && (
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

      {openItem === 'calibration' && (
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

      {openItem === 'openscad' && <OpenScadSection />}

      {openItem === 'text' && (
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

      {openItem === 'svg' && (
      <section className="section">
        <div className="section-head">
          <h3>SVG logo</h3>
        </div>
        <NumField
          label="Width (mm)"
          value={svgWidth}
          min={1}
          max={1000}
          step={1}
          title="Width of the logo on the plate in mm. The height keeps the shape of the logo."
          onChange={setSvgWidth}
        />
        <NumField
          label="Thickness (mm)"
          value={svgDepth}
          min={0.2}
          max={100}
          step={0.5}
          title="Extrusion thickness of the solid in mm"
          onChange={setSvgDepth}
        />
        <button
          type="button"
          className="btn wide"
          disabled={busy}
          onClick={() => void pickSvg()}
          title="Pick an SVG logo file and extrude it into a solid"
        >
          Import SVG…
        </button>
        <p className="muted small">
          Pick a vector logo file (.svg). Its filled shapes become one solid. Holes in the logo stay open. Lines (strokes),
          text and pictures in the file are not extruded. Import in the Shape section also reads .svg files, 50 mm wide and
          3 mm thick.
        </p>
      </section>
      )}

      {openItem === 'selection' && (
      <section className="section">
        <div className="section-head">
          <h3>Selection</h3>
        </div>
        {!multi && (
          <p className="muted small">
            Select two or more objects on the plate to duplicate, delete, align or space them. Use the Move, Rotate and Scale buttons in the top left corner of the view to move, turn or resize a model.
          </p>
        )}
        {multi && (
          <>
            <div className="row-label">Selection ({selectedIds.length})</div>
            <p className="muted small">
              Drag the gizmo to move all selected objects. In Rotate mode they turn around the first one.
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
          </>
        )}
      </section>
      )}

      {openItem === 'tools' && (
      <section className="section">
        <div className="section-head">
          <h3>Tools</h3>
        </div>
        <div className="tool-grid">
          {RAIL_TOOLS.map((t) => {
            const isActive = activeToolKind === t.id;
            const blocked = !isActive && t.needsModel && !hasVisibleModel;
            return (
              <button
                key={t.id}
                type="button"
                className={`tool-tile ${isActive ? 'active' : ''}`}
                aria-pressed={isActive}
                aria-controls={isActive ? 'tool-settings' : undefined}
                aria-label={isActive ? `${t.label} (tool is on)` : undefined}
                disabled={blocked}
                onClick={() => pickRailTool(t)}
                title={
                  isActive
                    ? `${t.label} is on. Click again to stop it.`
                    : blocked
                      ? 'Add or show a model on the plate first.'
                      : t.title
                }
              >
                <span className="tool-tile-icon">
                  <ToolIcon name={t.icon} />
                </span>
                <span className="tool-tile-label">{t.label}</span>
              </button>
            );
          })}
        </div>
        {!hasVisibleModel && !toolDef && (
          <p className="muted small">Add or show a model on the plate first. Lay flat, Paint and Face &amp; edge need a model.</p>
        )}
        {!toolDef && <p className="muted small">Click a tool to turn it on. Click the same tool again, or pick another tool, to stop it.</p>}
        {toolDef && (
          <div className="tool-settings" id="tool-settings" role="region" aria-label={`${toolDef.label} settings`}>
            <div className="tool-settings-head">
              <span className="tool-settings-title">{toolDef.label}</span>
              <span className="tool-running">On</span>
            </div>
            {activeToolKind === 'layflat' && (
              <p className="muted small tool-help">
                Click a face on a model to lay it flat on the bed. The clicked face goes down.
              </p>
            )}
            {activeToolKind === 'measure' && <p className="muted small tool-help">{measureHelp}</p>}
            {activeToolKind === 'sketch' && (
              <>
                <NumField
                  label="Height (mm)"
                  value={sketchHeight}
                  min={0.2}
                  max={1000}
                  step={1}
                  title="Height of the extruded sketch in mm"
                  onChange={setSketchHeight}
                />
                <p className="muted small tool-help">
                  Click corners on the bed to draw the outline, then click Extrude in the bar at the bottom of the view. The bar also has Undo point.
                </p>
              </>
            )}
            {activeToolKind === 'paint' && (
              <>
                <div className="row-label">Color</div>
                <div className="swatches tool-swatches">
                  {PAINT_SWATCHES.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={`swatch ${!paintSupport && !paintErase && paintColor === c ? 'active' : ''}`}
                      style={{ background: c }}
                      title={c}
                      onClick={() => {
                        setPaintColor(c);
                        setPaintErase(false);
                        setPaintSupport(null);
                      }}
                    />
                  ))}
                </div>
                <label className="field">
                  <span className="field-label">Custom color</span>
                  <input
                    type="color"
                    value={paintColor}
                    title="Paint color"
                    onChange={(e) => {
                      setPaintColor(e.target.value);
                      setPaintSupport(null);
                    }}
                  />
                </label>
                <div className="seg compact tool-seg">
                  <button
                    type="button"
                    className={`seg-btn ${!paintSupport && !paintErase ? 'active' : ''}`}
                    onClick={() => {
                      setPaintSupport(null);
                      setPaintErase(false);
                    }}
                  >
                    Paint
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${!paintSupport && paintErase ? 'active' : ''}`}
                    onClick={() => {
                      setPaintSupport(null);
                      setPaintErase(true);
                    }}
                  >
                    Erase
                  </button>
                </div>
                <div className="row-label">Support paint</div>
                <div className="seg compact tool-seg">
                  <button
                    type="button"
                    className={`seg-btn ${paintSupport === 'enforce' ? 'active' : ''}`}
                    onClick={() => setPaintSupport(paintSupport === 'enforce' ? null : 'enforce')}
                    title="Force support under the painted faces, even where the overhang angle needs none"
                  >
                    Enforce
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${paintSupport === 'block' ? 'active' : ''}`}
                    onClick={() => setPaintSupport(paintSupport === 'block' ? null : 'block')}
                    title="Stop support under the painted faces"
                  >
                    Block
                  </button>
                </div>
                <p className="muted small">
                  Enforce paints areas orange and adds supports under them. Block paints areas blue and stops supports
                  under them. Click the active button again to go back to color paint.
                </p>
                <button
                  type="button"
                  className="btn wide subtle"
                  disabled={!hasSelection || (!selected?.paint?.length && !selected?.supportPaint?.length)}
                  onClick={() => selectedId && clearPaint(selectedId)}
                  title="Remove all color paint and support paint from the selected model"
                >
                  Clear paint
                </button>
                <p className="muted small tool-help">
                  {paintSupport === 'enforce'
                    ? 'Click or drag on a model to force support under the painted faces. A click marks the whole flat face.'
                    : paintSupport === 'block'
                      ? 'Click or drag on a model to block support under the painted faces. A click marks the whole flat face.'
                      : paintErase
                        ? 'Click or drag on a model to remove the paint. A click clears the whole flat face.'
                        : 'Click or drag on a model to paint it with this color. A click colors the whole flat face.'}
                </p>
              </>
            )}
            {activeToolKind === 'direct' && (
              <>
                <NumField
                  label="Extrude distance (mm)"
                  value={directDist}
                  step={1}
                  title="Distance to push or pull a face along its normal. Positive goes out, negative goes in."
                  onChange={setDirectDist}
                />
                <NumField
                  label="Edge size (mm)"
                  value={directSize}
                  min={0.2}
                  step={0.5}
                  title="Chamfer size or round radius for a picked edge in mm"
                  onChange={setDirectSize}
                />
                <NumField
                  label="Segments (round)"
                  value={directSegments}
                  min={1}
                  max={32}
                  step={1}
                  title="Flat facets in the round arc. 1 is one flat bevel; more segments make a smoother round."
                  onChange={setDirectSegments}
                />
                <NumField
                  label="Angle limit (°)"
                  value={directAngle}
                  min={5}
                  max={85}
                  step={1}
                  title="Edges whose faces meet at a sharper angle than this count as sharp edges. A lower value picks more creases."
                  onChange={setDirectAngle}
                />
                <p className="muted small tool-help">
                  Click a flat face to extrude it, or an edge to chamfer or fillet it. Curved rims and linked edges pick the whole edge chain. Shift-click more edges to add them, or Shift-click a picked edge to remove it. The angle limit sets which creases count as edges.
                </p>
              </>
            )}
            {activeToolKind === 'sculpt' && (
              <>
                <div className="field-label">Brush</div>
                <div className="seg compact tool-seg sculpt-brushes">
                  {SCULPT_BRUSHES.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      className={`seg-btn ${sculptBrush === b.id ? 'active' : ''}`}
                      aria-pressed={sculptBrush === b.id}
                      onClick={() => setSculptBrush(b.id as SculptBrush)}
                    >
                      {b.label}
                    </button>
                  ))}
                </div>
                <NumField
                  label="Brush radius (mm)"
                  value={sculptRadius}
                  min={1}
                  max={200}
                  step={1}
                  title="Size of the brush circle on the model, in mm"
                  onChange={setSculptRadius}
                />
                <NumField
                  label="Strength"
                  value={sculptStrength}
                  min={-1}
                  max={1}
                  step={0.05}
                  title="How far one dab moves the surface. For Grab, 1 follows the pointer and lower values move less. Negative strength pushes in for Inflate and Pinch."
                  onChange={setSculptStrength}
                />
                <NumField
                  label="Voxel size (mm)"
                  value={sculptVoxel}
                  min={0.5}
                  max={20}
                  step={0.5}
                  title="Size of one voxel for the next voxel remesh. Smaller voxels keep finer detail and use more memory."
                  onChange={setSculptVoxel}
                />
                <button type="button" className="btn wide" onClick={remeshSculpt}>
                  Voxel remesh
                </button>
                <p className="muted small tool-help">
                  Drag on the model to sculpt it. Grab pulls the surface with your drag (Strength 1 follows the pointer). Inflate pushes it out (negative strength pushes in). Flatten presses it to the plane under the cursor. Smooth softens bumps. Pinch pulls the surface toward the brush centre. A ring shows the brush radius on the model. Right-drag turns the view, middle-drag pans and the wheel zooms while sculpt is on. Each dab rebuilds the solid from the voxel grid. One Undo removes the last stroke only and sculpt stays on. After the last stroke, the next Undo brings back the model from before sculpt started. Click Sculpt again to stop.
                </p>
              </>
            )}
          </div>
        )}
      </section>
      )}

      {openItem === 'edit-model' && (
      <section className="section">
        <div className="section-head">
          <h3>Edit model</h3>
        </div>
        {!hasSelection && <p className="muted small">Select an object to edit it.</p>}
        <div className="tool-grid">
          <ActionTile icon="split" label="Split parts" title="Split the model into one object for each separate piece" disabled={!canEdit} onClick={() => selectedId && splitParts(selectedId)} />
          <ActionTile icon="smooth" label="Smooth" title="Soften the surface" disabled={!canEdit} onClick={() => selectedId && smooth(selectedId)} />
          <ActionTile icon="simplify" label="Simplify" title="Reduce triangle count" disabled={!canEdit} onClick={() => selectedId && simplify(selectedId)} />
          <ActionTile icon="drop" label="Drop to bed" title="Move the model down onto the bed" disabled={!canEdit} onClick={() => selectedId && dropToBed(selectedId)} />
          <ActionTile icon="center" label="Center" title="Move the model to the middle of the plate" disabled={!canEdit} onClick={() => selectedId && centerOnPlate(selectedId)} />
          {AXES.map((label, i) => (
            <ActionTile
              key={label}
              icon="mirror"
              label={`Mirror ${label}`}
              title={`Mirror the model on ${label}`}
              disabled={!canEdit}
              onClick={() => selectedId && mirror(selectedId, i as 0 | 1 | 2)}
            />
          ))}
          <ActionTile icon="arrange" label="Auto-arrange" title="Lay objects out on the plate" disabled={objects.length < 2 || toolActive} onClick={autoArrange} />
          {MODEL_ACTIONS.map((a) => {
            // While a combined shape is being placed, the Combine tile stays lit and a click on it stops the tool.
            const combineRunning = a.id === 'combine' && tool?.kind === 'boolean';
            return (
              <ActionTile
                key={a.id}
                icon={a.icon}
                label={a.label}
                title={
                  combineRunning
                    ? 'Combine is on. Click again to stop it.'
                    : modelAction === a.id
                      ? `${a.label} is open. Click again to close it.`
                      : a.title
                }
                disabled={combineRunning ? false : !canEdit}
                active={combineRunning || (modelAction === a.id && canEdit)}
                onClick={() => {
                  if (combineRunning) {
                    setModelAction(null);
                    cancelTool();
                  } else {
                    setModelAction(modelAction === a.id ? null : a.id);
                  }
                }}
              />
            );
          })}
          <ActionTile
            icon="cut"
            label="Plane cut"
            title={tool?.kind === 'cut' ? 'Plane cut is on. Click again to stop it.' : 'Split the selected object in two with a plane'}
            disabled={!hasSelection}
            active={tool?.kind === 'cut'}
            onClick={() => {
              setModelAction(null);
              if (tool?.kind === 'cut') cancelTool();
              else startTool({ kind: 'cut' });
            }}
          />
          <ActionTile
            icon="blocker"
            label="Blocker"
            title={
              tool?.kind === 'blocker'
                ? 'Blocker is on. Click again to stop it.'
                : 'Add a box that stops support where it sits. Move, turn or resize it after you add it.'
            }
            disabled={!hasSelection}
            active={tool?.kind === 'blocker'}
            onClick={() => {
              setModelAction(null);
              if (tool?.kind === 'blocker') cancelTool();
              else startTool({ kind: 'blocker' });
            }}
          />
        </div>
        {canEdit && amountAction && (
          <div className="tool-settings">
            <div className="tool-settings-head">
              <span className="tool-settings-title">{amountAction.label}</span>
            </div>
            <NumField
              label={amountAction.field}
              value={amountAction.value}
              min={amountAction.min}
              max={100}
              step={0.2}
              title={amountAction.title}
              onChange={amountAction.onChange}
            />
            <button
              type="button"
              className="btn primary wide"
              onClick={() => selectedId && amountAction.run(selectedId, amountAction.value)}
              title={amountAction.tip}
            >
              Apply
            </button>
          </div>
        )}
        {modelAction === 'hollow' && canEdit && (
          <div className="tool-settings">
            <div className="tool-settings-head">
              <span className="tool-settings-title">Hollow</span>
            </div>
            <NumField
              label="Wall thickness (mm)"
              value={wall}
              min={0.4}
              max={100}
              step={0.2}
              title="Wall thickness in mm"
              onChange={setWall}
            />
            <NumField
              label="Drain hole diameter (mm)"
              value={drainDia}
              min={0}
              max={50}
              step={0.5}
              title="Diameter of the drain holes through the bottom wall in mm. 0 = no drain holes."
              onChange={setDrainDia}
            />
            <NumField
              label="Drain holes (1 to 6)"
              value={drainCount}
              min={1}
              max={6}
              step={1}
              title="How many drain holes to cut through the bottom wall"
              onChange={setDrainCount}
            />
            <p className="muted small">
              Drain holes go through the bottom wall into the inside, so liquid resin or loose powder can run out. Set the diameter to 0 for no holes.
            </p>
            <button
              type="button"
              className="btn primary wide"
              title="Remove the inside, keep this wall, and add the drain holes"
              onClick={() =>
                selectedId &&
                hollow(selectedId, wall, drainDia > 0 ? { diameter: drainDia, count: drainCount } : undefined)
              }
            >
              Apply
            </button>
          </div>
        )}
        {modelAction === 'combine' && canEdit && (
          <div className="tool-settings">
            <div className="tool-settings-head">
              <span className="tool-settings-title">Combine</span>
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
            <div className="row-label">Operand</div>
            <div className="seg">
              <button
                type="button"
                className={`seg-btn ${operandMode === 'shape' ? 'active' : ''}`}
                onClick={() => setOperandMode('shape')}
                disabled={toolActive}
              >
                Shape
              </button>
              <button
                type="button"
                className={`seg-btn ${operandMode === 'object' ? 'active' : ''}`}
                onClick={() => setOperandMode('object')}
                disabled={toolActive}
              >
                Object
              </button>
            </div>
            {operandMode === 'shape' ? (
              <>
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
              </>
            ) : combineOperand ? (
              <>
                <div className="row-label">Second object</div>
                <select
                  className="combine-select"
                  value={combineOperand.id}
                  onChange={(e) => setOperandId(e.target.value)}
                  disabled={toolActive}
                  title="Pick the other model to use as the operand"
                  aria-label="Second object"
                >
                  {combineChoices.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </select>
              </>
            ) : (
              <p className="muted small">No other visible model on the plate. Add or show a second model first.</p>
            )}
            <button
              type="button"
              className="btn primary wide"
              disabled={operandMode === 'object' && !combineOperand}
              title={
                operandMode === 'object'
                  ? 'Move or turn the second model with the gizmo, then apply the combine'
                  : 'Place the shape on the model. Move, turn or resize it with the gizmo, then apply the combine'
              }
              onClick={() => {
                setModelAction(null);
                if (operandMode === 'object' && combineOperand) {
                  startTool({ kind: 'boolean', shape, op, operandId: combineOperand.id });
                } else {
                  startTool({ kind: 'boolean', shape, op });
                }
              }}
            >
              {operandMode === 'object' && combineOperand
                ? `Combine with ${combineOperand.name}`
                : `Place ${SHAPE_LABELS[shape].toLowerCase()} on model`}
            </button>
          </div>
        )}
        {modelAction === 'pattern' && canEdit && (
          <div className="tool-settings">
            <div className="tool-settings-head">
              <span className="tool-settings-title">Pattern</span>
            </div>
            <div className="seg">
              <button
                type="button"
                className={`seg-btn ${patternMode === 'linear' ? 'active' : ''}`}
                onClick={() => setPatternMode('linear')}
              >
                Linear array
              </button>
              <button
                type="button"
                className={`seg-btn ${patternMode === 'circular' ? 'active' : ''}`}
                onClick={() => setPatternMode('circular')}
              >
                Circular pattern
              </button>
            </div>
            <NumField
              label="Items (with this one)"
              value={patternCount}
              min={2}
              max={50}
              step={1}
              title="Total number of items, including the selected model (2 to 50)"
              onChange={setPatternCount}
            />
            {patternMode === 'linear' ? (
              <>
                <NumField
                  label="Spacing X (mm)"
                  value={patternDx}
                  step={5}
                  title="Distance between copies along X in mm"
                  onChange={setPatternDx}
                />
                <NumField
                  label="Spacing Y (mm)"
                  value={patternDy}
                  step={5}
                  title="Distance between copies along Y in mm"
                  onChange={setPatternDy}
                />
                <NumField
                  label="Spacing Z (mm)"
                  value={patternDz}
                  step={5}
                  title="Distance between copies along Z in mm"
                  onChange={setPatternDz}
                />
              </>
            ) : (
              <>
                <NumField
                  label="Spacing (°)"
                  value={patternAngle}
                  min={-360}
                  max={360}
                  step={15}
                  title="Angle between each copy and the one before it, in degrees. 360 divided by the count makes an even full circle."
                  onChange={setPatternAngle}
                />
                <NumField
                  label="Center X (mm)"
                  value={patternCx ?? patternBedX / 2}
                  step={5}
                  title="X of the turn center on the plate in mm (0 = left edge). Default is the middle of the plate."
                  onChange={setPatternCx}
                />
                <NumField
                  label="Center Y (mm)"
                  value={patternCy ?? patternBedY / 2}
                  step={5}
                  title="Y of the turn center on the plate in mm (0 = front edge). Default is the middle of the plate."
                  onChange={setPatternCy}
                />
                <p className="muted small">
                  Copies turn around the center point. 360 ÷ items gives an even full circle; a smaller spacing makes part of a
                  circle. Negative spacing turns the other way. The model keeps its own place and turn.
                </p>
              </>
            )}
            <button
              type="button"
              className="btn primary wide"
              title={
                patternMode === 'linear'
                  ? 'Duplicate the model along the spacing vector'
                  : 'Duplicate and turn the model around the center point'
              }
              onClick={() =>
                pattern({
                  mode: patternMode,
                  count: patternCount,
                  dx: patternDx,
                  dy: patternDy,
                  dz: patternDz,
                  angle: patternAngle,
                  ...(patternMode === 'circular'
                    ? { cx: patternCx ?? patternBedX / 2, cy: patternCy ?? patternBedY / 2 }
                    : {}),
                })
              }
            >
              Apply pattern
            </button>
          </div>
        )}
        <p className="muted small">
          Hollow, round, chamfer, combine and pattern work on one model. Round and chamfer change the outer edges. Split parts makes one object for each separate piece.
        </p>
      </section>
      )}

      {openItem === 'features' && <FeatureSection />}

      {selected && hasSelection && openItem === 'object-settings' && (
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

      {selected && hasSelection && openItem === 'height-ranges' && (
        <section className="section">
          <div className="section-head">
            <h3>Height range modifiers</h3>
          </div>
          {(selected.heightRanges ?? []).map((r, i) => (
            <div className="tool-settings" key={r.id}>
              <div className="tool-settings-head">
                <span className="tool-settings-title">Modifier {i + 1}</span>
                <button
                  className="btn small"
                  onClick={() => removeHeightRange(selected.id, r.id)}
                  title="Remove this height range modifier"
                >
                  Remove
                </button>
              </div>
              <NumField
                label="From Z"
                value={r.fromZ}
                min={0}
                max={1000}
                step={0.5}
                title="Bottom of the range, in mm above the bed"
                onChange={(v) => patchHeightRange(selected.id, r.id, { fromZ: v })}
              />
              <NumField
                label="To Z"
                value={r.toZ}
                min={0}
                max={1000}
                step={0.5}
                title="Top of the range, in mm above the bed"
                onChange={(v) => patchHeightRange(selected.id, r.id, { toZ: v })}
              />
              <NumField
                label="Layer height"
                value={r.layerHeight}
                min={0.02}
                max={1}
                step={0.01}
                title="Layer height inside this range, in mm"
                onChange={(v) => patchHeightRange(selected.id, r.id, { layerHeight: v })}
              />
              <NumField
                label="Wall loops"
                value={r.perimeters}
                min={0}
                max={12}
                onChange={(v) => patchHeightRange(selected.id, r.id, { perimeters: v })}
              />
              <NumField
                label="Infill density"
                value={r.infillDensity}
                min={0}
                max={100}
                step={5}
                onChange={(v) => patchHeightRange(selected.id, r.id, { infillDensity: v })}
              />
              <label className="field">
                <span className="field-label">Infill pattern</span>
                <span className="field-input">
                  <select
                    value={r.infillPattern}
                    onChange={(e) =>
                      patchHeightRange(selected.id, r.id, { infillPattern: e.target.value as InfillPattern })
                    }
                  >
                    <option value="grid">Grid</option>
                    <option value="lines">Lines</option>
                    <option value="concentric">Concentric</option>
                  </select>
                </span>
              </label>
            </div>
          ))}
          <button
            className="btn wide"
            onClick={() => addHeightRange(selected.id)}
            title="Add a height range with its own layer height, walls and infill"
          >
            Add height range modifier
          </button>
          <p className="muted small">
            A modifier changes the layer height, walls and infill of this object between two heights above the bed. The
            rest of the object keeps its settings. Built-in engine only.
          </p>
        </section>
      )}
      </div>
    </aside>
  );
}
