import { DEFAULT_SETTINGS, type PrintSettings } from '../core/types';
import { MAX_RECENT_PRINTERS, type MaterialPreset, type PrinterPreset } from '../core/presets';
import { sanitizeSettings } from '../core/project';
import type { FontFile, PrinterConfig } from '../shared/api';
import { isFontExt, isFontId, MAX_FONT_NAME } from '../shared/fonts';
import type { PrintJob, QueueJob } from '../shared/print';
import { cleanSpools, type Spool } from '../core/spools';
import { cleanCare, type PrinterCare } from '../core/maintenance';
import { isTheme, type Theme } from './theme';

/** Settings, presets, printers and recent projects kept between app starts. */
export interface StoredState {
  settings: PrintSettings;
  printerPreset: string;
  materialPreset: string;
  userPrinterPresets: PrinterPreset[];
  userMaterialPresets: MaterialPreset[];
  /** Printer preset ids picked last, newest first. */
  recentPrinterPresets: string[];
  recentProjects: string[];
  printers: PrinterConfig[];
  activePrinterId: string;
  userFonts: FontFile[];
  /** Font picked for the Text tool: 'block' or an id from userFonts. */
  textFontId: string;
  filamentPricePerKg: number;
  printHistory: PrintJob[];
  /** Jobs waiting in the print queue. Their G-code lives in the local print library. */
  printQueue: QueueJob[];
  /** Filament spools kept in MeshSlice. */
  spools: Spool[];
  /** Start queued jobs by themselves when a printer becomes idle. */
  autoDispatch: boolean;
  /** Path of the OpenSCAD program ('' when not set). */
  openScadPath: string;
  /** Parameter overrides for OpenSCAD renders, for example "size=30; holes=4". */
  openScadParams: string;
  /** Draft of the update feed address shown in the panel. The main process keeps the address that is used. */
  updateFeedUrl: string;
  /** Check the update feed when MeshSlice starts. */
  updateAutoCheck: boolean;
  /** The slicer setup window was answered once. */
  setupSeen: boolean;
  /** Dark or light window colors. */
  theme: Theme;
  gizmoSpeed: number;
  care: Record<string, PrinterCare>;
}

const KEY = 'meshslice:state:v1';
export const MAX_RECENT = 8;
export const MAX_HISTORY = 200;

// Only true after a keychain read/save failure with old page tokens still in use.
// It keeps those old page tokens from being dropped on the next unrelated save.
let keepLegacyPageTokens = false;

let onSaveFailed: (() => void) | null = null;

/** Called once when the settings cannot be put in the page storage, for example because it is full. */
export function whenSaveFails(tell: () => void): void {
  onSaveFailed = tell;
}

/** Keep old page tokens in page storage while a keychain migration failure is unresolved. */
export function setLegacyTokenPageStorage(on: boolean): void {
  keepLegacyPageTokens = on === true;
}

function cleanPresets<T extends { id: string; label: string; patch: Partial<PrintSettings> }>(raw: unknown): T[] {
  if (!Array.isArray(raw)) return [];
  const out: T[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const p = item as Record<string, unknown>;
    if (typeof p.id !== 'string' || !p.id || typeof p.label !== 'string' || !p.patch || typeof p.patch !== 'object') continue;
    const patch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(p.patch as Record<string, unknown>)) {
      if (!(k in DEFAULT_SETTINGS)) continue;
      const def = (DEFAULT_SETTINGS as unknown as Record<string, unknown>)[k];
      if (typeof v === typeof def) patch[k] = v;
    }
    out.push({ id: p.id, label: p.label, patch: patch as Partial<PrintSettings> } as T);
  }
  return out;
}

/** Printer fields for model, spool, camera checks, bed clearing and Bambu Lab. */
function cleanPrinterExtras(p: Record<string, unknown>, kind: PrinterConfig['kind']): Partial<PrinterConfig> {
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const within = (v: unknown, min: number, max: number) => (typeof v === 'number' && v >= min && v <= max ? v : undefined);
  const out: Partial<PrinterConfig> = {};
  const model = text(p.model, 120);
  const spoolId = text(p.spoolId, 80);
  if (model) out.model = model;
  if (spoolId) out.spoolId = spoolId;
  if (p.failureWatch === true) out.failureWatch = true;
  if (p.autoClear === 'file' || p.autoClear === 'gcode') {
    out.autoClear = p.autoClear;
    const clearGcode = typeof p.clearGcode === 'string' ? p.clearGcode.slice(0, 20_000) : '';
    const temp = within(p.clearBedTemp, 0, 120);
    const wait = within(p.clearWaitSec, 0, 3600);
    if (clearGcode.trim()) out.clearGcode = clearGcode;
    if (temp !== undefined) out.clearBedTemp = temp;
    if (wait !== undefined) out.clearWaitSec = wait;
  }
  if (kind === 'bambu') {
    out.serial = text(p.serial, 40);
    out.bambuMode = p.bambuMode === 'developer' ? 'developer' : 'connect';
    const tray = p.bambuTray;
    out.bambuTray = tray === '0' || tray === '1' || tray === '2' || tray === '3' ? tray : 'external';
  }
  return out;
}

function cleanPrinters(raw: unknown): PrinterConfig[] {
  if (!Array.isArray(raw)) return [];
  const out: PrinterConfig[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const p = item as Record<string, unknown>;
    if (typeof p.id !== 'string' || !p.id || typeof p.url !== 'string' || !p.url.trim()) continue;
    const kind = p.kind === 'moonraker' || p.kind === 'prusalink' || p.kind === 'bambu' ? p.kind : 'octoprint';
    const webcamStreamUrl = typeof p.webcamStreamUrl === 'string' ? p.webcamStreamUrl.trim() : '';
    const obicoUrl = typeof p.obicoUrl === 'string' ? p.obicoUrl.trim() : '';
    const obicoToken = typeof p.obicoToken === 'string' ? p.obicoToken.trim() : '';
    const obicoPrinterId = typeof p.obicoPrinterId === 'string' ? p.obicoPrinterId.trim() : '';
    const spoolmanUrl = typeof p.spoolmanUrl === 'string' ? p.spoolmanUrl.trim() : '';
    const spoolmanSpoolId = typeof p.spoolmanSpoolId === 'string' ? p.spoolmanSpoolId.trim() : '';
    out.push({
      id: p.id,
      name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'Printer',
      kind,
      url: p.url.trim(),
      apiKey: typeof p.apiKey === 'string' ? p.apiKey : '',
      ...(typeof p.webcamUrl === 'string' && p.webcamUrl.trim() ? { webcamUrl: p.webcamUrl.trim() } : {}),
      ...(webcamStreamUrl ? { webcamStreamUrl } : {}),
      ...(obicoUrl ? { obicoUrl } : {}),
      ...(obicoToken ? { obicoToken } : {}),
      ...(obicoPrinterId ? { obicoPrinterId } : {}),
      ...(spoolmanUrl ? { spoolmanUrl } : {}),
      ...(spoolmanSpoolId ? { spoolmanSpoolId } : {}),
      ...cleanPrinterExtras(p, kind),
    });
  }
  return out;
}

function cleanFonts(raw: unknown): FontFile[] {
  if (!Array.isArray(raw)) return [];
  const out: FontFile[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const f = item as Record<string, unknown>;
    if (!isFontId(f.id) || seen.has(f.id)) continue;
    if (!isFontExt(f.ext)) continue;
    if (typeof f.name !== 'string' || !f.name.trim()) continue;
    seen.add(f.id);
    out.push({ id: f.id, name: f.name.trim().slice(0, MAX_FONT_NAME), ext: f.ext });
  }
  return out;
}

const JOB_STATES: PrintJob['state'][] = ['printing', 'completed', 'cancelled', 'error'];

/** A print that ran when the app closed stays open: its printer tells how it ended. */
function cleanHistory(raw: unknown, printers: PrinterConfig[]): PrintJob[] {
  if (!Array.isArray(raw)) return [];
  const canAsk = new Set(printers.map((p) => p.id));
  const out: PrintJob[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const j = item as Record<string, unknown>;
    if (typeof j.id !== 'string' || !j.id || typeof j.fileName !== 'string') continue;
    const state = JOB_STATES.includes(j.state as PrintJob['state']) ? (j.state as PrintJob['state']) : 'cancelled';
    // One print for each printer, the newest. Without its printer nobody can say how a print ended.
    const open = state === 'printing' && canAsk.delete(String(j.printerId));
    out.push({
      id: j.id,
      printerId: typeof j.printerId === 'string' ? j.printerId : '',
      printerName: typeof j.printerName === 'string' ? j.printerName : '',
      fileName: j.fileName,
      startedAt: typeof j.startedAt === 'number' ? j.startedAt : 0,
      endedAt: typeof j.endedAt === 'number' ? j.endedAt : null,
      state: state === 'printing' && !open ? 'cancelled' : state,
      ...(open ? { restored: true } : {}),
      grams: typeof j.grams === 'number' ? j.grams : null,
      cost: typeof j.cost === 'number' ? j.cost : null,
      ...(typeof j.spoolId === 'string' && j.spoolId.trim() ? { spoolId: j.spoolId.trim() } : {}),
      ...(j.spoolDeducted === true ? { spoolDeducted: true } : {}),
      ...(typeof j.fileId === 'string' && j.fileId.trim() ? { fileId: j.fileId.trim() } : {}),
      ...(typeof j.localSpoolId === 'string' && j.localSpoolId.trim() ? { localSpoolId: j.localSpoolId.trim() } : {}),
      ...(typeof j.usedGrams === 'number' && Number.isFinite(j.usedGrams) ? { usedGrams: j.usedGrams } : {}),
    });
    if (out.length >= MAX_HISTORY) break;
  }
  return out;
}

/** Keep only valid queued jobs, at most 100. */
function cleanQueue(raw: unknown): QueueJob[] {
  if (!Array.isArray(raw)) return [];
  const out: QueueJob[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const q = item as Record<string, unknown>;
    if (typeof q.id !== 'string' || !q.id || typeof q.fileName !== 'string' || !q.fileName) continue;
    if (typeof q.fileId !== 'string' || !q.fileId.trim()) continue;
    out.push({
      id: q.id,
      fileName: q.fileName,
      printerId: typeof q.printerId === 'string' ? q.printerId : '',
      createdAt: typeof q.createdAt === 'number' && Number.isFinite(q.createdAt) ? q.createdAt : 0,
      grams: typeof q.grams === 'number' && Number.isFinite(q.grams) ? q.grams : null,
      cost: typeof q.cost === 'number' && Number.isFinite(q.cost) ? q.cost : null,
      fileId: q.fileId.trim(),
      ...(typeof q.madeFor === 'string' && q.madeFor.trim() ? { madeFor: q.madeFor.trim().slice(0, 120) } : {}),
      ...(typeof q.error === 'string' && q.error.trim() ? { error: q.error.trim().slice(0, 300) } : {}),
    });
    if (out.length >= 100) break;
  }
  return out;
}

/** Read saved settings from local storage. Bad or old data is ignored. */
export function loadStoredState(): Partial<StoredState> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const text = localStorage.getItem(KEY);
    if (!text) return {};
    const raw = JSON.parse(text) as Record<string, unknown>;
    const out: Partial<StoredState> = {};
    if (raw.settings && typeof raw.settings === 'object') out.settings = sanitizeSettings(raw.settings);
    if (typeof raw.printerPreset === 'string') out.printerPreset = raw.printerPreset;
    if (typeof raw.materialPreset === 'string') out.materialPreset = raw.materialPreset;
    out.userPrinterPresets = cleanPresets<PrinterPreset>(raw.userPrinterPresets);
    out.userMaterialPresets = cleanPresets<MaterialPreset>(raw.userMaterialPresets);
    out.recentPrinterPresets = Array.isArray(raw.recentPrinterPresets)
      ? [...new Set(raw.recentPrinterPresets.filter((id): id is string => typeof id === 'string' && id.length > 0))].slice(
          0,
          MAX_RECENT_PRINTERS,
        )
      : [];
    out.recentProjects = Array.isArray(raw.recentProjects)
      ? raw.recentProjects.filter((p): p is string => typeof p === 'string' && p.length > 0).slice(0, MAX_RECENT)
      : [];
    out.printers = cleanPrinters(raw.printers);
    if (typeof raw.activePrinterId === 'string') out.activePrinterId = raw.activePrinterId;
    out.userFonts = cleanFonts(raw.userFonts);
    out.textFontId =
      typeof raw.textFontId === 'string' && (raw.textFontId === 'block' || out.userFonts.some((f) => f.id === raw.textFontId))
        ? raw.textFontId
        : 'block';
    if (typeof raw.filamentPricePerKg === 'number' && Number.isFinite(raw.filamentPricePerKg) && raw.filamentPricePerKg >= 0) {
      out.filamentPricePerKg = raw.filamentPricePerKg;
    }
    out.printHistory = cleanHistory(raw.printHistory, out.printers);
    out.printQueue = cleanQueue(raw.printQueue);
    out.spools = cleanSpools(raw.spools);
    if (typeof raw.autoDispatch === 'boolean') out.autoDispatch = raw.autoDispatch;
    if (typeof raw.openScadPath === 'string') out.openScadPath = raw.openScadPath.trim();
    if (typeof raw.openScadParams === 'string') out.openScadParams = raw.openScadParams;
    if (typeof raw.updateFeedUrl === 'string') out.updateFeedUrl = raw.updateFeedUrl.trim();
    if (typeof raw.updateAutoCheck === 'boolean') out.updateAutoCheck = raw.updateAutoCheck;
    if (raw.setupSeen === true) out.setupSeen = true;
    out.care = cleanCare(raw.care);
    if (isTheme(raw.theme)) out.theme = raw.theme;
    if (typeof raw.gizmoSpeed === 'number' && raw.gizmoSpeed >= 0.1 && raw.gizmoSpeed <= 10) out.gizmoSpeed = raw.gizmoSpeed;
    return out;
  } catch {
    return {};
  }
}

let flushTimer: ReturnType<typeof setTimeout> | null = null;

/** Chromium can keep page storage in memory for minutes. Ask the main process to write it, once for a burst of changes. */
function flushSoon(): void {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    if (typeof window !== 'undefined') window.api?.stateStored?.();
  }, 100);
}

export function saveStoredState(state: StoredState): void {
  try {
    if (typeof localStorage === 'undefined') return;
    // Printer tokens live in the OS keychain (main process), never in page storage.
    // The exception is an unresolved migration failure: the old page copy must stay until the keychain works.
    const printers = Array.isArray(state.printers)
      ? keepLegacyPageTokens
        ? state.printers
        : state.printers.map((p) => {
            const copy: PrinterConfig = { ...p, apiKey: '' };
            delete copy.obicoToken;
            return copy;
          })
      : [];
    localStorage.setItem(KEY, JSON.stringify({ ...state, printers }));
    flushSoon();
  } catch {
    // Storage can be full or blocked. The app goes on, but the person must know.
    const tell = onSaveFailed;
    onSaveFailed = null;
    tell?.();
  }
}

/** Newest first, no duplicates, at most MAX_RECENT paths. */
export function addRecent(list: string[], filePath: string | undefined): string[] {
  if (!filePath) return list;
  return [filePath, ...list.filter((p) => p !== filePath)].slice(0, MAX_RECENT);
}
