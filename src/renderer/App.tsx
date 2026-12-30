import { useEffect, useState } from 'react';
import { useStore } from './store';
import { cadIsCurrent } from './cad-objects';
import { ErrorBoundary } from './components/ErrorBoundary';
import { SketchEditor } from './components/SketchEditor';
import { Viewport } from './components/Viewport';
import { LeftPanel } from './components/LeftPanel';
import { TransformOverlay } from './components/TransformOverlay';
import { RightPanel } from './components/RightPanel';
import { PreviewPanel } from './components/PreviewPanel';
import { PrintDialog } from './components/PrintDialog';
import { FarmDialog } from './components/FarmDialog';
import { RecoveryPrompt } from './components/RecoveryPrompt';
import { UpdatePrompt } from './components/UpdatePrompt';
import { SlicerSetup } from './components/SlicerSetup';
import { AboutDialog } from './components/AboutDialog';
import { UpdateDialog } from './components/UpdateDialog';
import { getViewport } from './viewport/instance';
import { SHAPE_LABELS } from './store';
import { PAINT_SWATCHES, measureText } from './tool-options';
import { GIZMO_MODES, ToolIcon } from './tool-icons';
import { printStatusDetail, trayStatusOf } from './print-status';
import { JOINT_STYLES, type JointStyle } from '../core/split';

const IS_MAC = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);

function ToolBar() {
  const tool = useStore((s) => s.tool);
  const paintColor = useStore((s) => s.paintColor);
  const setPaintColor = useStore((s) => s.setPaintColor);
  const paintErase = useStore((s) => s.paintErase);
  const setPaintErase = useStore((s) => s.setPaintErase);
  const paintSupport = useStore((s) => s.paintSupport);
  const setPaintSupport = useStore((s) => s.setPaintSupport);
  const gizmoMode = useStore((s) => s.gizmoMode);
  const setGizmoMode = useStore((s) => s.setGizmoMode);
  const applyTool = useStore((s) => s.applyTool);
  const measurePoints = useStore((s) => s.measurePoints);
  const sketchPoints = useStore((s) => s.sketchPoints);
  const extrudeSketch = useStore((s) => s.extrudeSketch);
  const undoSketchPoint = useStore((s) => s.undoSketchPoint);
  const clearMeasure = useStore((s) => s.clearMeasure);
  const directSelection = useStore((s) => s.directSelection);
  /** The CAD engine can also round and bevel inner edges. */
  const onCadPart = useStore((s) => {
    const o = s.objects.find((x) => x.id === s.directSelection?.objectId);
    return !!o && cadIsCurrent(o);
  });
  const selectedIds = useStore((s) => s.selectedIds);
  const applyDirectEdit = useStore((s) => s.applyDirectEdit);
  const clearDirectSelection = useStore((s) => s.clearDirectSelection);
  const setCutKeep = useStore((s) => s.setCutKeep);
  const cutJoint = useStore((s) => s.cutJoint);
  const setCutJoint = useStore((s) => s.setCutJoint);
  const cutGap = useStore((s) => s.cutGap);
  const setCutGap = useStore((s) => s.setCutGap);
  const cutJointSize = useStore((s) => s.cutJointSize);
  const setCutJointSize = useStore((s) => s.setCutJointSize);
  const sketchHeight = useStore((s) => s.sketchHeight);
  const setSketchHeight = useStore((s) => s.setSketchHeight);
  const directDist = useStore((s) => s.directDist);
  const setDirectDist = useStore((s) => s.setDirectDist);
  const directSize = useStore((s) => s.directSize);
  const setDirectSize = useStore((s) => s.setDirectSize);
  const directSegments = useStore((s) => s.directSegments);
  const setDirectSegments = useStore((s) => s.setDirectSegments);
  const faceTiltX = useStore((s) => s.faceTiltX);
  const faceTiltY = useStore((s) => s.faceTiltY);
  const holeDiameter = useStore((s) => s.holeDiameter);
  const holeDepth = useStore((s) => s.holeDepth);
  const holeThrough = useStore((s) => s.holeThrough);
  const varRadiusStart = useStore((s) => s.varRadiusStart);
  const varRadiusEnd = useStore((s) => s.varRadiusEnd);
  if (!tool) return null;

  if (tool.kind === 'paint') {
    return (
      <div className="toolbar">
        <span className="toolbar-hint">
          {paintSupport === 'enforce'
            ? 'Click or drag on a model to force support under the painted faces. A click marks the whole flat face.'
            : paintSupport === 'block'
              ? 'Click or drag on a model to block support under the painted faces. A click marks the whole flat face.'
              : paintErase
                ? 'Click or drag on a model to remove the paint. A click clears the whole flat face.'
                : 'Click or drag on a model to paint it with this color. A click colors the whole flat face.'}
        </span>
        <div className="swatches">
          {PAINT_SWATCHES.map((c) => (
            <button
              key={c}
              className={`swatch ${!paintSupport && !paintErase && paintColor === c ? 'active' : ''}`}
              style={{ background: c }}
              title={c}
              onClick={() => {
                setPaintColor(c);
                setPaintSupport(null);
                setPaintErase(false);
              }}
            />
          ))}
        </div>
        <label className="toolbar-field">
          Color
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
        <div className="seg compact">
          <button
            className={`seg-btn ${!paintSupport && !paintErase ? 'active' : ''}`}
            onClick={() => {
              setPaintSupport(null);
              setPaintErase(false);
            }}
          >
            Paint
          </button>
          <button
            className={`seg-btn ${!paintSupport && paintErase ? 'active' : ''}`}
            onClick={() => {
              setPaintSupport(null);
              setPaintErase(true);
            }}
          >
            Erase
          </button>
          <button
            className={`seg-btn ${paintSupport === 'enforce' ? 'active' : ''}`}
            onClick={() => setPaintSupport(paintSupport === 'enforce' ? null : 'enforce')}
            title="Force support under the painted faces"
          >
            Enforce
          </button>
          <button
            className={`seg-btn ${paintSupport === 'block' ? 'active' : ''}`}
            onClick={() => setPaintSupport(paintSupport === 'block' ? null : 'block')}
            title="Stop support under the painted faces"
          >
            Block
          </button>
        </div>
      </div>
    );
  }

  if (tool.kind === 'layflat') {
    return (
      <div className="toolbar">
        <span className="toolbar-hint">Click a face on a model to lay it flat on the bed. The clicked face goes down.</span>
      </div>
    );
  }

  if (tool.kind === 'measure') {
    const hint = measureText(measurePoints, 'Click a point on a model or on the bed.');
    return (
      <div className="toolbar">
        <span className="toolbar-hint">{hint}</span>
        {measurePoints.length > 0 && (
          <button className="btn" onClick={clearMeasure}>
            Clear
          </button>
        )}
      </div>
    );
  }

  if (tool.kind === 'sketch') {
    const n = sketchPoints.length;
    const hint =
      n === 0
        ? 'Click on the bed to add the first corner of the sketch.'
        : n < 3
          ? `${n} corner${n === 1 ? '' : 's'}. Add at least 3 corners.`
          : `${n} corners. Add more corners, undo one, or extrude the shape.`;
    return (
      <div className="toolbar">
        <span className="toolbar-hint">{hint}</span>
        <label className="toolbar-field">
          Height
          <input
            type="number"
            min={0.2}
            max={1000}
            step={1}
            value={sketchHeight}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v)) setSketchHeight(v);
            }}
          />
          mm
        </label>
        <button className="btn" disabled={n === 0} onClick={undoSketchPoint}>
          Undo point
        </button>
        <button className="btn primary" disabled={n < 3} onClick={() => extrudeSketch(sketchHeight)}>
          Extrude
        </button>
      </div>
    );
  }

  if (tool.kind === 'direct') {
    const sel = directSelection;
    return (
      <div className="toolbar">
        {!sel && (
          <span className="toolbar-hint">
            Click a flat face to extrude it. Click a sharp edge to chamfer or round it. Shift-click more edges to add them, or Shift-click a picked edge to remove it. The angle limit in the settings sets which creases count as edges.
          </span>
        )}
        {sel && sel.kind === 'face' && (
          <>
            <span className="toolbar-hint">
              Face on {sel.objectName} · {sel.area.toFixed(1)} mm² · normal ({sel.normal.map((v) => v.toFixed(2)).join(', ')})
            </span>
            <label className="toolbar-field">
              Distance
              <input
                type="number"
                step={1}
                value={directDist}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v)) setDirectDist(v);
                }}
              />
              mm
            </label>
            <button
              className="btn primary"
              onClick={() => applyDirectEdit('extrude', directDist)}
              title="Push or pull the face along its normal. Positive goes out, negative goes in."
            >
              Extrude face
            </button>
            <button
              className="btn"
              onClick={() => applyDirectEdit('replaceFace', directDist)}
              title={`Move this face to a new flat face (${directDist} mm, tilt ${faceTiltX}° / ${faceTiltY}°). Set the tilt in the Left menu.`}
            >
              Replace face
            </button>
            <button
              className="btn"
              onClick={() => applyDirectEdit('hole', holeDiameter)}
              title={`Cut a ${holeThrough ? 'through' : `${holeDepth} mm deep`} hole of ${holeDiameter} mm at the picked point. Set size and depth in the Left menu.`}
            >
              Hole
            </button>
          </>
        )}
        {sel && sel.kind === 'edge' && (
          <>
            <span className="toolbar-hint">
              {(() => {
                const edges = sel.edges ?? [sel.edge];
                const total = edges.reduce((sum, e) => sum + e.length, 0);
                return edges.length > 1
                  ? `Edge chain on ${sel.objectName} · ${edges.length} edges · ${total.toFixed(1)} mm${edges.every((e) => e.convex) ? '' : ' · inner edges'}`
                  : `Edge on ${sel.objectName} · ${sel.edge.length.toFixed(1)} mm${sel.edge.convex ? '' : ' · inner edge'}`;
              })()}
            </span>
            <label className="toolbar-field">
              Size
              <input
                type="number"
                min={0.2}
                step={0.5}
                value={directSize}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v)) setDirectSize(Math.max(0.2, v));
                }}
              />
              mm
            </label>
            <label className="toolbar-field">
              Segments
              <input
                type="number"
                min={1}
                max={32}
                step={1}
                value={directSegments}
                title="Flat facets in the round arc (1 to 32)"
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v)) setDirectSegments(Math.min(32, Math.max(1, Math.round(v))));
                }}
              />
            </label>
            {onCadPart || (sel.edges ?? [sel.edge]).every((e) => e.convex) ? (
              <>
                <button
                  className="btn primary"
                  onClick={() => applyDirectEdit('chamfer', directSize)}
                  title="Cut every edge of the pick flat, this size back on both faces"
                >
                  {(sel.edges?.length ?? 1) > 1 ? 'Chamfer edges' : 'Chamfer edge'}
                </button>
                <button
                  className="btn"
                  onClick={() => applyDirectEdit('round', directSize)}
                  title="Fillet every edge of the pick with this radius and segment count"
                >
                  {(sel.edges?.length ?? 1) > 1 ? 'Fillet edges' : 'Fillet edge'}
                </button>
                <button
                  className="btn"
                  onClick={() => applyDirectEdit('vround', varRadiusEnd)}
                  title={`Variable fillet from ${varRadiusStart} mm to ${varRadiusEnd} mm along the picked edge chain. Set both radii in the Left menu.`}
                >
                  Variable fillet
                </button>
              </>
            ) : (
              <span className="toolbar-hint">Inner edges cannot be chamfered or rounded. Pick an outer edge.</span>
            )}
          </>
        )}
        {sel && (
          <button className="btn" onClick={clearDirectSelection} title="Clear the face or edge pick">
            Clear pick
          </button>
        )}
      </div>
    );
  }

  if (tool.kind === 'select') {
    const sel = directSelection;
    const mode = tool.mode;
    const hint =
      mode === 'objects'
        ? 'Drag a box over the plate to select objects. Shift-drag adds or removes objects. Click an object to select it, or click empty space to clear. Right-drag turns the view.'
        : mode === 'faces'
          ? 'Drag a box over one model to select flat faces. Shift-drag adds faces. Click a face to pick it. Extrude the picked faces here.'
          : 'Drag a box over one model to select sharp edges. Shift-drag adds edges. Click an edge to pick its edge chain. Chamfer or fillet the picked edges here.';
    const edges = sel && sel.kind === 'edge' ? sel.edges ?? [sel.edge] : [];
    const faceCount = sel && sel.kind === 'face' ? sel.faces?.length ?? 1 : 0;
    return (
      <div className="toolbar">
        <span className="toolbar-hint">{hint}</span>
        {mode === 'objects' && selectedIds.length > 0 && (
          <span className="toolbar-hint">{selectedIds.length} selected.</span>
        )}
        {mode === 'faces' && sel && sel.kind === 'face' && (
          <>
            <span className="toolbar-hint">
              {faceCount > 1
                ? `${faceCount} faces on ${sel.objectName} · ${sel.area.toFixed(1)} mm²`
                : `Face on ${sel.objectName} · ${sel.area.toFixed(1)} mm² · normal (${sel.normal.map((v) => v.toFixed(2)).join(', ')})`}
            </span>
            <label className="toolbar-field">
              Distance
              <input
                type="number"
                step={1}
                value={directDist}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v)) setDirectDist(v);
                }}
              />
              mm
            </label>
            <button
              className="btn primary"
              onClick={() => applyDirectEdit('extrude', directDist)}
              title="Push or pull the picked faces along their normals. Positive goes out, negative goes in."
            >
              {faceCount > 1 ? 'Extrude faces' : 'Extrude face'}
            </button>
            {faceCount === 1 && (
              <>
                <button
                  className="btn"
                  onClick={() => applyDirectEdit('replaceFace', directDist)}
                  title={`Move this face to a new flat face (${directDist} mm, tilt ${faceTiltX}° / ${faceTiltY}°). Set the tilt in the Left menu.`}
                >
                  Replace face
                </button>
                <button
                  className="btn"
                  onClick={() => applyDirectEdit('hole', holeDiameter)}
                  title={`Cut a ${holeThrough ? 'through' : `${holeDepth} mm deep`} hole of ${holeDiameter} mm at the face centre. Set size and depth in the Left menu.`}
                >
                  Hole
                </button>
              </>
            )}
          </>
        )}
        {mode === 'edges' && sel && sel.kind === 'edge' && (
          <>
            <span className="toolbar-hint">
              {(() => {
                const total = edges.reduce((sum, e) => sum + e.length, 0);
                return edges.length > 1
                  ? `Edges on ${sel.objectName} · ${edges.length} edges · ${total.toFixed(1)} mm${edges.every((e) => e.convex) ? '' : ' · inner edges'}`
                  : `Edge on ${sel.objectName} · ${sel.edge.length.toFixed(1)} mm${sel.edge.convex ? '' : ' · inner edge'}`;
              })()}
            </span>
            <label className="toolbar-field">
              Size
              <input
                type="number"
                min={0.2}
                step={0.5}
                value={directSize}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v)) setDirectSize(Math.max(0.2, v));
                }}
              />
              mm
            </label>
            <label className="toolbar-field">
              Segments
              <input
                type="number"
                min={1}
                max={32}
                step={1}
                value={directSegments}
                title="Flat facets in the round arc (1 to 32)"
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v)) setDirectSegments(Math.min(32, Math.max(1, Math.round(v))));
                }}
              />
            </label>
            {onCadPart || edges.every((e) => e.convex) ? (
              <>
                <button
                  className="btn primary"
                  onClick={() => applyDirectEdit('chamfer', directSize)}
                  title="Cut every picked edge flat, this size back on both faces"
                >
                  {edges.length > 1 ? 'Chamfer edges' : 'Chamfer edge'}
                </button>
                <button
                  className="btn"
                  onClick={() => applyDirectEdit('round', directSize)}
                  title="Round every picked edge with this radius and segment count"
                >
                  {edges.length > 1 ? 'Fillet edges' : 'Fillet edge'}
                </button>
                <button
                  className="btn"
                  onClick={() => applyDirectEdit('vround', varRadiusEnd)}
                  title={`Variable fillet from ${varRadiusStart} mm to ${varRadiusEnd} mm along the picked edge chain. Set both radii in the Left menu.`}
                >
                  Variable fillet
                </button>
              </>
            ) : (
              <span className="toolbar-hint">Inner edges cannot be chamfered or rounded. Pick outer edges.</span>
            )}
          </>
        )}
        {sel && mode !== 'objects' && (
          <button className="btn" onClick={clearDirectSelection} title="Clear the face or edge pick">
            Clear pick
          </button>
        )}
      </div>
    );
  }

  const isCut = tool.kind === 'cut';
  const isBlocker = tool.kind === 'blocker';
  const cutKeep = tool.kind === 'cut' ? tool.keep ?? 'both' : 'both';
  const hint = isCut
    ? 'Move and turn the blue plane, then apply the cut. The arrow shows the + side.'
    : isBlocker
      ? 'Move, turn and resize the blocker over the overhang, then apply. Support will not print inside it.'
      : tool.kind === 'boolean'
        ? `${tool.op === 'add' ? 'Union' : tool.op === 'subtract' ? 'Subtract' : 'Intersect'} with ${
            SHAPE_LABELS[tool.shape].toLowerCase()
          }: move, turn and resize the shape, then apply.`
        : '';
  return (
    <div className="toolbar">
      <span className="toolbar-hint">{hint}</span>
      <div className="seg compact">
        {GIZMO_MODES.filter((m) => !isCut || m.id !== 'scale').map((m) => (
          <button
            key={m.id}
            className={`seg-btn ${gizmoMode === m.id ? 'active' : ''}`}
            onClick={() => setGizmoMode(m.id)}
            title={m.title}
          >
            <ToolIcon name={m.icon} />
            {m.label}
          </button>
        ))}
      </div>
      {isCut && (
        <div className="seg compact">
          <button
            className={`seg-btn ${cutKeep === 'both' ? 'active' : ''}`}
            onClick={() => setCutKeep('both')}
            title="Keep both halves"
          >
            Both
          </button>
          <button
            className={`seg-btn ${cutKeep === 'pos' ? 'active' : ''}`}
            onClick={() => setCutKeep('pos')}
            title="Keep only the half on the + side (the arrow side)"
          >
            Keep +
          </button>
          <button
            className={`seg-btn ${cutKeep === 'neg' ? 'active' : ''}`}
            onClick={() => setCutKeep('neg')}
            title="Keep only the half on the - side (against the arrow)"
          >
            Keep −
          </button>
        </div>
      )}
      {isCut && cutKeep === 'both' && (
        <>
          <select
            value={cutJoint}
            onChange={(e) => setCutJoint(e.target.value as JointStyle)}
            title="Connector on the cut faces: flat, pins, tabs, plug, dowel, snap or dovetail. Connectors need both halves."
            aria-label="Cut connector"
          >
            {JOINT_STYLES.map((j) => (
              <option key={j.id} value={j.id}>
                {j.id === 'none' ? 'Flat cut' : j.label}
              </option>
            ))}
          </select>
          {cutJoint !== 'none' && (
            <>
              <input
                type="number"
                value={cutJointSize}
                min={2}
                max={20}
                step={0.5}
                style={{ width: 56 }}
                title="Connector size in mm"
                aria-label="Connector size in mm"
                onChange={(e) => setCutJointSize(Number(e.target.value))}
              />
              <input
                type="number"
                value={cutGap}
                min={0}
                max={2}
                step={0.05}
                style={{ width: 52 }}
                title="Gap around each connector in mm"
                aria-label="Connector gap in mm"
                onChange={(e) => setCutGap(Number(e.target.value))}
              />
            </>
          )}
        </>
      )}
      <button className="btn primary" onClick={applyTool}>
        {isCut ? 'Apply cut' : isBlocker ? 'Add blocker' : 'Apply'}
      </button>
    </div>
  );
}

function EmptyHint() {
  const importFiles = useStore((s) => s.importFiles);
  const addShape = useStore((s) => s.addShape);
  const onImport = pickAndImportModels;
  return (
    <div className="empty">
      <div className="empty-card">
        <div className="empty-title">Start with a model</div>
        <p className="muted small">
          Import an STL, OBJ, 3MF, STEP or OpenSCAD file, or add a shape on the plate. Edit it, then slice and preview the toolpaths.
        </p>
        <div className="empty-actions">
          <button className="btn primary" onClick={onImport}>
            Import model
          </button>
          <button className="btn" onClick={() => addShape('box')}>
            Add box
          </button>
          <button className="btn" onClick={() => addShape('cylinder')}>
            Add cylinder
          </button>
        </div>
      </div>
    </div>
  );
}

/** Open the model file dialog, then import the files the user picked. Shared by the Import buttons and the File menu. */
async function pickAndImportModels(): Promise<void> {
  const files = await window.api.openModels();
  if (files.length) void useStore.getState().importFiles(files);
}

export default function App() {
  const objects = useStore((s) => s.objects);
  const mode = useStore((s) => s.mode);
  const activeTool = useStore((s) => s.tool);
  const busyText = useStore((s) => s.busyText);
  const setMode = useStore((s) => s.setMode);
  const preview = useStore((s) => s.preview);
  const busy = useStore((s) => s.busy);
  const notice = useStore((s) => s.notice);
  const setNotice = useStore((s) => s.setNotice);
  const printers = useStore((s) => s.printers);
  const activePrinterId = useStore((s) => s.activePrinterId);
  const printStatus = useStore((s) => s.printStatus);
  const printWatching = useStore((s) => s.printWatching);
  const activePrinter = printers.find((p) => p.id === activePrinterId);
  const printChip = trayStatusOf(activePrinter, printStatus, printWatching && !!activePrinter);
  const sliceNow = useStore((s) => s.sliceNow);
  const engine = useStore((s) => s.settings.engine);
  const openProject = useStore((s) => s.openProject);
  const openProjectPath = useStore((s) => s.openProjectPath);
  const saveProject = useStore((s) => s.saveProject);
  const selectedId = useStore((s) => s.selectedId);
  const selectedCount = useStore((s) => s.selectedIds.length);
  const recentProjects = useStore((s) => s.recentProjects);
  const undo = useStore((s) => s.undo);
  const redo = useStore((s) => s.redo);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const [menuOpen, setMenuOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(true);
  const [printOpen, setPrintOpen] = useState(false);
  const [farmOpen, setFarmOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [updatesOpen, setUpdatesOpen] = useState(false);
  const checkRecovery = useStore((s) => s.checkRecovery);
  const sketching = useStore((s) => !!s.cadDraft);

  useEffect(() => {
    void checkRecovery();
  }, [checkRecovery]);

  // Offer the slicer setup once. Someone who already picked PrusaSlicer keeps it without a question.
  useEffect(() => {
    const st = useStore.getState();
    if (!st.setupSeen && st.settings.engine !== 'prusaslicer') st.openSetup();
  }, []);

  // Check the update feed once at start when an address is set. The main process uses its own saved address.
  useEffect(() => {
    const t = setTimeout(() => {
      const st = useStore.getState();
      if (st.updateAutoCheck && st.updateFeedUrl.trim()) void st.checkForUpdate(true);
    }, 1500);
    return () => clearTimeout(t);
    // Only at start: typing a new address must not run a check on every key.
  }, []);

  // Title bar menus: File runs import and export; Help opens the About or Updates window.
  useEffect(() => {
    if (typeof window.api.onMenuAction !== 'function') return;
    return window.api.onMenuAction((action) => {
      const st = useStore.getState();
      if (action === 'about') {
        setAboutOpen(true);
      } else if (action === 'check-updates') {
        setUpdatesOpen(true);
        // Keep a verified download, a running download or a running check when the window reopens.
        if (!st.downloadedUpdate && !st.updateDownloading && !st.updateChecking) void st.checkForUpdate(false);
      } else if (action === 'import') {
        void pickAndImportModels();
      } else if (action === 'open-gcode') {
        void st.openGcodeFile();
      } else if (action === 'open-project') {
        void st.openProject();
      } else if (action === 'save-project') {
        void st.saveProject();
      } else if (action === 'export-stl') {
        void st.exportModelStl();
      } else if (action === 'export-3mf') {
        void st.exportModel3mf();
      } else if (action === 'export-step') {
        void useStore.getState().exportModelStep();
      } else if (action === 'export-obj') {
        void st.exportModelObj();
      } else if (action === 'export-selected') {
        void st.exportSelectedFiles();
      } else if (action === 'export-gcode') {
        void st.exportGcode();
      }
    });
  }, []);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), notice.kind === 'error' ? 9000 : 6000);
    return () => clearTimeout(t);
  }, [notice, setNotice]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) return;
      const st = useStore.getState();
      // The sketch editor has its own keys and its own undo.
      if (st.cadDraft) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) st.redo();
        else st.undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        st.redo();
        return;
      }
      // Ctrl/Cmd+D copies the selected models next to the original.
      if (mod && e.key.toLowerCase() === 'd' && st.selectedIds.length > 0 && st.mode === 'model' && !st.tool) {
        e.preventDefault();
        st.duplicateMany(st.selectedIds);
        return;
      }
      if (e.key === 'Escape' && st.tool) {
        e.preventDefault();
        st.cancelTool();
      }
      // Space plays and pauses the print simulation.
      if (e.key === ' ' && st.simulating && st.mode === 'preview' && !mod) {
        e.preventDefault();
        st.setSimPlaying(!st.simPlaying);
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && st.selectedIds.length > 0 && st.mode === 'model' && !st.tool) {
        st.removeMany(st.selectedIds);
      }
      // F puts the selected object in full view (the whole plate when nothing is selected).
      if ((e.key === 'f' || e.key === 'F') && !mod && !e.altKey && st.mode === 'model') {
        const vp = getViewport();
        if (vp) {
          e.preventDefault();
          vp.focusSelection();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="app">
      <header className={`topbar ${IS_MAC ? 'mac' : ''}`}>
        <div className="brand">
          <img className="brand-mark" src="./icon.png" alt="" draggable={false} />
          MeshSlice Studio
        </div>
        <div className="topbar-group">
          <button className="btn" onClick={undo} disabled={!canUndo || sketching} title="Undo the last change (Ctrl+Z)">
            Undo
          </button>
          <button className="btn" onClick={redo} disabled={!canRedo || sketching} title="Redo the change (Ctrl+Shift+Z)">
            Redo
          </button>
          {recentProjects.length > 0 && (
            <select
              className="recent-select"
              value=""
              onChange={(e) => {
                const p = e.target.value;
                if (p) openProjectPath(p);
              }}
              title="Open a recent project"
            >
              <option value="">Recent…</option>
              {recentProjects.map((p) => (
                <option key={p} value={p} title={p}>
                  {p.split(/[\\/]/).pop()}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="spacer" />
        <div className="seg tabs">
          <button className={`seg-btn ${mode === 'model' ? 'active' : ''}`} onClick={() => setMode('model')}>
            Model
          </button>
          <button
            className={`seg-btn ${mode === 'preview' ? 'active' : ''}`}
            onClick={() => preview && setMode('preview')}
            disabled={!preview}
            title={preview ? 'Show toolpaths' : 'Slice first'}
          >
            Preview
          </button>
        </div>
        {activePrinter && (
          <button
            className={`btn print-chip ${printChip.tone}`}
            onClick={() => setPrintOpen(true)}
            title={printStatusDetail(activePrinter, printStatus, printWatching)}
          >
            <span className="print-dot" />
            <span className="print-chip-name">{activePrinter.name}</span>
            <span>{printChip.text}</span>
          </button>
        )}
        <button
          className="btn"
          onClick={() => setFarmOpen(true)}
          title="All printers, queue, scheduling and G-code library"
        >
          Farm…
        </button>
        <button
          className="btn"
          onClick={() => setPrintOpen(true)}
          disabled={busy}
          title="Connect a printer and send the sliced plate"
        >
          Print…
        </button>
        <button className="btn" onClick={() => getViewport()?.resetView()} title="Reset the camera">
          Reset view
        </button>
        {engine !== 'builtin' && (
          <button
            className="btn"
            onClick={() => sliceNow('builtin')}
            disabled={busy || objects.length === 0}
            title="Fast look at the layers with the built-in slicer. Use Slice for the real print."
          >
            Quick preview
          </button>
        )}
        <button className="btn primary slice-btn" onClick={() => sliceNow()} disabled={busy || objects.length === 0}>
          {busy ? (
            <>
              <span className="spinner" /> {busyText ? 'Working…' : 'Slicing…'}
            </>
          ) : (
            'Slice'
          )}
        </button>
      </header>

      <div className="body">
        <ErrorBoundary name="The menu"><LeftPanel collapsed={!menuOpen} onToggle={() => setMenuOpen((v) => !v)} /></ErrorBoundary>
        <main className="stage">
          <Viewport />
          {mode === 'model' && <ErrorBoundary name="The Move, Rotate and Scale bar"><TransformOverlay /></ErrorBoundary>}
          {mode === 'model' && objects.length === 0 && !activeTool && <EmptyHint />}
          {mode === 'model' && <ToolBar />}
          {mode === 'preview' && <ErrorBoundary name="The preview panel"><PreviewPanel /></ErrorBoundary>}
          {busy && (
            <div className="busy-overlay">
              <div className="busy-card">
                <span className="spinner big" />
                <div>
                  <div className="busy-title">{busyText || 'Slicing the plate…'}</div>
                  {!busyText && <div className="muted small">Building layers, walls, infill and G-code.</div>}
                </div>
              </div>
            </div>
          )}
        </main>
        <ErrorBoundary name="The slicer settings"><RightPanel collapsed={!settingsOpen} onToggle={() => setSettingsOpen((v) => !v)} /></ErrorBoundary>
        {sketching && <ErrorBoundary name="The sketch editor"><SketchEditor /></ErrorBoundary>}
      </div>

      {notice && (
        <div className={`toast ${notice.kind}`}>
          <span>{notice.text}</span>
          <button className="icon-btn" onClick={() => setNotice(null)}>
            ✕
          </button>
        </div>
      )}

      {printOpen && <ErrorBoundary name="The Print window"><PrintDialog onClose={() => setPrintOpen(false)} /></ErrorBoundary>}
      {farmOpen && <ErrorBoundary name="The Farm window"><FarmDialog onClose={() => setFarmOpen(false)} /></ErrorBoundary>}
      <SlicerSetup />
      <RecoveryPrompt />
      <UpdatePrompt />
      {aboutOpen && <AboutDialog onClose={() => setAboutOpen(false)} />}
      {updatesOpen && <UpdateDialog onClose={() => setUpdatesOpen(false)} />}

      <footer className="statusbar">
        {sketching ? (
          <>
            <span>Drag the empty area: move the view</span>
            <span>Scroll: zoom</span>
            <span>Shift-click: pick more</span>
          </>
        ) : (
          <>
            <span>Left-drag: orbit</span>
            <span>Right-drag: pan</span>
            <span>Scroll: zoom</span>
            <span>Click: select</span>
            <span>Shift-click: add to selection</span>
            {mode === 'model' && selectedId && <span>Delete: remove</span>}
            {mode === 'model' && selectedId && <span>F: focus selection</span>}
          </>
        )}
        <span className="status-right">
          {selectedCount > 1 ? `${selectedCount} selected · ` : ''}
          {objects.length} object{objects.length === 1 ? '' : 's'} on the plate
        </span>
      </footer>
    </div>
  );
}
