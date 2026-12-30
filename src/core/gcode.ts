import { renderTemplate, type TemplateValues } from './templateExpr';
import type { BedMesh, GcodeFlavor, PrintSettings } from './types';

export function f3(n: number): string {
  return (Math.round(n * 1000) / 1000).toFixed(3);
}

export function f5(n: number): string {
  return (Math.round(n * 100000) / 100000).toFixed(5);
}

/**
 * Rough time for one move that speeds up from rest and slows down to rest.
 * Short moves never reach the target speed, so they take 2 * sqrt(length / accel).
 */
export function moveTime(length: number, speed: number, accel: number): number {
  if (length <= 0) return 0;
  const v = Math.max(1, speed);
  const a = Math.max(100, accel);
  const ramp = (v * v) / a;
  if (length >= ramp) return length / v + v / a;
  return 2 * Math.sqrt(length / a);
}

/**
 * Speed (mm/s) that the head keeps through a 90° corner. Klipper calls it square corner velocity
 * and uses 5; Marlin's jerk and junction deviation defaults are close to it.
 */
const CORNER_SPEED = 5;

/**
 * Print acceleration after the start G-code: the last value that the start G-code sets
 * (Marlin and RepRap: M204 P or S, Klipper: M204 S or SET_VELOCITY_LIMIT ACCEL), else the setting.
 */
export function printAcceleration(startLines: string[], fallback: number): number {
  let accel = fallback;
  for (const raw of startLines) {
    const line = raw.split(';')[0].trim();
    const m = /^M204\b/i.test(line)
      ? (/\sP(\d+(?:\.\d+)?)/i.exec(line) ?? /\sS(\d+(?:\.\d+)?)/i.exec(line))
      : /^SET_VELOCITY_LIMIT\b.*\sACCEL=(\d+(?:\.\d+)?)/i.exec(line);
    if (m && Number(m[1]) > 0) accel = Number(m[1]);
  }
  return Math.max(100, accel);
}

const TEMPLATE_VARS = [
  'nozzle_temp',
  'bed_temp',
  'bed_x',
  'bed_y',
  'bed_z',
  'layer_height',
  'first_layer_height',
  'line_width',
  'nozzle',
  'filament_diameter',
  'flow',
] as const;

export const TEMPLATE_PLACEHOLDERS: string[] = TEMPLATE_VARS.map((v) => `{${v}}`);

/**
 * Values a start/end G-code template can use: the simple {name} placeholders and the PrusaSlicer
 * profile names that map to MeshSlice settings (temperature and bed lists have one entry).
 */
export function templateValues(s: PrintSettings): TemplateValues {
  const firstTemp = Math.round(s.extruderTemps[0] ?? s.nozzleTemp);
  const firstFlow = s.extruderFlows[0] ?? s.flow;
  return {
    nozzle_temp: String(firstTemp),
    bed_temp: String(Math.round(s.bedTemp)),
    bed_x: String(s.bedX),
    bed_y: String(s.bedY),
    bed_z: String(s.bedZ),
    layer_height: s.layerHeight,
    first_layer_height: s.firstLayerHeight,
    line_width: s.lineWidth,
    nozzle: String(s.nozzle),
    filament_diameter: String(s.filamentDiameter),
    flow: firstFlow,
    travel_speed: s.travelSpeed,
    zhop: s.zHop,
    // PrusaSlicer profile names for the values MeshSlice keeps in its settings.
    nozzle_diameter: s.nozzle,
    first_layer_temperature: [firstTemp],
    first_layer_bed_temperature: [Math.round(s.bedTemp)],
    print_bed_max: [s.bedX, s.bedY],
    print_bed_min: [0, 0],
    retract_length: [s.extruderRetractions[0] ?? s.retractLength],
    initial_tool: 0,
    tool_count: 1,
    is_extruder_used: [true],
  };
}

/**
 * Per-print tool values for multi-tool start and end templates: which tools the plate uses
 * (T0 is the first color), the tool count, and one nozzle and temperature per tool.
 */
export function toolTemplateValues(s: PrintSettings, toolCount: number): TemplateValues {
  const n = Math.max(8, toolCount);
  const bed = Math.round(s.bedTemp);
  const tempAt = (i: number) => Math.round(s.extruderTemps[i] ?? s.nozzleTemp);
  const retractAt = (i: number) => s.extruderRetractions[i] ?? s.retractLength;
  return {
    nozzle_temp: String(tempAt(0)),
    flow: s.extruderFlows[0] ?? s.flow,
    tool_count: toolCount,
    initial_tool: 0,
    is_extruder_used: Array.from({ length: n }, (_, i) => i < toolCount),
    first_layer_temperature: Array.from({ length: n }, (_, i) => tempAt(i)),
    first_layer_bed_temperature: Array.from({ length: n }, () => bed),
    nozzle_diameter: Array.from({ length: n }, () => s.nozzle),
    retract_length: Array.from({ length: n }, (_, i) => retractAt(i)),
  };
}

/**
 * Replace placeholders in a start/end G-code template and split it into lines.
 * Simple PrusaSlicer expressions are supported: {if}/{else}/{endif} blocks, math, and profile values.
 * Extra values (for example the tools of one print) override the values from the settings.
 */
export function expandTemplate(template: string, s: PrintSettings, extra?: TemplateValues): string[] {
  return renderTemplate(template, { ...templateValues(s), ...extra })
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => l.trim().length > 0);
}

/** Bed mesh command for a flavor and mode, or null when there is none. */
export function bedMeshCommand(flavor: GcodeFlavor, mode: BedMesh): string | null {
  if (mode === 'off') return null;
  if (flavor === 'marlin') return mode === 'load' ? 'M420 S1 ; load saved bed mesh' : 'G29 ; probe the bed mesh';
  if (flavor === 'klipper') {
    return mode === 'load' ? 'BED_MESH_PROFILE LOAD=default ; load saved bed mesh' : 'BED_MESH_CALIBRATE ; probe the bed mesh';
  }
  // RepRap has no separate command to load a saved mesh; G29 probes when the config defines it.
  return mode === 'probe' ? 'G29 ; probe the bed mesh' : null;
}

/**
 * Put the bed mesh command into expanded start G-code: after the wait-for-bed line
 * (the bed is hot for probing), else after homing, else at the end of the start code.
 */
export function insertBedMesh(lines: string[], flavor: GcodeFlavor, mode: BedMesh): string[] {
  const cmd = bedMeshCommand(flavor, mode);
  if (!cmd) return lines;
  const word = (l: string) => (l.split(';')[0].trim().split(/\s+/)[0] ?? '').toUpperCase();
  const waitBed = flavor === 'klipper' ? 'TEMPERATURE_WAIT' : 'M190';
  let at = lines.findIndex((l) => word(l) === waitBed);
  if (at < 0) at = lines.findIndex((l) => word(l) === 'G28');
  if (at < 0) return [...lines, cmd];
  return [...lines.slice(0, at + 1), cmd, ...lines.slice(at + 1)];
}

/** Expanded start G-code lines, with the bed mesh command when the setting asks for one. */
export function startGcodeLines(s: PrintSettings, extra?: TemplateValues): string[] {
  return insertBedMesh(expandTemplate(s.startGcode, s, extra), s.flavor, s.bedMesh);
}

/** Expanded end G-code lines, with the tools of the print when the caller knows them. */
export function endGcodeLines(s: PrintSettings, extra?: TemplateValues): string[] {
  return expandTemplate(s.endGcode, s, extra);
}

export interface StartTemplateMerge {
  /** Stock template with the custom lines of the saved template kept after it. */
  gcode: string;
  /** Saved lines that match stock lines and are replaced (0 when nothing matches stock). */
  matched: number;
  /** Custom lines kept after the stock template. */
  kept: number;
}

export interface EndTemplateUpdate extends StartTemplateMerge {
  /** True when an update can be applied. */
  canUpdate: boolean;
  /** True when the saved end G-code is still an old stock template (another flavor or model). */
  oldStock: boolean;
}

/**
 * Plan an end G-code update. An old stock end template (for example the flavor end on a Prusa
 * preset that now has a per-model end) is replaced whole: it has no custom lines to keep. Custom
 * end text is merged with the stock lines the same way as the start template.
 */
export function planEndTemplateUpdate(current: string, stock: string, savedIsStock: boolean): EndTemplateUpdate {
  if (current.trim() === stock.trim()) {
    return { gcode: current, matched: 0, kept: 0, canUpdate: false, oldStock: savedIsStock };
  }
  if (savedIsStock) return { gcode: stock, matched: 0, kept: 0, canUpdate: true, oldStock: true };
  const merge = mergeStartTemplate(current, stock);
  return {
    ...merge,
    canUpdate: merge.matched > 0 && merge.gcode.trim() !== current.trim(),
    oldStock: false,
  };
}

/**
 * Update a saved start or end template with the current stock template without wiping custom edits.
 * Lines that match the stock template are replaced by the stock lines; other lines stay,
 * in their order, after the stock lines. A template with no stock line is returned as it is.
 */
export function mergeStartTemplate(current: string, stock: string): StartTemplateMerge {
  const stockLines = stock
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const stockSet = new Set(stockLines);
  const saved = current
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  let matched = 0;
  const kept: string[] = [];
  const seen = new Set<string>();
  for (const line of saved) {
    if (stockSet.has(line)) {
      matched++;
      continue;
    }
    if (seen.has(line)) continue;
    seen.add(line);
    kept.push(line);
  }
  if (matched === 0) return { gcode: current, matched: 0, kept: 0 };
  return { gcode: [...stockLines, ...kept].join('\n'), matched, kept: kept.length };
}

/** Stateful G-code emitter. Uses absolute XYZ, relative extrusion (M83). */
export class GcodeWriter {
  lines: string[] = [];
  x = 0;
  y = 0;
  z = 0;
  retracted = false;
  extrudedMm = 0;
  /** Filament used, from the sum of the E values (mm). */
  filamentMm = 0;
  travelMm = 0;
  accel = 3000;
  /** Most plastic the hotend can melt (mm³/s). 0 = no limit. */
  maxFlow = 0;
  /** Cross-section area of the filament (mm²). */
  filamentArea = Math.PI * (1.75 / 2) ** 2;
  private doneSec = 0;
  /** Moves that the printer runs without a stop between them, not yet in doneSec. */
  private chain: { len: number; speed: number; ux: number; uy: number; startV2: number }[] = [];
  /** Per-tool retraction length for travels. Missing uses the print setting. */
  toolRetract: number | null = null;
  /** Last extrusion segment, for wipe-on-retraction. */
  private lastSeg: { sx: number; sy: number; ex: number; ey: number; len: number } | null = null;

  /** Print time so far (s). Reading or changing it ends the current run of moves at a stop. */
  get timeSec(): number {
    this.endChain();
    return this.doneSec;
  }

  set timeSec(value: number) {
    this.endChain();
    this.doneSec = value;
  }

  /**
   * Add an XY move to the current run. The printer does not stop between moves: the speed through
   * a corner depends on its angle, so a curve cut into many short lines takes as long as a coarse one.
   */
  private planMove(dx: number, dy: number, speed: number): void {
    const len = Math.hypot(dx, dy);
    if (len <= 0) return;
    const v = Math.max(1, speed);
    const ux = dx / len;
    const uy = dy / len;
    const prev = this.chain[this.chain.length - 1];
    let startV2 = 0;
    if (prev) {
      // The same corner rule as Klipper: junction deviation, and the centripetal limit of short moves.
      const cos = Math.max(-1, Math.min(1, prev.ux * ux + prev.uy * uy));
      startV2 = Math.min(v * v, prev.speed * prev.speed);
      const half = Math.sqrt((1 + cos) / 2); // cosine of half the turn: 1 = straight on, 0 = back
      if (half < 1 - 1e-12) {
        const deviation = CORNER_SPEED * CORNER_SPEED * (Math.SQRT2 - 1);
        const perLength = (0.5 * this.accel * half) / Math.sqrt(1 - half * half);
        startV2 = Math.min(startV2, (deviation * half) / (1 - half), perLength * len, perLength * prev.len);
      }
    }
    this.chain.push({ len, speed: v, ux, uy, startV2 });
  }

  /** Time the current run: speed up and slow down within the acceleration, stopped at both ends. */
  private endChain(): void {
    const moves = this.chain;
    if (moves.length === 0) return;
    this.chain = [];
    const a = Math.max(100, this.accel);
    // Backward: no move may start faster than it can slow down for the next one.
    let next = 0;
    for (let i = moves.length - 1; i >= 0; i--) {
      const m = moves[i];
      m.startV2 = Math.min(m.startV2, next + 2 * a * m.len);
      next = m.startV2;
    }
    // Forward: no move may end faster than it can speed up to.
    let v2 = 0;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const endV2 = Math.min(i + 1 < moves.length ? moves[i + 1].startV2 : 0, v2 + 2 * a * m.len);
      const peakV2 = Math.min(m.speed * m.speed, (v2 + endV2) / 2 + a * m.len);
      const peak = Math.sqrt(peakV2);
      const cruise = Math.max(0, m.len - (2 * peakV2 - v2 - endV2) / (2 * a));
      this.doneSec += (2 * peak - Math.sqrt(v2) - Math.sqrt(endV2)) / a + cruise / peak;
      v2 = endV2;
    }
  }

  cmd(line: string): void {
    this.lines.push(line);
  }

  comment(text: string): void {
    this.lines.push(`;${text}`);
  }

  private feed(rate: number): string {
    return ` F${Math.round(rate)}`;
  }

  setZ(z: number, feedRate: number): void {
    if (Math.abs(z - this.z) < 1e-6) return;
    this.lines.push(`G0 Z${f3(z)}${this.feed(feedRate)}`);
    this.timeSec += moveTime(Math.abs(z - this.z), feedRate / 60, this.accel);
    this.z = z;
  }

  retract(s: PrintSettings, length?: number, force = false): void {
    if ((!s.retract && !force) || this.retracted) return;
    const len = length ?? this.toolRetract ?? s.retractLength;
    if (len <= 0) return;
    const seg = this.lastSeg;
    const onEnd = seg !== null && Math.hypot(this.x - seg.ex, this.y - seg.ey) < 1e-6;
    const wipe = s.wipeOnRetract && onEnd && s.wipeDistance > 0 ? Math.min(s.wipeDistance, seg.len) : 0;
    if (wipe > 0 && seg) {
      const ux = (seg.sx - seg.ex) / seg.len;
      const uy = (seg.sy - seg.ey) / seg.len;
      const nx = seg.ex + ux * wipe;
      const ny = seg.ey + uy * wipe;
      this.lines.push(`G1 X${f3(nx)} Y${f3(ny)} E${f5(-len)}${this.feed(s.retractSpeed * 60)}`);
      this.x = nx;
      this.y = ny;
      this.timeSec += moveTime(wipe, s.retractSpeed, this.accel);
    } else {
      this.lines.push(`G1 E${f5(-len)}${this.feed(s.retractSpeed * 60)}`);
      this.timeSec += moveTime(len, s.retractSpeed, this.accel);
    }
    this.retracted = true;
  }

  unretract(s: PrintSettings, length?: number, force = false): void {
    if ((!s.retract && !force) || !this.retracted) return;
    const len = length ?? this.toolRetract ?? s.retractLength;
    if (len <= 0) {
      this.retracted = false;
      return;
    }
    this.lines.push(`G1 E${f5(len)}${this.feed(s.retractSpeed * 60)}`);
    this.retracted = false;
    this.timeSec += moveTime(len, s.retractSpeed, this.accel);
  }

  /** Move back along the last extrusion line without changing E (wipe before travel). */
  private wipeMove(s: PrintSettings): void {
    const seg = this.lastSeg;
    if (!seg || s.wipeDistance <= 0) return;
    if (Math.hypot(this.x - seg.ex, this.y - seg.ey) > 1e-6) return;
    const wipe = Math.min(s.wipeDistance, seg.len);
    if (wipe <= 0) return;
    const nx = seg.ex + ((seg.sx - seg.ex) / seg.len) * wipe;
    const ny = seg.ey + ((seg.sy - seg.ey) / seg.len) * wipe;
    this.lines.push(`G1 X${f3(nx)} Y${f3(ny)}${this.feed(s.retractSpeed * 60)}`);
    this.planMove(nx - this.x, ny - this.y, s.retractSpeed);
    this.x = nx;
    this.y = ny;
  }

  /** Travel straight to (x, y) at layer height z, with optional retraction. */
  travelTo(x: number, y: number, z: number, s: PrintSettings): void {
    if (Math.hypot(x - this.x, y - this.y) < 0.005) return;
    const willRetract = s.retract && Math.hypot(x - this.x, y - this.y) >= s.retractMinTravel;
    // A retract move that wipes already does the wipe, so do not wipe twice.
    if (s.wipeBeforeTravel && !(willRetract && s.wipeOnRetract)) this.wipeMove(s);
    const dist = Math.hypot(x - this.x, y - this.y);
    if (dist < 0.005) return;
    const doRetract = willRetract;
    if (doRetract) this.retract(s);
    if (doRetract && s.zHop > 0) {
      this.lines.push(`G0 Z${f3(z + s.zHop)}${this.feed(s.travelSpeed * 60)}`);
      this.z = z + s.zHop;
      this.timeSec += moveTime(s.zHop, s.travelSpeed, this.accel);
    }
    this.lines.push(`G0 X${f3(x)} Y${f3(y)}${this.feed(s.travelSpeed * 60)}`);
    if (doRetract && s.zHop > 0) {
      this.lines.push(`G0 Z${f3(z)}${this.feed(s.travelSpeed * 60)}`);
      this.z = z;
      this.timeSec += moveTime(s.zHop, s.travelSpeed, this.accel);
    }
    if (doRetract) {
      // The head stands still for the retraction before and after this travel.
      this.unretract(s);
      this.timeSec += moveTime(dist, s.travelSpeed, this.accel);
    } else {
      this.planMove(x - this.x, y - this.y, s.travelSpeed);
    }
    this.x = x;
    this.y = y;
    this.travelMm += dist;
  }

  /**
   * Travel to (x, y) at a height that clears finished objects, then lower to z.
   * Used at the start of each object in one-object-at-a-time printing.
   */
  safeTravelTo(x: number, y: number, z: number, clearZ: number, s: PrintSettings, length?: number): void {
    const len = length ?? this.toolRetract ?? s.retractLength;
    this.retract({ ...s, retract: true }, len, true);
    const high = Math.max(clearZ, z, this.z);
    if (this.z < high - 1e-6) this.setZ(high, s.travelSpeed * 60);
    const dist = Math.hypot(x - this.x, y - this.y);
    if (dist >= 0.005) {
      this.lines.push(`G0 X${f3(x)} Y${f3(y)}${this.feed(s.travelSpeed * 60)}`);
      this.x = x;
      this.y = y;
      this.travelMm += dist;
      this.timeSec += moveTime(dist, s.travelSpeed, this.accel);
    }
    if (Math.abs(this.z - z) > 1e-6) this.setZ(z, s.travelSpeed * 60);
    this.unretract({ ...s, retract: true }, len, true);
  }

  /** Extrude straight from the current position to (x, y), slower when the hotend cannot melt that much. */
  extrudeTo(x: number, y: number, e: number, feedRate: number, speed: number): void {
    const dist = Math.hypot(x - this.x, y - this.y);
    if (dist < 1e-5) return;
    const flow = ((e * this.filamentArea) / dist) * speed;
    if (this.maxFlow > 0 && flow > this.maxFlow) {
      speed *= this.maxFlow / flow;
      feedRate = Math.max(1, Math.floor(speed * 60));
    }
    this.lines.push(`G1 X${f3(x)} Y${f3(y)} E${f5(e)}${this.feed(feedRate)}`);
    this.planMove(x - this.x, y - this.y, speed);
    this.lastSeg = { sx: this.x, sy: this.y, ex: x, ey: y, len: dist };
    this.x = x;
    this.y = y;
    this.extrudedMm += dist;
    this.filamentMm += e;
  }

  toString(): string {
    return `${this.lines.join('\n')}\n`;
  }
}
