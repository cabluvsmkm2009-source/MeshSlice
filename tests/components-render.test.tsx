import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, mock } from 'bun:test';
import path from 'node:path';
import Module from 'manifold-3d';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import { defaultCadOperation } from '../src/core/cad';
import type { CadFeature, SolidMode } from '../src/core/cadPart';
import { setKernel } from '../src/core/kernel';
import { rectangleSketch } from '../src/core/sketch';
import { DEFAULT_SETTINGS } from '../src/core/types';
import type { MeshReport } from '../src/core/repair';
import type { PrinterConfig } from '../src/shared/api';
import { useStore } from '../src/renderer/store';
import type { AppState, CadDraft } from '../src/renderer/store-types';
import { basePrimitive } from '../src/renderer/scene';
import { EmptyHint } from '../src/renderer/components/EmptyHint';
import { StatusBar } from '../src/renderer/components/StatusBar';
import { PhonePanel } from '../src/renderer/components/PhonePanel';
import { PhoneAlertsPanel } from '../src/renderer/components/PhoneAlertsPanel';
import { FarmStats } from '../src/renderer/components/farm/FarmStats';
import { FarmLibrary } from '../src/renderer/components/farm/FarmLibrary';
import { FarmQueue } from '../src/renderer/components/farm/FarmQueue';
import { FarmPrinters } from '../src/renderer/components/farm/FarmPrinters';
import { CareList } from '../src/renderer/components/farm/CareList';
import { HistorySection } from '../src/renderer/components/print/HistorySection';
import { OutcomesSection } from '../src/renderer/components/left-panel/OutcomesSection';
import { PreflightSection } from '../src/renderer/components/left-panel/PreflightSection';
import { PaintSettings } from '../src/renderer/components/left-panel/PaintSettings';
import { RepairPanel } from '../src/renderer/components/left-panel/RepairPanel';
import { SupportSection } from '../src/renderer/components/left-panel/SupportSection';
import { ShapeSection, TextSection, SvgSection, PartsSection, CalibrationSection } from '../src/renderer/components/left-panel/AddSections';
import { OpenScadSection } from '../src/renderer/components/left-panel/OpenScadSection';
import { DirectSettings } from '../src/renderer/components/left-panel/DirectSettings';
import { SculptSettings } from '../src/renderer/components/left-panel/SculptSettings';
import { PreviewPanel } from '../src/renderer/components/PreviewPanel';
import { SlicerSetup } from '../src/renderer/components/SlicerSetup';
import { TransformOverlay } from '../src/renderer/components/TransformOverlay';
import { CadSection } from '../src/renderer/components/left-panel/CadSection';
import { History, AddStep, RepeatStep } from '../src/renderer/components/left-panel/CadHistory';
import { StepFields } from '../src/renderer/components/left-panel/CadStepFields';
import { ModeButtons, PatternFields } from '../src/renderer/components/left-panel/CadSectionParts';
import { CombineParts } from '../src/renderer/components/left-panel/CadCombine';
import { OperationFields, SketchStepFields } from '../src/renderer/components/SketchStepFields';
import { RightPanel } from '../src/renderer/components/RightPanel';
import { CommonGroup } from '../src/renderer/components/right-panel/CommonGroup';
import { PrinterGroup } from '../src/renderer/components/right-panel/PrinterGroup';
import { EngineGroup } from '../src/renderer/components/right-panel/EngineGroup';
import { QualityGroup, StrengthGroup, SupportGroup, SpeedGroup, TemperatureGroup, ColorSettings } from '../src/renderer/components/right-panel/PrintGroups';
import { AdvancedGroup } from '../src/renderer/components/right-panel/AdvancedGroup';
import { ResinGroup } from '../src/renderer/components/right-panel/ResinGroup';
import { OrcaExtras } from '../src/renderer/components/right-panel/OrcaExtras';
import { ToolBar } from '../src/renderer/components/ToolBar';
import { EmergencyStop } from '../src/renderer/components/EmergencyStop';
import { DropFiles } from '../src/renderer/components/DropFiles';
import { UpdatePrompt } from '../src/renderer/components/UpdatePrompt';
import { PrinterExtras, extrasOf, extrasToConfig, extrasProblem } from '../src/renderer/components/PrinterExtras';
import { PrinterControls } from '../src/renderer/components/PrinterControls';
import { PictureProblemRow } from '../src/renderer/components/left-panel/PictureProblemRow';
import { SimulationControls } from '../src/renderer/components/preview/SimulationControls';

const jsxRuntime = require('react/jsx-runtime');
const handlers: (() => unknown)[] = [];
let capturing = false;
const capture = (fn: (type: unknown, props: Record<string, unknown>, key: unknown) => unknown) => (type: unknown, props: Record<string, unknown>, key: unknown) => {
  if (capturing && props) {
    for (const name of ['onClick', 'onChange', 'onBlur', 'onKeyDown', 'onFocus', 'onMouseDown']) {
      if (typeof props[name] === 'function') handlers.push(props[name] as () => unknown);
    }
  }
  return fn(type, props, key);
};

mock.module('react/jsx-runtime', () => ({
  Fragment: jsxRuntime.Fragment,
  jsx: capture(jsxRuntime.jsx),
  jsxs: capture(jsxRuntime.jsxs),
}));

const fakeEvent = {
  target: { value: '1', checked: true, files: [] },
  currentTarget: { value: '1' },
  preventDefault: () => {},
  stopPropagation: () => {},
  key: 'Enter',
  shiftKey: false,
};

function fireHandlers() {
  const queued = handlers.splice(0);
  for (const handler of queued) {
    try {
      const result = handler.call(undefined, fakeEvent);
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        void (result as Promise<unknown>).catch(() => {});
      }
    } catch {
      // A handler that needs a real window or printer may fail here; the goal is to execute it.
    }
  }
}

const base = { ...useStore.getState() };

// Firing every button must not start a real slice: it outlives the test and changes the store shared with other test files.
let sliceCalls = 0;
const noSlice = {
  sliceNow: async () => {
    sliceCalls += 1;
  },
  sliceAllPlates: async () => {
    sliceCalls += 1;
    return false;
  },
};

/** Server rendering reads the initial state; keep it equal to the state under test. */
function setStore(patch: Partial<AppState> = {}) {
  const next = {
    ...base,
    objects: [],
    selectedId: null,
    selectedIds: [],
    tool: null,
    directSelection: null,
    notice: null,
    past: [],
    future: [],
    preview: null,
    previewLayer: 0,
    gcode: null,
    sliceStats: null,
    sliceWarnings: [],
    simulating: false,
    simPlaying: false,
    simTime: 0,
    simTotal: 0,
    settings: { ...DEFAULT_SETTINGS },
    phone: null,
    phoneAlerts: null,
    printOutcomes: [],
    printHistory: [],
    printLibrary: [],
    printQueue: [],
    printers: [],
    printerStatuses: {},
    seenBusy: {},
    printAlerts: {},
    care: {},
    failureModel: null,
    failureModelPart: null,
    orcaPrinters: null,
    orcaOptions: null,
    orcaSettings: null,
    orcaExtra: undefined,
    showAllSettings: false,
    setupOpen: false,
    recovery: null,
    updatePrompt: null,
    updateInfo: null,
    updateDownloading: false,
    updateProgress: null,
    ...patch,
    sliceNow: noSlice.sliceNow,
    sliceAllPlates: noSlice.sliceAllPlates,
  } as AppState;
  useStore.setState(next, true);
  const initial = useStore.getInitialState() as unknown as Record<string, unknown>;
  for (const key of Object.keys(initial)) {
    if (!(key in next)) delete initial[key];
  }
  Object.assign(initial, next);
}

const printer = { id: 'p1', name: 'Test printer', kind: 'octoprint' } as unknown as PrinterConfig;

const preview = {
  segments: new Float32Array([0, 0, 0.2, 10, 0, 0.2, 0, 0, 0.4, 20, 0, 0.4]),
  colors: new Float32Array(12),
  travels: new Float32Array([0, 0, 0.2, 0, 10, 0.2]),
  layers: [
    { index: 0, z: 0.2, segStart: 0, travelStart: 0 },
    { index: 1, z: 0.4, segStart: 1, travelStart: 1 },
  ],
  segCount: 2,
  travelCount: 1,
};

function makeObject(name: string, solid: ReturnType<typeof basePrimitive>, cad?: CadFeature[]) {
  return {
    id: `${name}-id`,
    name,
    color: '#e5484d',
    manifold: solid,
    position: [110, 110, 0] as [number, number, number],
    rotation: [0, 0, 0] as [number, number, number],
    scale: [1, 1, 1] as [number, number, number],
    visible: true,
    ...(cad ? { cad: { features: cad, origin: [0, 0, 0] as [number, number, number] }, cadSolid: solid } : {}),
  };
}

const faceRef = { face: 'F1', i: 0, n: 1, at: [0, 0, 0] as [number, number, number] };
const edgeRef = { a: 'E1', b: 'E2', i: 0, n: 1, at: [0, 0, 0] as [number, number, number] };
const featureBase = { id: 'f1', kind: 'solid', sketch: rectangleSketch(), op: defaultCadOperation('extrude'), plane: { base: 'XY', offset: 0 }, mode: 'add' };

const features: CadFeature[] = [
  featureBase as CadFeature,
  { id: 'f2', kind: 'hole', face: faceRef, points: [[0, 0], [10, 0]], diameter: 5, depth: 8, through: false, head: 'counterbore', headDiameter: 9, headDepth: 2 } as CadFeature,
  { id: 'f3', kind: 'hole', face: faceRef, points: [[0, 0]], diameter: 3, depth: 4, through: true, head: 'plain', headDiameter: 6, headDepth: 1 } as CadFeature,
  { id: 'f4', kind: 'thread', face: faceRef, pitch: 1.5, depth: 1, left: false } as CadFeature,
  { id: 'f5', kind: 'round', edges: [edgeRef], size: 1 } as CadFeature,
  { id: 'f6', kind: 'bevel', edges: [edgeRef], size: 1 } as CadFeature,
  { id: 'f7', kind: 'shell', open: [faceRef], wall: 2 } as CadFeature,
  { id: 'f8', kind: 'pattern', source: 'f2', how: 'circle', axis: 'Z', count: 3, spacing: 8, angle: 360, center: [0, 0, 0] } as CadFeature,
  { id: 'f9', kind: 'combine', mode: 'cut', name: 'Other', features: [], matrix: [] } as CadFeature,
  { id: 'f10', kind: 'import', brep: 'BREP', source: 'part.step' } as CadFeature,
];

const savedWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const apiStub = new Proxy(
  {},
  {
    get(_target, key) {
      const name = String(key);
      if (name === 'openModels' || name === 'openSvg' || name === 'openGcode' || name === 'openScad') return async () => [];
      if (name === 'alertsInfo' || name === 'alertsSet') return async () => ({ on: false, server: 'https://ntfy.sh', topic: 'test', details: false });
      if (name === 'alertsTest') return async () => ({ ok: true });
      if (name === 'slicerDownloads') return async () => [];
      if (name === 'printerControl') return async () => ({ ok: true });
      if (name === 'pictureModel') return async () => ({ installed: false, sizeBytes: 0 });
      if (name.startsWith('on')) return () => () => {};
      return async () => ({ ok: true });
    },
  },
);

beforeAll(async () => {
  Object.defineProperty(globalThis, 'window', { value: { api: apiStub, addEventListener: () => {}, removeEventListener: () => {} }, configurable: true, writable: true });
  const wasm = await Module({
    locateFile: () => path.join(process.cwd(), 'node_modules/manifold-3d/manifold.wasm'),
  });
  wasm.setup();
  setKernel(wasm);
});

afterAll(() => {
  setStore();
  // Other test files share this store: give them the real slice actions again, in the live state and the SSR snapshot.
  const realSlice = { sliceNow: base.sliceNow, sliceAllPlates: base.sliceAllPlates };
  useStore.setState(realSlice);
  Object.assign(useStore.getInitialState() as unknown as Record<string, unknown>, realSlice);
  if (savedWindow) Object.defineProperty(globalThis, 'window', savedWindow);
  else delete (globalThis as { window?: unknown }).window;
});
beforeEach(() => setStore());
afterEach(() => setStore());

describe('renderer components render static markup', () => {
  const render = (name: string, element: ReactElement, expected?: string) => {
    handlers.length = 0;
    capturing = true;
    const html = renderToStaticMarkup(element);
    capturing = false;
    expect(() => renderToStaticMarkup(element)).not.toThrow();
    expect(typeof html).toBe('string');
    expect(html.length).toBeGreaterThan(0);
    if (expected) expect(html).toContain(expected);
    else expect(name.length).toBeGreaterThan(0);
    fireHandlers();
    return html;
  };

  test('empty, status and top-level panels', () => {
    render('EmptyHint', <EmptyHint />, 'Start with a model');
    render('StatusBar', <StatusBar onShortcuts={() => {}} onPreferences={() => {}} />, 'on the plate');
    setStore({ notice: { kind: 'error', text: 'Something failed' }, objects: [makeObject('Box', basePrimitive('box'))], selectedIds: ['Box-id'] });
    render('StatusBar', <StatusBar onShortcuts={() => {}} onPreferences={() => {}} />, 'Something failed');
    setStore({ notice: { kind: 'error', text: 'Box is outside the bed.', fix: { kind: 'place-on-bed', label: 'Move onto bed' } } });
    render('StatusBar', <StatusBar onShortcuts={() => {}} onPreferences={() => {}} />, 'Move onto bed');
    setStore({
      objects: [{ ...makeObject('Box', basePrimitive('box')), position: [250, 110, 0] }],
      notice: {
        kind: 'warning',
        text: 'Box is off the print plate (220 × 220 × 250 mm).',
        source: 'off-plate',
        fix: { kind: 'place-on-bed', label: 'Move onto plate' },
      },
    });
    const offPlate = render('StatusBar', <StatusBar onShortcuts={() => {}} onPreferences={() => {}} />, 'off the print plate');
    expect(offPlate).toContain('statusbar notice warning');
    expect(offPlate).toContain('Move onto plate');
    setStore({
      notice: { kind: 'error', text: 'Box is outside the bed.', fix: { kind: 'place-on-bed', label: 'Move onto bed' } },
      busy: true,
      busyText: 'Moving the model…',
    });
    const fixing = render('StatusBar', <StatusBar onShortcuts={() => {}} onPreferences={() => {}} />, 'Moving the model…');
    expect(fixing).toContain('disabled=""');
    expect(fixing).not.toContain('Move onto bed');
    setStore({
      notice: null,
      busy: true,
      busyText: '',
      canCancelSlice: true,
      sliceProgress: { fraction: 0.42, label: 'Slicing layer 21 of 50' },
    });
    const slicing = render('StatusBar', <StatusBar onShortcuts={() => {}} onPreferences={() => {}} />, 'Slicing layer 21 of 50');
    expect(slicing).toContain('role="progressbar"');
    expect(slicing).toContain('42%');
    setStore({ busy: false, canCancelSlice: false, sliceProgress: null });
    setStore({ cadDraft: { objectId: null, edit: false, backdrop: [], step: featureBase } as CadDraft });
    render('StatusBar', <StatusBar onShortcuts={() => {}} onPreferences={() => {}} />, 'Drag the empty area');
    render('TransformOverlay', <TransformOverlay />, 'Transform');
    const box = makeObject('Box', basePrimitive('box'));
    setStore({ objects: [box], selectedId: box.id, selectedIds: [box.id] });
    render('TransformOverlay', <TransformOverlay />, 'Position (mm)');
    for (const mode of ['rotate', 'scale'] as const) {
      setStore({ objects: [box], selectedId: box.id, selectedIds: [box.id], gizmoMode: mode });
      render('TransformOverlay', <TransformOverlay />, mode === 'rotate' ? 'Rotation' : 'Size');
    }
    setStore({ objects: [box], selectedId: box.id, selectedIds: [box.id], tool: { kind: 'cut' }, gizmoMode: 'scale' });
    render('TransformOverlay', <TransformOverlay />, 'Size (mm)');
    expect(() => renderToStaticMarkup(<DropFiles />)).not.toThrow();
  });

  test('repair panel shows the status bar, check list and repair options', () => {
    const box = makeObject('Box', basePrimitive('box'));
    const report: MeshReport = {
      triangles: 12,
      vertices: 8,
      boundaryEdges: 0,
      holes: 0,
      nonManifoldEdges: 0,
      selfIntersections: 0,
      duplicateTriangles: 0,
      degenerateTriangles: 0,
      inconsistentEdges: 0,
      shells: 1,
      insideOut: false,
      watertight: true,
      normalsOk: true,
      ok: true,
    };
    setStore({
      objects: [box],
      selectedId: box.id,
      selectedIds: [box.id],
      repairStatus: {
        objectId: box.id,
        name: 'Box',
        phase: 'done',
        label: 'Mesh repaired.',
        fraction: 1,
        report,
        fixed: ['Holes filled: 2'],
      },
    });
    const html = render('RepairPanel', <RepairPanel open />, 'Repair mesh');
    expect(html).toContain('Mesh repaired.');
    expect(html).toContain('Holes filled: 2');
    expect(html).toContain('Closed surface');
    expect(html).toContain('Self-intersections');
    expect(html).toContain('Weld cracks');
    expect(html).toContain('Rebuild surface');
    setStore({
      objects: [box],
      selectedId: box.id,
      selectedIds: [box.id],
      repairStatus: { objectId: box.id, name: 'Box', phase: 'repairing', label: 'Repairing Box…', fraction: 0.5, report },
    });
    const running = render('RepairPanel', <RepairPanel open />, 'role="progressbar"');
    expect(running).toContain('50%');
    setStore({ repairStatus: null });
  });

  test('phone panels show the safe default and alert settings', () => {
    setStore({ phone: { on: true, links: ['http://100.64.1.2:8787/#test-key'], lanAllowed: false } });
    render('PhonePanel', <PhonePanel />, 'Tailscale');
    setStore({ phone: { on: true, links: ['http://192.168.1.20:8787/#key'], lanAllowed: true } });
    render('PhonePanel', <PhonePanel />, 'Use Tailscale only');
    setStore({ phoneAlerts: { on: false, server: 'https://ntfy.sh', topic: 'mesh-test', details: true } });
    render('PhoneAlertsPanel', <PhoneAlertsPanel />, 'Phone alerts');
    setStore({ phoneAlerts: { on: true, server: 'https://ntfy.sh', topic: 'mesh-test', details: false } });
    render('PhoneAlertsPanel', <PhoneAlertsPanel />, 'Send a test alert');
  });

  test('farm panels render with an empty farm and with data', () => {
    render('FarmStats', <FarmStats />, 'Statistics');
    render('FarmLibrary', <FarmLibrary />, 'G-code library');
    render('FarmQueue', <FarmQueue />, 'Queue');
    render('FarmPrinters', <FarmPrinters />, 'Printers');
    render('HistorySection', <HistorySection />, 'History');
    render('CareList', <CareList printer={printer} />, 'Maintenance');
    const job = {
      id: 'j1',
      fileId: 'lib1',
      fileName: 'cube.gcode',
      printerId: 'p1',
      printerName: 'Test printer',
      state: 'completed',
      startedAt: Date.now(),
      finishedAt: Date.now(),
      grams: 10,
      cost: 0.2,
      fileSize: 1000,
      plannedSec: 100,
      actualSec: 110,
    };
    setStore({
      printers: [printer],
      activePrinterId: 'p1',
      printerStatuses: {
        p1: {
          state: 'printing',
          busy: false,
          progress: 45,
          fileName: 'cube.gcode',
          nozzleTemp: 210,
          nozzleTarget: 210,
          bedTemp: 60,
          bedTarget: 60,
          layers: 100,
          layer: 45,
        },
      },
      printHistory: [job, { ...job, id: 'j2', state: 'error' }],
      printLibrary: [{ id: 'lib1', name: 'cube.gcode', savedAt: Date.now(), size: 12000, grams: 10, cost: 0.2 }],
      printQueue: [{ id: 'q1', fileId: 'lib1', fileName: 'cube.gcode', printerId: 'p1', grams: 10, madeFor: null, error: '' }],
      care: { p1: { hours: 120, tasks: [{ id: 't1', name: 'Nozzle', every: 100, doneAt: 0 }] } },
    } as Partial<AppState>);
    render('FarmStats', <FarmStats />, 'Success rate');
    render('FarmLibrary', <FarmLibrary />, 'cube.gcode');
    render('FarmQueue', <FarmQueue />, 'cube.gcode');
    render('FarmPrinters', <FarmPrinters />, 'cube.gcode');
    render('HistorySection', <HistorySection />, 'cube.gcode');
    render('CareList', <CareList printer={printer} />, 'Due now');
  });

  test('left-panel sections render in their active state', () => {
    render('OutcomesSection', <OutcomesSection active />, 'Fix this print');
    render('PreflightSection', <PreflightSection active />, 'Run checks');
    const layerBox = makeObject('Box', basePrimitive('box'));
    setStore({ objects: [layerBox], selectedId: null, selectedIds: [], mode: 'model', checkLayer: 50 });
    let layerHtml = render('PreflightSection', <PreflightSection active />, 'Whole model');
    expect(layerHtml).toContain('Z 10.00 mm');
    expect(layerHtml).toContain('Layer view height');
    setStore({ objects: [layerBox], selectedId: null, selectedIds: [], mode: 'preview', checkLayer: 50 });
    layerHtml = render('PreflightSection', <PreflightSection active />, 'Layer view is available in Model mode.');
    expect(layerHtml).not.toContain('Whole model');
    setStore();
    render('PaintSettings', <PaintSettings />, 'Brush radius');
    setStore({ paintFeature: 'seam', paintSupport: null, paintErase: false });
    render('PaintSettings', <PaintSettings />, 'Seam paint moves');
    setStore({ paintFeature: 'fuzzy', paintSupport: null, paintErase: false });
    render('PaintSettings', <PaintSettings />, 'Fuzzy skin paint');
    setStore({ paintSupport: 'enforce', paintFeature: null, paintErase: false });
    render('PaintSettings', <PaintSettings />, 'force support');
    setStore({ paintSupport: 'block', paintFeature: null, paintErase: false });
    render('PaintSettings', <PaintSettings />, 'block support');
    setStore({ paintSupport: null, paintFeature: null, paintErase: true });
    render('PaintSettings', <PaintSettings />, 'remove all paint');
    render('SupportSection', <SupportSection active />, 'Support');
    render('ShapeSection', <ShapeSection active />, 'Add shape');
    render('PartsSection', <PartsSection active />, 'Part library');
    render('CalibrationSection', <CalibrationSection active />, 'Calibration');
    render('TextSection', <TextSection active />, 'Text');
    setStore({ textFontId: 'font1', userFonts: [{ id: 'font1', name: 'My font', ext: 'ttf' }] });
    render('TextSection', <TextSection active />, 'Remove font');
    render('SvgSection', <SvgSection active />, 'SVG logo');
    render('OpenScadSection', <OpenScadSection />, 'OpenSCAD');
    render('DirectSettings', <DirectSettings />, 'Extrude / offset');
    render('SculptSettings', <SculptSettings />, 'Brush');
    render('CadSection', <CadSection />, 'CAD part');
    const box = makeObject('Box', basePrimitive('box'));
    setStore({ objects: [box], selectedId: box.id, selectedIds: [box.id] });
    render('CadSection', <CadSection />, 'Shell selected model');
  });

  test('outcomes, preview and simulation panels render with data', () => {
    const outcome = {
      id: 'o1',
      printerName: 'Test printer',
      fileName: 'cube.gcode',
      savedAt: Date.now(),
      state: 'failed' as const,
      failureHeight: 5,
      failureLayer: 25,
      totalLayers: 100,
      gcodeSize: 2048,
      settings: { ...DEFAULT_SETTINGS },
      spoolId: 'sp1',
      webcamFrame: 'data:image/png;base64,AA==',
      obicoAlert: true,
      notes: 'knocked loose',
    };
    setStore({ printOutcomes: [outcome], objects: [makeObject('Box', basePrimitive('box'))] });
    render('OutcomesSection', <OutcomesSection active />, 'Save failed outcome');
    render('PictureProblemRow', <PictureProblemRow outcome={outcome} seen="spaghetti" onSeen={() => {}} />, 'Loose filament');
    render('PictureProblemRow', <PictureProblemRow outcome={outcome} seen={null} onSeen={() => {}} />, 'What the picture shows');
    setStore({
      preview,
      previewLayer: 1,
      sliceStats: { layers: 2, filamentMm: 2000, filamentCm3: 1, timeSec: 120, extrudedMm: 100, travelMm: 50 },
      gcode: 'G1 X1 Y1',
      sliceWarnings: ['Thin wall'],
      simulating: true,
      simPlaying: true,
      simTime: 10,
      simTotal: 100,
      simSpeed: 10,
      showGhost: true,
    });
    render('PreviewPanel', <PreviewPanel />, 'Print simulation');
    setStore({ simSpeed: 37, showGhost: false, simPlaying: false });
    render('SimulationControls', <SimulationControls total={100} step={5} />, 'Play');
  });

  test('preview, settings and tool bars render', () => {
    setStore({ preview, previewLayer: 0, sliceStats: null, gcode: null, sliceWarnings: [], simulating: false });
    const idle = render('PreviewPanel', <PreviewPanel />, 'Preview');
    expect(idle).toContain('Starts at 10× speed.');
    expect(idle).toContain('Simulate print');
    setStore({ setupOpen: true, recovery: null });
    render('SlicerSetup', <SlicerSetup />, 'Set up slicing');
    setStore({
      setupOpen: true,
      recovery: null,
      detectedSlicers: [{ engine: 'orca', label: 'OrcaSlicer', path: '/Applications/OrcaSlicer.app' }],
      orcaPrinters: [{ vendor: 'Bambu', name: 'Bambu Lab A1' }],
      orcaOptions: { processes: ['0.20mm Standard'], filaments: ['PLA'] },
      settings: { ...DEFAULT_SETTINGS, engine: 'orca', orcaMachine: 'Bambu Lab A1' },
    } as Partial<AppState>);
    render('SlicerSetup', <SlicerSetup />, 'OrcaSlicer');
    render('RightPanel', <RightPanel collapsed={false} onToggle={() => {}} />, 'Slicer settings');
    setStore({ tool: { kind: 'paint' }, paintColor: '#e5484d', paintErase: false, paintSupport: null });
    render('ToolBar', <ToolBar />, 'Color');
  });

  test('tool bar modes render', () => {
    const box = makeObject('Box', basePrimitive('box'));
    setStore({ tool: { kind: 'measure' }, measurePoints: [[0, 0, 0]] });
    render('ToolBar', <ToolBar />, 'Clear');
    setStore({ tool: { kind: 'sketch' }, sketchPoints: [[0, 0], [10, 0], [10, 10]], sketchHeight: 5 });
    render('ToolBar', <ToolBar />, 'Extrude');
    setStore({ tool: { kind: 'layflat' } });
    render('ToolBar', <ToolBar />, 'lay it flat');
    setStore({ tool: { kind: 'direct' }, objects: [box], selectedId: box.id, directSelection: null });
    render('ToolBar', <ToolBar />, 'Click a flat face');
    setStore({
      tool: { kind: 'direct' },
      objects: [box],
      directSelection: { token: 1, objectId: box.id, objectName: 'Box', kind: 'face', faceTriangles: new Float32Array(9), normal: [0, 0, 1], point: [0, 0, 0], area: 100 },
    });
    render('ToolBar', <ToolBar />, 'Extrude face');
    setStore({
      tool: { kind: 'direct' },
      objects: [box],
      directSelection: {
        token: 2,
        objectId: box.id,
        objectName: 'Box',
        kind: 'face',
        faceTriangles: new Float32Array(9),
        normal: [0, 0, 1],
        point: [0, 0, 0],
        area: 100,
        faces: [
          { faceTriangles: new Float32Array(9), normal: [0, 0, 1], area: 50 },
          { faceTriangles: new Float32Array(9), normal: [0, 0, 1], area: 50 },
        ],
      },
    });
    render('ToolBar', <ToolBar />, 'Extrude faces');
    setStore({ tool: { kind: 'direct' }, objects: [box], directSelection: { token: 3, objectId: box.id, objectName: 'Box', kind: 'round', faceTriangles: new Float32Array(9), face: faceRef, radius: 5 } });
    render('ToolBar', <ToolBar />, 'Round face');
    const edge = { a: 'E1', b: 'E2', i: 0, n: 1, at: [0, 0, 0], line: [], convex: true, length: 5 };
    setStore({ tool: { kind: 'direct' }, objects: [box], directSelection: { token: 4, objectId: box.id, objectName: 'Box', kind: 'edge', edge, edges: [edge] } });
    render('ToolBar', <ToolBar />, 'Chamfer edge');
    setStore({ tool: { kind: 'direct' }, objects: [], directSelection: { token: 5, objectId: 'gone', objectName: 'Gone', kind: 'edge', edge: { ...edge, convex: false }, edges: [{ ...edge, convex: false }, { ...edge, convex: false }] } });
    render('ToolBar', <ToolBar />, 'inner edges');
    setStore({ tool: { kind: 'select', mode: 'objects' }, selectedIds: [box.id] });
    render('ToolBar', <ToolBar />, 'selected');
    setStore({ tool: { kind: 'select', mode: 'faces' }, directSelection: null });
    render('ToolBar', <ToolBar />, 'Drag a box over one model');
    setStore({ tool: { kind: 'boolean', shape: 'box', op: 'subtract' } });
    render('ToolBar', <ToolBar />, 'Subtract');
    setStore({ tool: { kind: 'blocker' } });
    render('ToolBar', <ToolBar />, 'Add blocker');
    setStore({ tool: { kind: 'cut', keep: 'both' }, cutJoint: 'dovetail', cutJointSize: 6, cutGap: 0.2 });
    render('ToolBar', <ToolBar />, 'Apply cut');
    setStore({ tool: { kind: 'cut', keep: 'pos' } });
    render('ToolBar', <ToolBar />, 'Keep +');
  });

  test('CAD history and step editors render across feature kinds', () => {
    const solidA = basePrimitive('box');
    const solidB = basePrimitive('box');
    const a = makeObject('PartA', solidA, features);
    const b = makeObject('PartB', solidB, [featureBase as CadFeature]);
    setStore({ objects: [a, b], selectedId: a.id, selectedIds: [a.id] });
    render('CadSection', <CadSection />, 'Steps of PartA');
    render('History', <History />, 'Add a step');
    render('AddStep', <AddStep />, 'Pick a face or edges');
    render('RepeatStep', <RepeatStep />, 'Repeat a step');
    render('CombineParts', <CombineParts />, 'Join or cut with another part');
    setStore({
      objects: [a, b],
      selectedId: a.id,
      directSelection: { token: 1, objectId: a.id, objectName: 'PartA', kind: 'face', faceTriangles: new Float32Array(9), normal: [0, 0, 1], point: [0, 0, 0], area: 100 },
      tool: { kind: 'direct' },
    });
    render('AddStep', <AddStep />, 'Add hole');
    setStore({
      objects: [a, b],
      selectedId: a.id,
      directSelection: { token: 2, objectId: a.id, objectName: 'PartA', kind: 'edge', edge: { a: 'E1', b: 'E2', i: 0, n: 1, at: [0, 0, 0], line: [], convex: true, length: 5 }, edges: [] } as unknown as AppState['directSelection'],
    });
    render('AddStep', <AddStep />, 'Round edges');
    setStore({
      objects: [a, b],
      selectedId: a.id,
      directSelection: { token: 3, objectId: a.id, objectName: 'PartA', kind: 'round', faceTriangles: new Float32Array(9), face: faceRef, radius: 5 },
    });
    render('AddStep', <AddStep />, 'Cut thread');
    for (const step of features) render('StepFields', <StepFields step={step} />);
    render('ModeButtons', <ModeButtons mode="add" onChange={() => {}} />, 'Join');
    render('PatternFields', <PatternFields value={{ how: 'row', axis: 'X', count: 3, spacing: 10, angle: 360 }} onChange={() => {}} />, 'In a row');
    render('PatternFields', <PatternFields value={{ how: 'circle', axis: 'Z', count: 4, spacing: 10, angle: 90 }} onChange={() => {}} />, 'Angle');
    const draft = { objectId: a.id, edit: false, backdrop: [], step: featureBase } as unknown as CadDraft;
    render('SketchStepFields', <SketchStepFields draft={draft} setStep={() => {}} />, 'Make it solid');
    render('SketchStepFields', <SketchStepFields draft={{ ...draft, objectId: null }} setStep={() => {}} />, 'Go the other way');
    render('OperationFields', <OperationFields op={defaultCadOperation('revolve')} onChange={() => {}} />);
    render('OperationFields', <OperationFields op={defaultCadOperation('sweep')} onChange={() => {}} />);
    render('OperationFields', <OperationFields op={{ ...defaultCadOperation('sweep'), path: 'arc' }} onChange={() => {}} />);
    render('OperationFields', <OperationFields op={{ ...defaultCadOperation('sweep'), path: 'helix' }} onChange={() => {}} />);
    render('OperationFields', <OperationFields op={defaultCadOperation('loft')} onChange={() => {}} />);
  });

  test('settings groups render with branches on', () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      engine: 'orca',
      adaptiveLayers: true,
      variableLayerHeight: true,
      layerHeightBands: [{ fromZ: 0, toZ: 10, layerHeight: 0.2 }],
      scarfSeam: true,
      polyholeCorrection: true,
      ironing: true,
      fuzzySkin: true,
      retract: true,
      wipeBeforeTravel: true,
      wipeOnRetract: true,
      raft: true,
      adhesion: 'brim',
      layerTempStep: 5,
      objectColors: true,
      extruderTemps: [200, 210],
      extruderFlows: [100, 100],
      extruderRetractions: [1, 1],
      startGcode: 'G28\nM104 S200',
      endGcode: 'M104 S0',
      orcaExtra: { wall_direction: 'cw', detect_thin_wall: '1', skirt_height: '2', infill_anchor: '400%', layer_change_gcode: 'M1' },
    };
    setStore({
      settings: settings as AppState['settings'],
      showAllSettings: true,
      orcaSettings: { wall_direction: 'ccw', detect_thin_wall: '0', skirt_height: '1', infill_anchor: '100%', layer_change_gcode: 'M2' },
    } as Partial<AppState>);
    render('CommonGroup', <CommonGroup detailsOpen={false} onDetails={() => {}} />, 'Common');
    render('PrinterGroup', <PrinterGroup active />, 'Printer');
    render('EngineGroup', <EngineGroup active />, 'Slicing engine');
    render('QualityGroup', <QualityGroup active />, 'Quality');
    render('StrengthGroup', <StrengthGroup active />, 'Strength');
    render('SupportGroup', <SupportGroup active />, 'Support and adhesion');
    render('SpeedGroup', <SpeedGroup active />, 'Speed');
    render('TemperatureGroup', <TemperatureGroup active />, 'Temperature');
    render('ColorSettings', <ColorSettings />, 'Print sequence');
    render('AdvancedGroup', <AdvancedGroup active />, 'Advanced');
    const slicesBefore = sliceCalls;
    render('ResinGroup', <ResinGroup active />, 'Resin');
    // The Slice resin job button calls the test stub, so no real slice can outlive this test.
    expect(sliceCalls).toBe(slicesBefore + 1);
    expect(useStore.getState().busy).toBe(false);
    for (const part of ['quality', 'strength', 'support', 'speed', 'temperature', 'advanced'] as const) {
      expect(typeof renderToStaticMarkup(<OrcaExtras part={part} />)).toBe('string');
    }
  });

  test('printer extras and controls render across printer kinds', () => {
    const value = {
      model: 'Bambu Lab A1 0.4 nozzle',
      serial: 'ABC123',
      bambuMode: 'developer' as const,
      bambuTray: '0' as const,
      failureWatch: true,
      autoClear: 'gcode' as const,
      clearGcode: 'G28',
      clearBedTemp: 30,
      clearWaitSec: 60,
    };
    expect(extrasOf(printer)).toBeDefined();
    expect(extrasToConfig('octoprint', value)).toMatchObject({ model: value.model, autoClear: 'gcode' });
    expect(extrasToConfig('bambu', value)).toMatchObject({ serial: 'ABC123', bambuMode: 'developer', bambuTray: '0' });
    expect(extrasProblem('octoprint', 'key', { ...value, failureWatch: false, autoClear: undefined })).toBe('');
    expect(extrasProblem('bambu', 'key', value)).toBe('');
    expect(extrasProblem('bambu', '', { ...value, serial: '' })).toContain('serial');
    expect(extrasProblem('bambu', '', { ...value, model: '' })).toContain('model');
    expect(extrasProblem('bambu', '', value)).toContain('access code');
    setStore({ failureModel: { installed: true, sizeBytes: 1_500_000 }, failureModelPart: null });
    render('PrinterExtras', <PrinterExtras kind="bambu" value={value} onChange={() => {}} />, 'Serial number');
    setStore({ failureModel: { installed: true, sizeBytes: 1_500_000 }, failureModelPart: 0.5, upgrade: undefined } as Partial<AppState>);
    render('PrinterExtras', <PrinterExtras kind="octoprint" value={{ ...value, autoClear: undefined }} onChange={() => {}} />, 'Printer model');
    setStore({ failureModel: { installed: false, sizeBytes: 900_000 }, failureModelPart: null });
    render('PrinterExtras', <PrinterExtras kind="octoprint" value={{ ...value, failureWatch: true, autoClear: undefined }} onChange={() => {}} />, 'Download the detection model');
    setStore({ failureModel: null, failureModelPart: null });
    render('PrinterExtras', <PrinterExtras kind="octoprint" value={value} onChange={() => {}} />, 'Automatic bed clearing');
    render('PrinterControls', <PrinterControls printer={printer} />, 'Nozzle');
    setStore({
      printerStatuses: { p1: { state: 'printing', busy: false, nozzleTemp: 210, nozzleTarget: 210, bedTemp: 60, bedTarget: 60 } as never },
    });
    render('PrinterControls', <PrinterControls printer={{ ...printer, kind: 'octoprint' }} />, 'A print is active');
    render('PrinterControls', <PrinterControls printer={{ ...printer, kind: 'prusalink' }} />, 'PrusaLink');
    render('PrinterControls', <PrinterControls printer={{ ...printer, kind: 'bambu' }} />, 'Bambu Lab');
  });

  test('emergency stop and update prompt show when they have a reason', () => {
    setStore({
      printers: [printer, { ...printer, id: 'p2', name: 'Second' }],
      activePrinterId: printer.id,
      seenBusy: { [printer.id]: true, p2: true },
      printerStatuses: {},
      printHistory: [],
    });
    render('EmergencyStop', <EmergencyStop />, 'Emergency stop');
    setStore({
      updatePrompt: { version: '0.9.0', currentVersion: '0.8.5' },
      recovery: null,
      updateInfo: {
        ok: true,
        currentVersion: '0.8.5',
        latestVersion: '0.9.0',
        notes: '**Fixed**\n- A clean line',
        asset: { url: 'https://example.test/MeshSlice.exe', sha256: 'a'.repeat(64) },
        platform: 'win-x64',
      },
      updateDownloading: false,
    });
    const promptHtml = render('UpdatePrompt', <UpdatePrompt />, 'Install update');
    // Release notes show as clean text, not raw markdown.
    expect(promptHtml).not.toContain('**');
    expect(promptHtml).toContain('Fixed');
    expect(promptHtml).toContain('A clean line');
    expect(promptHtml).toContain('release-note-item');
    setStore({
      updatePrompt: { version: '0.9.0', currentVersion: '0.8.5' },
      recovery: null,
      updateInfo: { ok: true, currentVersion: '0.8.5', latestVersion: '0.9.0', asset: null, platform: 'linux-x64' },
      updateDownloading: false,
    });
    render('UpdatePrompt', <UpdatePrompt />, 'Close');
    setStore({
      updatePrompt: { version: '0.9.0', currentVersion: '0.8.5' },
      recovery: null,
      updateInfo: { ok: true, currentVersion: '0.8.5', latestVersion: '0.9.0', asset: { url: 'https://example.test/MeshSlice.exe', sha256: 'a'.repeat(64) } },
      updateDownloading: true,
      updateProgress: { received: 5, total: 10 },
    });
    render('UpdatePrompt', <UpdatePrompt />, 'Downloading');
  });
});
