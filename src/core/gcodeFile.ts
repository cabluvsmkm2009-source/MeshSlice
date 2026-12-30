// Standalone G-code file summary for the viewer and file comparison.
// Reads G-code from any slicer: layer count, filament length, print time and size.
import { parseGcode, type ParsedGcode } from './parseGcode';
import { getPrintTimeline } from './simulate';
import type { SliceStats } from './slicer';

export interface GcodeFileSummary {
  name: string;
  layers: number;
  segments: number;
  /** Total extruded filament in mm (positive E moves only). */
  filamentMm: number;
  /** Filament mass in grams for the given diameter and PLA density (1.24 g/cm3). */
  grams: number;
  /** Print time in seconds from time comments, or null when the file has none. */
  timeSec: number | null;
  bytes: number;
}

export interface GcodeFileCompare {
  left: GcodeFileSummary & { parsed: ParsedGcode };
  right: GcodeFileSummary & { parsed: ParsedGcode };
}

/** Parse a duration such as "1h 2m 3s" or "45m" from a time comment. */
function durationSeconds(text: string): number | null {
  const d = /(\d+(?:\.\d+)?)\s*d/i.exec(text);
  const h = /(\d+(?:\.\d+)?)\s*h/i.exec(text);
  const m = /(\d+(?:\.\d+)?)\s*m/i.exec(text);
  const s = /(\d+(?:\.\d+)?)\s*s/i.exec(text);
  if (!d && !h && !m && !s) return null;
  return (d ? Number(d[1]) * 86400 : 0) + (h ? Number(h[1]) * 3600 : 0) + (m ? Number(m[1]) * 60 : 0) + (s ? Number(s[1]) : 0);
}

/** Print time from a G-code time comment when the slicer wrote one. */
export function gcodeTimeSeconds(gcode: string): number | null {
  const patterns = [
    /;\s*estimated printing time[^=:\n]*[=:]\s*([^\n]+)/i,
    // Bambu profiles write both on one line; the total includes heating and leveling.
    /;\s*total estimated time[^=:\n]*[=:]\s*([^\n;]+)/i,
    /;\s*model printing time[^=:\n]*[=:]\s*([^\n;]+)/i,
    /;\s*print time[^=:\n]*[=:]\s*([^\n]+)/i,
  ];
  for (const re of patterns) {
    const m = re.exec(gcode);
    if (m) {
      const sec = durationSeconds(m[1]);
      if (sec !== null) return sec;
    }
  }
  const t = /^;\s*TIME\s*:\s*(\d+(?:\.\d+)?)/im.exec(gcode);
  if (t) return Number(t[1]);
  return null;
}

/** Positive extrusion amount in mm, with absolute and relative E modes. */
export function gcodeFilamentMm(gcode: string): number {
  let relative = false; // RepRap/Marlin default: absolute E until M83 or G91
  let lastE = 0;
  let total = 0;
  let retractDebt = 0; // negative E moves are retractions; later positive E repays them first
  for (const raw of gcode.split('\n')) {
    const line = raw.split(';')[0].trim();
    if (!line) continue;
    const code = (line.split(/\s+/)[0] ?? '').toUpperCase();
    if (code === 'M82') {
      relative = false;
      continue;
    }
    if (code === 'M83') {
      relative = true;
      continue;
    }
    if (code === 'G92') {
      const e = /(?:^|\s)E(-?\d+(?:\.\d+)?)/i.exec(line);
      if (e) lastE = Number(e[1]);
      continue;
    }
    if (code !== 'G0' && code !== 'G1' && code !== 'G2' && code !== 'G3') continue;
    const em = /(?:^|\s)E(-?\d+(?:\.\d+)?)/i.exec(line);
    if (!em) continue;
    const e = Number(em[1]);
    let delta = 0;
    if (relative) {
      delta = e;
    } else {
      delta = e - lastE;
      lastE = e;
    }
    if (delta < 0) {
      retractDebt += -delta;
    } else if (delta > 0) {
      const repaid = Math.min(retractDebt, delta);
      retractDebt -= repaid;
      total += delta - repaid;
    }
  }
  return total;
}

/** Summary of an arbitrary G-code file for the viewer and comparison table. */
export function summarizeGcode(
  name: string,
  gcode: string,
  filamentDiameter = 1.75,
  density = 1.24,
): GcodeFileSummary & { parsed: ParsedGcode } {
  const parsed = parseGcode(gcode);
  const filamentMm = gcodeFilamentMm(gcode);
  const area = Math.PI * Math.pow(Math.max(0.5, filamentDiameter) / 2, 2);
  const grams = (filamentMm * area * density) / 1000;
  return {
    name,
    parsed,
    layers: parsed.layers.length,
    segments: parsed.segCount,
    filamentMm,
    grams,
    timeSec: gcodeTimeSeconds(gcode),
    bytes: new TextEncoder().encode(gcode).length,
  };
}

/** Filament length the slicer wrote at the end of the file, over all filaments, or null. */
function gcodeFilamentNote(gcode: string): number | null {
  const m = /;\s*filament used \[mm\]\s*=\s*([\d.,\s]+)/i.exec(gcode);
  if (!m) return null;
  const sum = m[1].split(',').reduce((a, v) => a + (Number(v) || 0), 0);
  return sum > 0 ? sum : null;
}

/** Time, filament and path lengths of G-code from another slicer. Its own time and filament numbers win. */
export function externalStats(gcode: string, parsed: ParsedGcode, filamentDiameter: number): SliceStats {
  const length = (list: Float32Array): number => {
    let sum = 0;
    for (let i = 0; i + 5 < list.length; i += 6)
      sum += Math.hypot(list[i + 3] - list[i], list[i + 4] - list[i + 1], list[i + 5] - list[i + 2]);
    return sum;
  };
  const filamentMm = gcodeFilamentNote(gcode) ?? gcodeFilamentMm(gcode);
  return {
    layers: parsed.layers.length,
    filamentMm,
    filamentCm3: (filamentMm * Math.PI * Math.pow(filamentDiameter / 2, 2)) / 1000,
    timeSec: gcodeTimeSeconds(gcode) ?? getPrintTimeline(parsed).totalSec,
    extrudedMm: length(parsed.segments),
    travelMm: length(parsed.travels),
  };
}
