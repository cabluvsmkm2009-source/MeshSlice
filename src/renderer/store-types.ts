// The state of the store, joined from one part for each area. A new field goes into the file of its area in state/.
import type { PlateState } from './state/plate';
import type { ToolState } from './state/tools';
import type { DirectState } from './state/direct';
import type { SculptState } from './state/sculpt';
import type { CadState } from './state/cad';
import type { SettingsState } from './state/settings';
import type { SliceState } from './state/slice';
import type { PreviewState } from './state/preview';
import type { PrintState } from './state/print';
import type { FarmState } from './state/farm';
import type { AppShellState } from './state/app';

export interface AppState
  extends PlateState,
    ToolState,
    DirectState,
    SculptState,
    CadState,
    SettingsState,
    SliceState,
    PreviewState,
    PrintState,
    FarmState,
    AppShellState {}

export type { DirectFeature, PendingXform, PlateRecord, SceneObject, Snapshot, TransformUpdate } from './state/scene';
export type { GizmoMode, PatternOptions, SelectMode } from './state/plate';
export type { BoolOp, CutKeep, Tool } from './state/tools';
export type { DirectEditOp, DirectSelection, FlatFacePick } from './state/direct';
export type { SculptDetailLayer, SculptPointer } from './state/sculpt';
export type { CadDraft, CadStepRequest } from './state/cad';
export type { PlateSlice, PreflightMarker } from './state/slice';
export type { FailureNote, Sending } from './state/print';
export type { Notice } from './state/app';
export { DEG, PALETTE, plateUid, SIM_OFF, uid } from './state/values';
