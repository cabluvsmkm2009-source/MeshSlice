// The window itself: messages, questions, theme, setup, helper programs and updates.
import type { ExternalEngine, SliceEngine } from '../../core/types';
import type { ExternalSlicer, SlicerDownloadInfo, SlicerDownloadProgress, UpdateCheckResult, UpdateProgress } from '../../shared/api';
import type { Theme } from '../theme';

export interface Notice {
  kind: 'info' | 'error';
  text: string;
}

/** One question on screen, asked with ask(). */
export interface Question {
  title: string;
  text: string;
  /** What the button does, in its own words, such as "Delete spool". */
  action: string;
  /** For something that stops a print or cannot be undone. */
  danger?: boolean;
  /** Something to know, not to choose: only one button. */
  info?: boolean;
  /** Label of the "no" button. "Go back" when not set. */
  cancel?: string;
  /** A second choice that is neither yes nor no, such as "Close" beside "Send to taskbar". */
  other?: { label: string; danger?: boolean; run: () => void };
  answer: (yes: boolean) => void;
}

export interface AppShellState {
  /** The slicer setup window is open. */
  setupOpen: boolean;
  /** The setup window was answered once, so it does not open by itself again. */
  setupSeen: boolean;
  /** Dark or light window colors. */
  theme: Theme;
  busy: boolean;
  /** Text shown in the busy overlay while a shape operation runs. Empty for slicing. */
  busyText: string;
  notice: Notice | null;
  detectedSlicers: ExternalSlicer[];
  /** Official downloads that work on this system. */
  slicerDownloads: SlicerDownloadInfo[];
  /** Progress of a running slicer download; null when none runs. */
  slicerProgress: SlicerDownloadProgress | null;
  /** Path of the OpenSCAD program ('' when not set). */
  openScadPath: string;
  /** Parameter overrides for OpenSCAD renders, for example "size=30; holes=4". */
  openScadParams: string;
  /** Version text from the last OpenSCAD check; '' when not found or not checked. */
  openScadVersion: string;
  /** True after an OpenSCAD check ran for the current path. */
  openScadChecked: boolean;
  /** Address of the update feed (latest.json), or '' when not set. */
  updateFeedUrl: string;
  /** Check the update feed when MeshSlice starts. */
  updateAutoCheck: boolean;
  /** Answer of the last update check; null before the first check. */
  updateInfo: UpdateCheckResult | null;
  updateChecking: boolean;
  updateDownloading: boolean;
  updateProgress: UpdateProgress | null;
  /** Update file that was downloaded and verified, ready to install. */
  downloadedUpdate: { filePath: string; version: string } | null;
  /** Text from the last install try (for example the file path in a dev copy). */
  updateInstallMessage: string;
  /** New version found by the start check; the app asks if the user wants to install it. */
  updatePrompt: { version: string; currentVersion: string } | null;
  /** The question on screen, asked with ask(). */
  question: Question | null;

  setNotice: (n: Notice | null) => void;
  setTheme: (theme: Theme) => void;
  openSetup: () => void;
  /** Close the setup window; the engine becomes the chosen one. */
  finishSetup: (engine?: SliceEngine) => void;
  detectSlicers: () => Promise<void>;
  loadSlicerDownloads: () => Promise<void>;
  setOpenScadPath: (path: string) => void;
  setOpenScadParams: (params: string) => void;
  /** Check the OpenSCAD program path (or the usual install places) and remember what was found. */
  detectOpenScad: () => Promise<void>;
  /** Find OpenSCAD and tell the user what happened. */
  findOpenScad: () => Promise<void>;
  setUpdateFeedUrl: (url: string) => void;
  setUpdateAutoCheck: (on: boolean) => void;
  /** Read the update feed. silent hides errors and the "up to date" notice (start check). */
  checkForUpdate: (silent?: boolean) => Promise<void>;
  /** Download the update found by the last check. */
  downloadUpdate: () => Promise<void>;
  /** Start the downloaded update installer and close the app. */
  installDownloadedUpdate: () => Promise<void>;
  /** Close the start-up "update available" prompt. */
  dismissUpdatePrompt: () => void;
  downloadSlicer: (engine: ExternalEngine) => Promise<void>;
}
