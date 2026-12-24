import type { PrintSettings } from './types';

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

/** Replace {placeholders} in a start/end G-code template and split it into lines. */
export function expandTemplate(template: string, s: PrintSettings): string[] {
  const vars: Record<string, string> = {
    nozzle_temp: String(Math.round(s.nozzleTemp)),
    bed_temp: String(Math.round(s.bedTemp)),
    bed_x: String(s.bedX),
    bed_y: String(s.bedY),
    bed_z: String(s.bedZ),
    layer_height: String(s.layerHeight),
    first_layer_height: String(s.firstLayerHeight),
    line_width: String(s.lineWidth),
    nozzle: String(s.nozzle),
    filament_diameter: String(s.filamentDiameter),
    flow: String(s.flow),
  };
  return template
    .replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? vars[k] : m))
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => l.trim().length > 0);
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
  timeSec = 0;
  accel = 3000;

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

  retract(s: PrintSettings): void {
    if (!s.retract || this.retracted) return;
    this.lines.push(`G1 E${f5(-s.retractLength)}${this.feed(s.retractSpeed * 60)}`);
    this.retracted = true;
    this.timeSec += moveTime(s.retractLength, s.retractSpeed, this.accel);
  }

  unretract(s: PrintSettings): void {
    if (!s.retract || !this.retracted) return;
    this.lines.push(`G1 E${f5(s.retractLength)}${this.feed(s.retractSpeed * 60)}`);
    this.retracted = false;
    this.timeSec += moveTime(s.retractLength, s.retractSpeed, this.accel);
  }

  /** Travel straight to (x, y) at layer height z, with optional retraction. */
  travelTo(x: number, y: number, z: number, s: PrintSettings): void {
    const dist = Math.hypot(x - this.x, y - this.y);
    if (dist < 0.005) return;
    const doRetract = s.retract && dist >= s.retractMinTravel;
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
    if (doRetract) this.unretract(s);
    this.x = x;
    this.y = y;
    this.travelMm += dist;
    this.timeSec += moveTime(dist, s.travelSpeed, this.accel);
  }

  /** Extrude straight from the current position to (x, y). */
  extrudeTo(x: number, y: number, e: number, feedRate: number, speed: number): void {
    const dist = Math.hypot(x - this.x, y - this.y);
    if (dist < 1e-5) return;
    this.lines.push(`G1 X${f3(x)} Y${f3(y)} E${f5(e)}${this.feed(feedRate)}`);
    this.x = x;
    this.y = y;
    this.extrudedMm += dist;
    this.filamentMm += e;
    this.timeSec += moveTime(dist, speed, this.accel);
  }

  toString(): string {
    return this.lines.join('\n') + '\n';
  }
}
