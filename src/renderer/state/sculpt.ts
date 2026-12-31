// The sculpt tool.
import type { SculptBrush } from '../../core/sculpt';
import type { Vec3 } from '../../core/types';

/** A saved sculpt shape that can be shown or hidden. */
export interface SculptDetailLayer {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
}

/** One pointer event from the 3D view while the sculpt tool is on. Points are in plate coordinates. */
export interface SculptPointer {
  phase: 'start' | 'move' | 'end';
  point: Vec3 | null;
  normal: Vec3 | null;
  /** Drag vector in mm for the Grab brush. */
  delta: Vec3 | null;
}

export interface SculptState {
  /** Active brush of the sculpt tool. */
  sculptBrush: SculptBrush;
  /** Brush radius of the sculpt tool in mm. */
  sculptRadius: number;
  /** Brush strength of the sculpt tool (-1 to 1). Negative strength pushes in for Inflate and Pinch. */
  sculptStrength: number;
  /** Voxel size of the sculpt remesh in mm (0.5 to 20). */
  sculptVoxel: number;
  /** Mirror axis of sculpt strokes: off, X, Y or Z. */
  sculptSymmetry: 'off' | 'x' | 'y' | 'z';
  /** Remesh at a finer voxel after a stroke when the brush needs more detail. */
  sculptDynamic: boolean;
  /** Detail layers of the active sculpt session. */
  sculptLayers: SculptDetailLayer[];
  /** Number of grid samples that currently have mask paint. */
  sculptMasked: number;

  /** Pick the active sculpt brush. */
  setSculptBrush: (b: SculptBrush) => void;
  /** Set the sculpt brush radius in mm (1 to 200). */
  setSculptRadius: (v: number) => void;
  /** Set the sculpt brush strength (-1 to 1). */
  setSculptStrength: (v: number) => void;
  /** Set the voxel size in mm for the next voxel remesh (0.5 to 20). */
  setSculptVoxel: (v: number) => void;
  /** Voxel remesh the sculpted model again at the current voxel size. */
  remeshSculpt: () => void;
  /** Pointer event from the 3D view in sculpt mode: one dab or a grab drag. */
  sculptPointer: (p: SculptPointer) => void;
  /** Set the sculpt symmetry axis. */
  setSculptSymmetry: (axis: 'off' | 'x' | 'y' | 'z') => void;
  /** Turn dynamic topology (stroke-end refinements) on or off. */
  setSculptDynamic: (on: boolean) => void;
  /** Save the current sculpt shape as a detail layer that can be shown or hidden. */
  captureSculptLayer: () => void;
  setSculptLayerVisible: (id: string, visible: boolean) => void;
  setSculptLayerOpacity: (id: string, opacity: number) => void;
  removeSculptLayer: (id: string) => void;
  /** Clear or invert the sculpt mask. */
  clearSculptMask: () => void;
  invertSculptMask: () => void;
}
