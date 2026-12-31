// CAD parts, the sketch editor, assemblies and drawings.
import type { CadOperation } from '../../core/cad';
import type { FeatureOf, SolidMode } from '../../core/cadPart';
import type { AssemblyJoint, Configuration, GenerativeOptions, JointKind } from '../../core/engineering';
import type { Pt2, Sketch } from '../../core/sketch';

/** The sketch step that is open in the sketch editor. */
export interface CadDraft {
  /** Object the step belongs to. null makes a new part. */
  objectId: string | null;
  step: FeatureOf<'solid'>;
  /** True for a step that is already in the history. */
  edit: boolean;
  /** Outline of the face the sketch lies on, as lines in sketch coordinates. */
  backdrop: Pt2[][];
}

/** New step made from the picked face or edges. */
export type CadStepRequest =
  | { kind: 'round'; size: number }
  | { kind: 'bevel'; size: number }
  | { kind: 'shell'; wall: number; open: boolean }
  | Pick<FeatureOf<'thread'>, 'kind' | 'pitch' | 'depth' | 'left'>
  | Pick<FeatureOf<'pattern'>, 'kind' | 'source' | 'how' | 'axis' | 'count' | 'spacing' | 'angle'>
  /** Another CAD part on the plate. keep leaves it there too. */
  | { kind: 'combine'; mode: SolidMode; otherId: string; keep: boolean }
  | Pick<FeatureOf<'hole'>, 'kind' | 'diameter' | 'depth' | 'through' | 'head' | 'headDiameter' | 'headDepth'>;

export interface CadState {
  /** Sketch for the next new CAD part. Saved with the project, so unfinished work is not lost. */
  sketch: Sketch;
  /** Operation for the next new CAD part. */
  cadOp: CadOperation;
  /** Sketch step that is open in the sketch editor. */
  cadDraft: CadDraft | null;
  /** True while the CAD engine works. */
  cadBusy: boolean;
  /** The last CAD change that failed. featureId marks the step in the history. */
  cadError: { objectId: string | null; featureId?: string; text: string } | null;
  /** Assembly joints that move the driven object from its anchor. */
  joints: AssemblyJoint[];
  /** Saved object configurations (position, rotation, scale, color, visibility). */
  configurations: Configuration[];

  /** Open the sketch editor: for a new part, for a new step on the picked face, or for a step of the history. */
  openSketch: (target: 'new' | 'face' | { featureId: string }) => Promise<void>;
  /** Change the step in the sketch editor. */
  setDraft: (patch: Partial<CadDraft['step']>) => void;
  /** Close the sketch editor without building. */
  closeSketch: () => void;
  /** Build the step in the sketch editor. The editor stays open when it fails. */
  finishSketch: () => Promise<void>;
  /** Add a step: from the picked face or edges, a pattern of an earlier step, or another CAD part. */
  addCadStep: (req: CadStepRequest) => Promise<void>;
  /** Change values of one step and rebuild the part. */
  changeCadStep: (featureId: string, patch: Record<string, unknown>) => Promise<void>;
  removeCadStep: (featureId: string) => Promise<void>;
  /** Go back to the shape of the CAD history after another tool changed the model. */
  restoreCad: () => Promise<void>;
  /** Shell the selected model with a wall in mm; openTop removes its top wall. */
  shellSelected: (wall: number, openTop: boolean) => void;
  /** Add a threaded rod or nut as a new model. */
  addThread: (opts: { diameter: number; pitch: number; length: number; depth: number; internal: boolean; wall?: number }) => void;
  /** Export the chosen models as STEP AP214. CAD parts keep their true curves; other models get flat faces. */
  exportModelStep: () => Promise<void>;
  /** Export a three-view drawing with overall dimensions as SVG. */
  exportDrawingSvg: () => Promise<void>;
  /** Add an assembly joint and solve the assembly. */
  addJoint: (kind: JointKind, a: string, b: string, value: number) => void;
  removeJoint: (id: string) => void;
  /** Move driven objects to satisfy the joint list. */
  solveJoints: () => void;
  /** Save the current object transforms as a named configuration. */
  captureConfig: (name: string) => void;
  applyConfig: (id: string) => void;
  removeConfig: (id: string) => void;
  /** Make a shelled, lightened concept from the selected model. */
  generativeDesign: (opts: GenerativeOptions) => void;
}
