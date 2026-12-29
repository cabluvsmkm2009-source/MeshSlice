// Built-in print checks that need no account: a stalled job, an error state,
// or a nozzle that stays far below its target.
import type { PrinterStatus } from '../shared/api';

export interface WatchdogInput {
  key: string;
  state: PrinterStatus['state'];
  progress: number;
  layer: number | null;
  nozzleTemp: number | null;
  nozzleTarget: number | null;
  error?: string;
}

export interface WatchdogState {
  key: string;
  progress: number | null;
  layer: number | null;
  unchangedSince: number;
  heaterLowSince: number | null;
  alert: string;
}

/** No progress change for this long while printing starts a stall alert. */
export const STALL_MS = 5 * 60_000;
/** The nozzle stays this many degrees below target before an alert. */
export const HEATER_GAP_C = 35;
/** The nozzle must stay low for this long before an alert. */
export const HEATER_LOW_MS = 60_000;

export function newWatchdogState(): WatchdogState {
  return { key: '', progress: null, layer: null, unchangedSince: 0, heaterLowSince: null, alert: '' };
}

export interface WatchdogResult {
  state: WatchdogState;
  /** The alert text now shown, or '' when everything looks normal. */
  alert: string;
  /** True when a new alert text appeared, so the caller can notify once. */
  raised: boolean;
}

/** Evaluate one status read against the previous watchdog state. Pure. */
export function evaluateWatchdog(prev: WatchdogState, input: WatchdogInput, now: number): WatchdogResult {
  const fresh: WatchdogState =
    prev.key === input.key
      ? { ...prev }
      : { key: input.key, progress: input.progress, layer: input.layer, unchangedSince: now, heaterLowSince: null, alert: '' };

  const printing = input.state === 'printing';
  let alert = '';
  if (printing) {
    const changed = fresh.progress === null || fresh.progress !== input.progress || fresh.layer !== input.layer;
    if (changed) {
      fresh.progress = input.progress;
      fresh.layer = input.layer;
      fresh.unchangedSince = now;
    }
    if (now - fresh.unchangedSince >= STALL_MS) {
      alert = 'No progress change for 5 minutes. Check the printer and the print.';
    }

    const hasHeater =
      input.nozzleTarget !== null && input.nozzleTarget > 50 && input.nozzleTemp !== null && Number.isFinite(input.nozzleTemp);
    const low = hasHeater && input.nozzleTarget! - input.nozzleTemp! >= HEATER_GAP_C;
    if (low) {
      if (fresh.heaterLowSince === null) fresh.heaterLowSince = now;
      if (now - fresh.heaterLowSince >= HEATER_LOW_MS) {
        alert = 'The nozzle stays far below its target. Check the heater and thermistor.';
      }
    } else {
      fresh.heaterLowSince = null;
    }
  } else {
    fresh.unchangedSince = now;
    fresh.heaterLowSince = null;
    fresh.progress = input.progress;
    fresh.layer = input.layer;
    if (input.state === 'paused' && input.error) alert = input.error;
    if (input.state === 'error') alert = input.error ? `The printer reported an error: ${input.error}` : 'The printer reported an error.';
  }

  const raised = alert !== '' && alert !== prev.alert;
  fresh.alert = alert;
  return { state: fresh, alert, raised };
}
