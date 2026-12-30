// Reading G-code for the preview. The background worker runs this, because a detailed print has millions of lines.
import { externalStats, summarizeGcode, type GcodeFileSummary } from '../core/gcodeFile';
import { postProcessGcode } from '../core/gcode-post';
import { parseGcode, shiftPreview, type ParsedGcode } from '../core/parseGcode';
import type { SliceStats } from '../core/slicer';
import type { PrintSettings } from '../core/types';

export type GcodeJob =
  | { kind: 'finish'; gcode: string; settings: PrintSettings; origin: [number, number] }
  | { kind: 'summary'; name: string; data: Uint8Array; filamentDiameter: number };

export interface GcodeResults {
  /** `gcode` is only there when lines were added to it. */
  finish: { gcode?: string; preview: ParsedGcode; stats: SliceStats };
  summary: GcodeFileSummary & { parsed: ParsedGcode; text: string };
}

function run(job: GcodeJob): GcodeResults[GcodeJob['kind']] {
  if (job.kind === 'summary') {
    const text = new TextDecoder().decode(job.data);
    return { ...summarizeGcode(job.name, text, job.filamentDiameter), text };
  }
  // Post-processing runs on every engine: layer change commands and the pause at Z.
  const gcode = postProcessGcode(job.gcode, job.settings);
  const preview = parseGcode(gcode);
  if (preview.segCount === 0) throw new Error('The slicer output has no extrusion moves.');
  shiftPreview(preview, -job.origin[0], -job.origin[1]);
  return { ...(gcode === job.gcode ? {} : { gcode }), preview, stats: externalStats(gcode, preview, job.settings.filamentDiameter) };
}

export const runGcodeJob = run as <K extends GcodeJob['kind']>(job: Extract<GcodeJob, { kind: K }>) => GcodeResults[K];
