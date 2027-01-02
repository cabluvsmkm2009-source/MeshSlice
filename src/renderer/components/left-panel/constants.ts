import type { BoolOp, ShapeKind, Tool } from '../../store';
import type { ToolIconName } from '../../tool-icons';

export type ModelAction = 'hollow' | 'edges' | 'combine' | 'pattern' | 'bedfit' | 'repair';

/** Icon tiles in the Edit model grid that open a small settings box below the grid. */
export const MODEL_ACTIONS: { id: ModelAction; label: string; title: string; icon: ToolIconName }[] = [
  { id: 'hollow', label: 'Hollow', title: 'Remove the inside, keep a wall and add drain holes', icon: 'hollow' },
  { id: 'edges', label: 'Round edges', title: 'Round or chamfer all sharp outer edges', icon: 'round' },
  { id: 'combine', label: 'Combine', title: 'Combine the model with a shape or a second model on the plate', icon: 'combine' },
  { id: 'pattern', label: 'Pattern', title: 'Add copies of the model in a row or a ring around the plate middle', icon: 'pattern' },
  { id: 'bedfit', label: 'Cut to fit bed', title: 'Cut a model that is too big for the bed into parts that fit', icon: 'bedfit' },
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

export type MenuGroupId = 'add' | 'arrange' | 'edit' | 'cad';

export type MenuItemId =
  | 'shape'
  | 'parts'
  | 'calibration'
  | 'openscad'
  | 'text'
  | 'svg'
  | 'arrange'
  | 'tools'
  | 'edit-model'
  | 'support'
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
    id: 'arrange',
    label: 'Arrange',
    title: 'Place, turn, mirror and line up models',
    items: [{ id: 'arrange', label: 'Arrange', title: 'Drop, center, turn, mirror, align and space models' }],
  },
  {
    id: 'edit',
    label: 'Edit',
    title: 'Change the shape of a model',
    items: [
      { id: 'edit-model', label: 'Shape', title: 'Hollow, round, combine, cut, repair and more' },
      { id: 'tools', label: 'Tools', title: 'Select, measure, sketch, paint, face & edge and sculpt' },
      { id: 'support', label: 'Support', title: 'Choose where support goes and where it does not' },
    ],
  },
  {
    id: 'cad',
    label: 'CAD',
    title: 'Sketches, solids, joints, drawings and simulation',
    items: [
      { id: 'cad', label: 'Sketch', title: 'CAD parts with true curves: sketches, holes, rounded edges and an editable list of steps' },
      { id: 'assembly', label: 'Joints', title: 'Fixed, distance and angle assembly joints' },
      { id: 'configs', label: 'Versions', title: 'Save and apply versions of a model with other sizes' },
      { id: 'drawing', label: 'Drawing', title: 'Export a drawing SVG and STEP' },
      { id: 'simulation', label: 'Simulation', title: 'Beam stress, sag and safety factor check' },
      { id: 'generative', label: 'Generative', title: 'Make a shelled, lightened concept' },
    ],
  },
];
