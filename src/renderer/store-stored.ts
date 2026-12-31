// The part of the store that is kept between app starts.
import type { StoredState } from './persist';
import type { AppState } from './store-types';

export const SENDING_CUT = 'MeshSlice Studio closed while it was sending this file. Check the printer before you start the job again.';

const KEYS = [
  'settings',
  'printerPreset',
  'materialPreset',
  'userPrinterPresets',
  'userMaterialPresets',
  'recentPrinterPresets',
  'recentProjects',
  'printers',
  'activePrinterId',
  'userFonts',
  'textFontId',
  'filamentPricePerKg',
  'printHistory',
  'printQueue',
  'spools',
  'autoDispatch',
  'openScadPath',
  'openScadParams',
  'updateFeedUrl',
  'updateAutoCheck',
  'setupSeen',
  'theme',
  'gizmoSpeed',
  'care',
] as const satisfies readonly (keyof StoredState)[];

export function storedPart(s: AppState): StoredState {
  const out = Object.fromEntries(KEYS.map((k) => [k, s[k]])) as unknown as StoredState;
  // A job on its way to a printer is in no list. If the app ends now, it comes back with this reason,
  // and a job with a reason never starts by itself.
  const cut = Object.values(s.sending).flatMap(({ job }) => (job ? [{ ...job, error: SENDING_CUT }] : []));
  if (cut.length > 0) out.printQueue = [...cut, ...s.printQueue];
  return out;
}

export function storedPartChanged(s: AppState, prev: AppState): boolean {
  return s.sending !== prev.sending || KEYS.some((k) => s[k] !== prev[k]);
}
