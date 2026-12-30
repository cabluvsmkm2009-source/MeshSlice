import type { BoolOp, ShapeKind, Tool } from '../../store';
import type { ToolIconName } from '../../tool-icons';

export type ModelAction = 'hollow' | 'round' | 'chamfer' | 'combine' | 'pattern' | 'bedfit';

/** Icon tiles in the Edit model grid that open a small settings box below the grid. */
export const MODEL_ACTIONS: { id: ModelAction; label: string; title: string; icon: ToolIconName }[] = [
  { id: 'hollow', label: 'Hollow', title: 'Remove the inside, keep a wall and add drain holes', icon: 'hollow' },
  { id: 'round', label: 'Round', title: 'Round the sharp outer edges', icon: 'round' },
  { id: 'chamfer', label: 'Chamfer', title: 'Cut the sharp outer edges at 45 degrees', icon: 'chamfer' },
  { id: 'combine', label: 'Combine', title: 'Combine the model with a shape or a second model on the plate', icon: 'combine' },
  { id: 'pattern', label: 'Pattern', title: 'Add copies of the model in a row or a ring around the plate middle', icon: 'pattern' },
  { id: 'bedfit', label: 'Fit to bed', title: 'Cut a model that is too big for the bed into parts that fit', icon: 'bedfit' },
];

export type ToolKind = 'select' | 'layflat' | 'measure' | 'sketch' | 'paint' | 'direct' | 'sculpt';

/** Icon tiles in the Tools section: one for each tool. Click a tool to turn it on; click it again to stop it. */
export const RAIL_TOOLS: {
  id: ToolKind;
  label: string;
  title: string;
  icon: ToolIconName;
  needsModel: boolean;
  tool: NonNullable<Tool>;
}[] = [
  {
    id: 'select',
    label: 'Select',
    title: 'Drag a box to select objects, faces or edges',
    icon: 'select',
    needsModel: false,
    tool: { kind: 'select', mode: 'objects' },
  },
  {
    id: 'layflat',
    label: 'Lay flat',
    title: 'Click a face on a model to set that face on the bed',
    icon: 'layflat',
    needsModel: true,
    tool: { kind: 'layflat' },
  },
  {
    id: 'measure',
    label: 'Measure',
    title: 'Click two points to measure the distance between them',
    icon: 'measure',
    needsModel: false,
    tool: { kind: 'measure' },
  },
  {
    id: 'sketch',
    label: 'Sketch & extrude',
    title: 'Click corners on the bed, then extrude a solid',
    icon: 'sketch',
    needsModel: false,
    tool: { kind: 'sketch' },
  },
  {
    id: 'paint',
    label: 'Paint',
    title: 'Click or drag on a model to paint it',
    icon: 'paint',
    needsModel: true,
    tool: { kind: 'paint', erase: false },
  },
  {
    id: 'direct',
    label: 'Face & edge',
    title: 'Click a face to extrude it, or an edge to chamfer or round it',
    icon: 'direct',
    needsModel: true,
    tool: { kind: 'direct' },
  },
  {
    id: 'sculpt',
    label: 'Sculpt',
    title: 'Voxel remesh the model, then drag on it with a brush',
    icon: 'smooth',
    needsModel: true,
    tool: { kind: 'sculpt' },
  },
];

export const SHAPES: ShapeKind[] = ['box', 'cylinder', 'sphere', 'cone'];

export const OPS: { id: BoolOp; label: string }[] = [
  { id: 'add', label: 'Union' },
  { id: 'subtract', label: 'Subtract' },
  { id: 'intersect', label: 'Intersect' },
];

export type MenuGroupId = 'scene' | 'add' | 'edit' | 'cad';

export type MenuItemId =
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
  | 'preflight'
  | 'compare'
  | 'fix-print'
  | 'features'
  | 'object-settings'
  | 'height-ranges'
  | 'cad'
  | 'assembly'
  | 'configs'
  | 'drawing'
  | 'simulation'
  | 'generative';

/** Group tiles of the left menu, like the settings tiles on the right: one group opens at a time. */
export const MENU_GROUPS: { id: MenuGroupId; label: string; title: string; items: { id: MenuItemId; label: string; title: string }[] }[] = [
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
      { id: 'preflight', label: 'Checks', title: 'Check thin walls, overhangs, sharp edges and mesh problems before slicing' },
      { id: 'compare', label: 'Compare', title: 'Slice Compare: current settings next to alternate settings' },
      { id: 'fix-print', label: 'Fix print', title: 'Saved print outcomes with concrete fixes and reslice' },
    ],
  },
  {
    id: 'cad',
    label: 'CAD',
    title: 'Sketches, solids, joints, drawings and simulation',
    items: [
      { id: 'cad', label: 'Sketch', title: 'CAD parts with true curves: sketches, holes, rounded edges and an editable list of steps' },
      { id: 'assembly', label: 'Joints', title: 'Fixed, distance and angle assembly joints' },
      { id: 'configs', label: 'Configs', title: 'Save and apply model configurations' },
      { id: 'drawing', label: 'Drawing', title: 'Export a drawing SVG and STEP' },
      { id: 'simulation', label: 'Simulation', title: 'Beam stress, sag and safety factor check' },
      { id: 'generative', label: 'Generative', title: 'Make a shelled, lightened concept' },
    ],
  },
];
