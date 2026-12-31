export type PrinterKind = 'octoprint' | 'moonraker' | 'prusalink' | 'bambu';

/** Printer tokens kept encrypted by the operating system keychain, not in page storage. */
export interface PrinterSecrets {
  /** When saving: left out means "keep what is saved", empty means "a person cleared it". */
  apiKey?: string;
  obicoToken?: string;
  /** When loading: keys are saved for this printer, but the keychain did not open them. */
  unreadable?: boolean;
}

export interface SecretSaveResult {
  ok: boolean;
  error?: string;
}
export interface PrinterConfig {
  id: string;
  name: string;
  kind: PrinterKind;
  /** Base address, e.g. http://octopi.local or http://klipper.local:7125 */
  url: string;
  /** OctoPrint API key. Optional for Moonraker: needed only behind a proxy or with untrusted clients. */
  apiKey: string;
  /**
   * Camera snapshot address, e.g. http://octopi.local/webcam/?action=snapshot or /webcam/?action=snapshot.
   * Empty means the default /webcam/?action=snapshot on the printer address.
   */
  webcamUrl?: string;
  /**
   * Live camera stream address (MJPEG, for example /webcam/?action=stream). Optional.
   * The stream is shown directly in the app; it must not need the API key header.
   */
  webcamStreamUrl?: string;
  /** Obico server address (default https://app.obico.io). Empty when the printer is not linked to Obico. */
  obicoUrl?: string;
  /** Obico API token (OAuth access token or API key). */
  obicoToken?: string;
  /** Id of the linked printer in the Obico account. */
  obicoPrinterId?: string;
  /** Spoolman server address (default http://spoolman.local:7912 when a spool is linked). */
  spoolmanUrl?: string;
  /** Id of the Spoolman spool loaded in the printer. Empty when the printer is not linked to Spoolman. */
  spoolmanSpoolId?: string;
  /** Id of the MeshSlice spool loaded in the printer. Not used while a Spoolman spool is linked. */
  spoolId?: string;
  /** Printer profile name, for example "Bambu Lab A1 0.4 nozzle". Files for another model are refused. */
  model?: string;
  /** Bambu Lab: serial number of the printer. The LAN access code is kept as apiKey. */
  serial?: string;
  /**
   * Bambu Lab: how prints start. 'connect' hands the file to the Bambu Connect app, where a person
   * starts it. 'developer' starts it directly and needs Developer Mode on the printer.
   */
  bambuMode?: 'connect' | 'developer';
  /** Bambu Lab: filament source for a direct start: the external spool, or AMS slot 0 to 3. */
  bambuTray?: 'external' | '0' | '1' | '2' | '3';
  /** Check the camera for a failed print and pause it. */
  failureWatch?: boolean;
  /** The printer has hardware that removes the finished print: by the end G-code of the file, or by clearGcode. */
  autoClear?: 'file' | 'gcode';
  clearGcode?: string;
  /** Bed temperature at or below which clearGcode is sent, in degrees C. */
  clearBedTemp?: number;
  /** Seconds to wait after clearGcode before the bed counts as clear. */
  clearWaitSec?: number;
}

/** One spool from a Spoolman server, as shown in the spool list. */
export interface SpoolmanSpoolSummary {
  id: string;
  /** Filament name, for example "PLA Galaxy Black · Prusament". */
  name: string;
  material: string;
  /** Six hex digits (no #), or '' when the filament has no color. */
  colorHex: string;
  /** Remaining filament in grams, null when Spoolman has no weights. */
  remainingWeight: number | null;
}

export interface SpoolmanListResult {
  ok: boolean;
  spools?: SpoolmanSpoolSummary[];
  error?: string;
}

export interface SpoolmanUseResult {
  ok: boolean;
  /** Remaining filament in grams after the use, null when Spoolman did not send it. */
  remainingWeight?: number | null;
  error?: string;
}

/** Spoolman data for the spool linked to the printer. */
export interface PrinterSpoolmanInfo {
  spoolId: string;
  name: string;
  colorHex: string;
  remainingWeight: number | null;
  error?: string;
}

/** One printer in an Obico account, as shown in the printer list. */
export interface ObicoPrinterSummary {
  id: string;
  name: string;
  /** True when the Obico plugin (OctoPrint) or agent (Klipper) of the printer is connected. */
  agentConnected: boolean;
}

export interface ObicoListResult {
  ok: boolean;
  printers?: ObicoPrinterSummary[];
  error?: string;
}

export type ObicoAction = 'mute' | 'acknowledge';

/** Obico AI failure detection state for the linked printer. */
export interface PrinterObicoInfo {
  /** True when Obico is actively watching the current print. */
  watching: boolean;
  /** Why Obico is not watching, for example "Printer is not actively printing". Empty while watching. */
  notWatchingReason: string;
  /** Failure risk score from Obico (0 to 1), null when Obico has none. */
  risk: number | null;
  /** True when Obico found a possible failure and no one acknowledged or muted it yet. */
  alerted: boolean;
  /** True when Obico paused the print because of a failure alert. */
  pausedByObico: boolean;
  /** True when alerts are muted for the rest of this print. */
  muted: boolean;
  /** True when the Obico plugin or agent of the printer is connected. */
  agentConnected: boolean;
  /** True when Obico has a current print for the printer. */
  printing: boolean;
  error?: string;
}

export interface PrinterWebcamResult {
  ok: boolean;
  /** The snapshot as a data URL (data:image/jpeg;base64,...). */
  dataUrl?: string;
  error?: string;
}

export interface PrinterTestResult {
  ok: boolean;
  version?: string;
  error?: string;
}

export type PrinterJobState = 'idle' | 'printing' | 'paused' | 'error' | 'offline';

/** One AMS slot as the Bambu Lab printer reports it. */
export interface BambuSlot {
  /** 0 to 15: four per AMS. */
  slot: number;
  material: string;
  /** Six hex digits, or ''. */
  colorHex: string;
  /** Filament left in percent. null when the printer does not know: it only knows Bambu Lab spools. */
  leftPercent: number | null;
}

export interface PrinterStatus {
  state: PrinterJobState;
  /** State text from the printer, for display. */
  stateText: string;
  fileName: string;
  /** 0..100 */
  progress: number;
  layer: number | null;
  layers: number | null;
  nozzleTemp: number | null;
  nozzleTarget: number | null;
  bedTemp: number | null;
  bedTarget: number | null;
  /** Seconds. */
  timeElapsed: number | null;
  timeRemaining: number | null;
  error?: string;
  /** True when the printer is busy preparing (for example PrusaLink BUSY), so no job can start. */
  busy?: boolean;
  /** Present when the printer is linked to Obico and the Obico answer was read. */
  obico?: PrinterObicoInfo;
  /** Present when the printer is linked to a Spoolman spool. */
  spoolman?: PrinterSpoolmanInfo;
  /** Bambu Lab: loaded AMS slots. */
  slots?: BambuSlot[];
}

export type PrinterAction = 'pause' | 'resume' | 'cancel';

export interface PrinterActionResult {
  ok: boolean;
  error?: string;
  /** The file went to another app (Bambu Connect), where a person still has to start the print. */
  handedOff?: boolean;
  /** With ok false: the command went out, but the printer has not said yet that it is done. It can still happen. */
  unconfirmed?: boolean;
}

/** Answer of one camera check for a failed print. */
export interface PhoneAlert {
  kind: 'done' | 'trouble';
  title: string;
  body: string;
}

export interface PhoneAlertSettings {
  on: boolean;
  /** ntfy server. */
  server: string;
  /** Private topic name. Anyone who knows it can read the alerts. */
  topic: string;
  /** Put printer names, file names and reasons in the alerts. */
  details: boolean;
}

/** What the phone view shows. Sent by the window after every status check. */
export interface PhoneSync {
  printers: PrinterConfig[];
  statuses: Record<string, PrinterStatus>;
  alerts: Record<string, string>;
  queued: number;
}

export interface PhoneInfo {
  on: boolean;
  /** Private links, one per network address of this computer. Anyone with a link can control the printers. */
  links: string[];
  /** True when the user allowed unencrypted links on the local network. */
  lanAllowed: boolean;
  error?: string;
}

/** A direct printer control, sent as standard G-code. */
export type PrinterControl =
  | { type: 'temperature'; heater: 'nozzle' | 'bed'; target: number }
  | { type: 'fan'; percent: number }
  | { type: 'speed'; percent: number }
  | { type: 'jog'; axis: 'x' | 'y' | 'z'; distance: number; feed: number }
  | { type: 'home' }
  | { type: 'motors-off' }
  | { type: 'calibrate'; target: 'pid-nozzle' | 'pid-bed' | 'bed-mesh' }
  | { type: 'firmware-restart' }
  | { type: 'emergency-stop' };

/** Push event from a Moonraker WebSocket: the printer state changed. */
export interface PrinterPushEvent {
  printerId: string;
  /** True when the WebSocket connected; false when it closed. */
  connected?: boolean;
}
