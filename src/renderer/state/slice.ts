// Slicing, the checks before it, comparisons and exports.
import type { CompareResult } from '../../core/compare';
import type { GcodeFileCompare } from '../../core/gcodeFile';
import type { ParsedGcode } from '../../core/parseGcode';
import type { AnalysisMapKind, PreflightKind, PreflightMap, PreflightReport } from '../../core/preflight';
import type { SliceStats } from '../../core/slicer';
import type { PrintSettings, SliceEngine, Vec3 } from '../../core/types';
import type { ResinJob } from '../slice-plate';
import type { SceneObject } from './scene';

/** A finished slice of one plate. It counts only while the plate still has these models and settings. */
export interface PlateSlice {
  objects: SceneObject[];
  settings: PrintSettings;
  gcode: string | null;
  resinJob: ResinJob | null;
  preview: ParsedGcode | null;
  stats: SliceStats | null;
  source: string | null;
  warnings: string[];
  grams: number | null;
}

/** A pre-slice warning point in world space, shown on the model. */
export interface PreflightMarker {
  kind: PreflightKind;
  point: Vec3;
}

export interface SliceState {
  gcode: string | null;
  sliceStats: SliceStats | null;
  sliceSource: string | null;
  /** Warnings the slicer gave about the plate shown in the preview. */
  sliceWarnings: string[];
  /** The slice that runs now can be stopped with cancelSlice. */
  canCancelSlice: boolean;
  /** Result of the last pre-slice check. */
  preflight: PreflightReport | null;
  /** Warning points of the last pre-slice check, shown on the model. */
  preflightMarkers: PreflightMarker[];
  /** Analysis map shown over the models: overhang map, wall thickness map or none. */
  preflightMap: AnalysisMapKind | 'none';
  /** Colored triangles of the active analysis map. */
  preflightMapData: PreflightMap | null;
  /** Answer of the last Slice Compare: current settings next to an alternate settings set. */
  sliceCompare: CompareResult | null;
  /** Answer of the last G-code file comparison: two files from any slicer. */
  gcodeCompare: GcodeFileCompare | null;
  /** Last resin mask job made by the resin slicer. */
  resinJob: ResinJob | null;
  /** Finished slices by plate, for as long as the plate stays as it was. */
  plateSlices: Record<string, PlateSlice>;

  /** Check visible models before slicing: thin walls, overhangs, sharp edges, self-intersections and mesh defects. */
  runPreflight: () => Promise<void>;
  /** Slice the plate with the current settings and with changed settings, and compare the results. */
  runSliceCompare: (patch: Partial<PrintSettings>, label?: string) => Promise<void>;
  /** Open a .gcode file from any slicer in the preview. */
  openGcodeFile: () => Promise<void>;
  /** Pick two .gcode files and compare their size, filament, layers and time. */
  compareGcodeFiles: () => Promise<void>;
  /** Slice the plate, with another engine than the chosen one when given. */
  sliceNow: (engine?: SliceEngine) => Promise<void>;
  /** Stop the slice that runs now. Plates that are finished stay. */
  cancelSlice: () => void;
  /** Slice every plate that has models. True when all of them worked. */
  sliceAllPlates: () => Promise<boolean>;
  /** Slice what is still missing, then save one file for each plate. */
  exportAllPlates: () => Promise<void>;
  exportModelStl: () => Promise<void>;
  exportModelObj: () => Promise<void>;
  exportModel3mf: () => Promise<void>;
  exportSelectedFiles: () => Promise<void>;
  exportGcode: () => Promise<void>;
  exportResinJob: () => Promise<void>;
  /** Show an overhang map, a wall-thickness map, or no map over the models. */
  setPreflightMap: (kind: AnalysisMapKind | 'none') => void;
}
