// Automatic bed clearing for printers with hardware that removes the finished print
// (a belt, a plate changer or a push-off). Pure functions, so the rules can be tested.
import type { PrinterConfig, PrinterStatus } from '../shared/api';

/** One printer that is getting its bed ready after a finished print. */
export interface ClearingState {
  phase: 'cooling' | 'clearing' | 'settling';
  /** When the settling time ends. */
  until: number;
}
export type ClearingMap = Record<string, ClearingState>;

export const DEFAULT_CLEAR_BED_C = 35;
export const DEFAULT_CLEAR_WAIT_S = 30;
export const MAX_CLEAR_LINES = 200;

/** G-code lines without comments and blank lines. */
export function clearingLines(gcode: string | undefined): string[] {
  return String(gcode ?? '')
    .split(/\r?\n/)
    .map((l) => l.replace(/;.*$/, '').trim())
    .filter(Boolean);
}

/** Reason why a printer cannot clear its own bed, or ''. */
export function clearingProblem(cfg: Pick<PrinterConfig, 'kind' | 'autoClear' | 'clearGcode' | 'bambuMode'>): string {
  if (!cfg.autoClear || cfg.autoClear === 'file') return '';
  if (cfg.kind === 'prusalink') return 'PrusaLink does not take single G-code commands. Put the clearing moves in the end G-code instead.';
  if (cfg.kind === 'bambu' && cfg.bambuMode !== 'developer') return 'Sending clearing G-code to a Bambu Lab printer needs Developer Mode.';
  const lines = clearingLines(cfg.clearGcode);
  if (lines.length === 0) return 'Add the G-code that clears the bed.';
  if (lines.length > MAX_CLEAR_LINES) return `The clearing G-code can have at most ${MAX_CLEAR_LINES} lines.`;
  return '';
}

export type ClearingStep = { next: ClearingState | null; action: 'none' | 'send' | 'confirm' };

/**
 * One step after a status check. Only a printer that stays idle and healthy goes on; anything
 * else ends the sequence, and then a person has to confirm the bed as usual.
 */
export function stepClearing(
  state: ClearingState,
  cfg: Pick<PrinterConfig, 'autoClear' | 'clearBedTemp'>,
  status: PrinterStatus | undefined,
  alert: string,
  now: number,
): ClearingStep {
  if (!cfg.autoClear || !status || status.state !== 'idle' || alert) return { next: null, action: 'none' };
  if (state.phase === 'clearing') return { next: state, action: 'none' };
  if (state.phase === 'settling') return now >= state.until ? { next: null, action: 'confirm' } : { next: state, action: 'none' };
  // The end G-code already cleared the bed before the printer called the print finished.
  if (cfg.autoClear === 'file') return { next: null, action: status.busy ? 'none' : 'confirm' };
  const limit = cfg.clearBedTemp ?? DEFAULT_CLEAR_BED_C;
  if (status.busy || status.bedTemp === null || status.bedTemp > limit) return { next: state, action: 'none' };
  return { next: { phase: 'clearing', until: 0 }, action: 'send' };
}
