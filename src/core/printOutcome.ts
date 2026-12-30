// Fix this print: turn a saved print outcome into one or two concrete settings fixes.
import type { PictureProblem, PrintOutcome } from '../shared/api';
import type { PrintSettings } from './types';

export interface PrintFix {
  id: string;
  title: string;
  detail: string;
  /** Settings to apply before the next slice. */
  patch: Partial<PrintSettings>;
}

/** Raise the nozzle temperature for more flow up to here, in °C. Hotter can damage a nozzle with a PTFE liner. */
const HOTTEST = 240;

function firstLayerZone(outcome: PrintOutcome, s: PrintSettings): boolean {
  if (outcome.failureHeight === null) return false;
  const first = Math.max(0.02, Math.min(s.firstLayerHeight, 2));
  return outcome.failureHeight <= Math.max(0.6, first * 1.5);
}

/**
 * Suggest up to two concrete fixes for a failed print. The rules use the failure height,
 * the saved settings, the linked spool and Obico alerts. A problem seen in the camera picture comes first.
 */
export function suggestPrintFixes(outcome: PrintOutcome, seen: PictureProblem | null = null): PrintFix[] {
  const s = outcome.settings;
  if (!s) {
    return [
      {
        id: 'generic',
        title: 'Check the first layer and dry the filament',
        detail: 'This outcome has no saved settings. Slice the plate again so the next outcome keeps the full settings.',
        patch: {},
      },
    ];
  }
  const fixes: PrintFix[] = [];
  const add = (fix: PrintFix) => {
    if (fixes.length < 2 && !fixes.some((f) => f.id === fix.id)) fixes.push(fix);
  };
  const low = firstLayerZone(outcome, s);
  const height = outcome.failureHeight;

  if (seen === 'thin') {
    add({
      id: 'more-filament',
      title: 'Print hotter and slower',
      detail:
        'Gaps and thin lines mean that too little filament comes out. A hotter nozzle and slower lines let more through. Also check for a clogged nozzle and a spool that does not turn freely.',
      patch: {
        nozzleTemp: Math.min(Math.max(s.nozzleTemp, HOTTEST), s.nozzleTemp + 10),
        wallSpeed: Math.max(15, Math.round(s.wallSpeed * 0.75)),
        infillSpeed: Math.max(20, Math.round(s.infillSpeed * 0.75)),
        solidSpeed: Math.max(15, Math.round(s.solidSpeed * 0.75)),
      },
    });
    add({
      id: 'flow',
      title: 'Raise the flow by 5%',
      detail: `The flow is ${s.flow}%. Try this when the nozzle is clean and the gaps stay.`,
      patch: { flow: Math.min(Math.max(s.flow, 120), s.flow + 5) },
    });
  }

  if (seen === 'spaghetti') {
    add({
      id: 'first-layer',
      title: 'Add a brim and slow the first layer',
      detail: 'Loose filament mostly means that the part came off the bed. A wider brim and a slower first layer hold it down.',
      patch: { adhesion: 'brim', brimWidth: Math.max(5, s.brimWidth), firstLayerSpeed: Math.min(s.firstLayerSpeed, 15) },
    });
  }

  if (low || (height === null && s.adhesion !== 'brim')) {
    add({
      id: 'first-layer',
      title: 'Add a brim and slow the first layer',
      detail:
        height !== null
          ? `The print stopped near the bed at ${height.toFixed(1)} mm. A wider brim and a slower first layer help bed adhesion.`
          : 'A brim and a slower first layer help bed adhesion.',
      patch: {
        adhesion: 'brim',
        brimWidth: Math.max(5, s.brimWidth),
        firstLayerSpeed: Math.min(s.firstLayerSpeed, 15),
      },
    });
  }

  if (!s.support && !low) {
    add({
      id: 'supports',
      title: 'Turn on supports',
      detail: `The print reached ${height !== null ? `${height.toFixed(1)} mm` : 'past the first layer'} with supports off. Overhangs past ${Math.round(s.supportOverhangAngle)}° can sag or knock the print loose.`,
      patch: { support: true },
    });
  }

  if (outcome.obicoAlert) {
    add({
      id: 'obico',
      title: 'Slow the outer wall and lower the nozzle by 5 °C',
      detail:
        'Obico flagged a possible print failure. Slower walls give the filament time to stick; a slightly cooler nozzle reduces stringing and curled edges.',
      patch: {
        wallSpeed: Math.max(15, Math.round(s.wallSpeed * 0.75)),
        overhangSpeed: Math.max(10, Math.round(s.overhangSpeed * 0.7)),
        nozzleTemp: Math.max(170, s.nozzleTemp - 5),
      },
    });
  }

  if (s.infillDensity <= 15 && !low) {
    add({
      id: 'walls',
      title: 'Add a third wall',
      detail: `Infill is ${s.infillDensity}%. One more wall makes a stronger shell without much more filament.`,
      patch: { perimeters: Math.max(3, s.perimeters) },
    });
  }

  if (fixes.length === 0) {
    add({
      id: 'first-layer',
      title: 'Add a brim and slow the first layer',
      detail: 'A brim and a slower first layer reduce warping and help the part stay on the bed.',
      patch: {
        adhesion: 'brim',
        brimWidth: Math.max(5, s.brimWidth),
        firstLayerSpeed: Math.min(s.firstLayerSpeed, 15),
      },
    });
  }
  if (fixes.length < 2) {
    add({
      id: 'cool',
      title: 'Slow the outer wall by 25%',
      detail: 'Slower walls improve layer bonding and reduce the chance of a knock-off on tall or thin parts.',
      patch: { wallSpeed: Math.max(15, Math.round(s.wallSpeed * 0.75)) },
    });
  }
  return fixes.slice(0, 2);
}
