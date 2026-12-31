// The layer preview and the print simulation.
import type { ParsedGcode } from '../../core/parseGcode';
import type { Feature } from '../../core/types';

export interface PreviewState {
  mode: 'model' | 'preview';
  preview: ParsedGcode | null;
  previewLayer: number;
  /** Feature types (skirt, brim, travel, ...) hidden in the preview. */
  hiddenFeatures: Feature[];
  /** Show the dim outline of the path that is not printed yet during the print simulation. */
  showGhost: boolean;
  /** Print simulation: true while the simulation controls are active. */
  simulating: boolean;
  simPlaying: boolean;
  /** Simulated print time in seconds. */
  simTime: number;
  /** Total simulated print time in seconds. */
  simTotal: number;
  /** Playback speed: print seconds that pass per real second. */
  simSpeed: number;
  /** Show the outer wall start points in the preview. */
  showSeams: boolean;

  setMode: (m: 'model' | 'preview') => void;
  setShowSeams: (on: boolean) => void;
  setPreviewLayer: (n: number) => void;
  /** Start the print simulation from the first layer and play it. */
  startSimulation: () => void;
  /** Stop the simulation and show the full preview again. */
  stopSimulation: () => void;
  setSimPlaying: (playing: boolean) => void;
  setSimSpeed: (speed: number) => void;
  /** Jump to a print time in seconds (0..simTotal). */
  seekSimulation: (timeSec: number) => void;
  /** Move the simulated time by a number of seconds (negative = back). */
  stepSimulation: (deltaSec: number) => void;
  /** Advance the simulation while it plays; dt is real elapsed seconds. */
  advanceSimulation: (dtSec: number) => void;
  /** Show or hide one feature type in the preview. */
  toggleFeature: (f: Feature) => void;
  setShowGhost: (v: boolean) => void;
}
