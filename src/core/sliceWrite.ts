// Writes the toolpaths of a plate as G-code: start and end code, layer changes, tool changes and moves.
import type { Pt } from './infill';
import { GcodeWriter, endGcodeLines, f3, f5, printAcceleration, startGcodeLines, toolTemplateValues } from './gcode';
import type { SliceModel } from './sliceModel';
import { orderPaths, type PathBuckets, type ToolPath } from './toolpaths-core';
import type { Feature, PrintSettings } from './types';

/** Size of the prime tower square (mm). Small, so it clears the old color without much waste. */
export const PRIME_TOWER_SIZE = 20;

export interface PrimeTowerPlace {
  x0: number;
  y0: number;
  /** Width and depth of the square tower (mm). */
  size: number;
}

/**
 * Free spot for the prime tower: a small square near the back-right corner of the bed that does
 * not touch an object or its skirt or brim. Returns null when no spot fits on the bed.
 */
export function findPrimeTower(s: PrintSettings, bboxes: { min: number[]; max: number[] }[]): PrimeTowerPlace | null {
  const margin = 2;
  const size = Math.min(PRIME_TOWER_SIZE, s.bedX - 2 * margin, s.bedY - 2 * margin);
  if (size < 4) return null;
  // Keep the same clearance as the skirt or brim around the objects.
  const lw = Math.max(0.08, s.lineWidth);
  const adhesion =
    s.adhesion === 'brim'
      ? Math.max(0, s.brimWidth)
      : s.adhesion === 'skirt'
        ? Math.max(0, s.skirtDistance) + Math.max(0, s.skirtLoops) * lw
        : 0;
  const gap = 2 + adhesion;
  const free = (x0: number, y0: number) =>
    bboxes.every((b) => !(x0 < b.max[0] + gap && x0 + size > b.min[0] - gap && y0 < b.max[1] + gap && y0 + size > b.min[1] - gap));
  // Try positions from the back-right corner toward the front-left, in small steps.
  for (let x0 = s.bedX - margin - size; x0 >= margin - 1e-9; x0 -= 4) {
    for (let y0 = s.bedY - margin - size; y0 >= margin - 1e-9; y0 -= 4) {
      if (free(x0, y0)) return { x0, y0, size };
    }
  }
  return null;
}

/**
 * Prime the nozzle at the tower: print a few square loops inside the tower square at the current
 * layer with the active tool. Returns the last point the nozzle extruded at.
 */
function primeNozzle(
  w: GcodeWriter,
  tower: PrimeTowerPlace,
  zTop: number,
  h: number,
  lw: number,
  flow: number,
  filamentArea: number,
  speed: number,
  s: PrintSettings,
): Pt {
  const { x0, y0, size } = tower;
  const loops = 4;
  w.comment('TYPE:Prime tower');
  w.comment('COLOR:none');
  let end: Pt = [x0 + lw / 2, y0 + lw / 2];
  for (let k = 0; k < loops; k++) {
    const inset = lw * (k + 0.5);
    const x1 = x0 + inset;
    const y1 = y0 + inset;
    const x2 = x0 + size - inset;
    const y2 = y0 + size - inset;
    if (x2 - x1 < lw) break;
    // Start each loop at its front-right corner and go around it.
    w.travelTo(x2, y1, zTop, s);
    for (const [cx, cy] of [
      [x2, y2],
      [x1, y2],
      [x1, y1],
      [x2, y1],
    ] as Pt[]) {
      const len = Math.hypot(cx - w.x, cy - w.y);
      if (len < 1e-5) continue;
      const e = (len * lw * h * flow) / filamentArea;
      w.extrudeTo(cx, cy, e, speed * 60, speed);
      end = [cx, cy];
    }
  }
  return end;
}

/** Extra purge extrusion on the prime tower before a tool prints. */
function purgeAtTower(
  w: GcodeWriter,
  tower: PrimeTowerPlace,
  zTop: number,
  h: number,
  lw: number,
  flow: number,
  filamentArea: number,
  purgeLength: number,
  speed: number,
  s: PrintSettings,
): void {
  const len = Math.min(purgeLength, tower.size - 2 * lw);
  if (len <= 0) return;
  const y = tower.y0 + tower.size / 2;
  const x1 = tower.x0 + lw;
  const x2 = x1 + len;
  w.travelTo(x1, y, zTop, s);
  w.extrudeTo(x2, y, (len * lw * h * flow) / filamentArea, speed * 60, speed);
}

/** One layer to print: of the whole plate, or of one object when objects print one after the other. */
export interface Step {
  li: number;
  oi: number | null;
}

/** The order of the layers, and why objects can not print one after the other when that was asked. */
export function planSteps(m: SliceModel, s: PrintSettings): { steps: Step[]; seq: boolean; fallback: string } {
  const { objs, firstPrinted, lastPrinted, totalLayers, raftOn, toolCount } = m;
  // Sequential object printing: print all layers of one object before the next.
  // Supports, raft and prime tower need plate-wide layers, so those keep by-layer order.
  const seqRequested = s.printSequence === 'by-object' && objs.length > 1;
  const seq = seqRequested && !s.support && !raftOn && toolCount <= 1;
  const steps: { li: number; oi: number | null }[] = [];
  if (seq) {
    for (let oi = 0; oi < objs.length; oi++) {
      if (firstPrinted[oi] < 0 || lastPrinted[oi] < 0) continue;
      for (let li = firstPrinted[oi]; li <= lastPrinted[oi]; li++) steps.push({ li, oi });
    }
  } else {
    for (let li = 0; li < totalLayers; li++) steps.push({ li, oi: null });
  }

  if (!seqRequested || seq) return { steps, seq, fallback: '' };
  const reasons: string[] = [];
  if (s.support) reasons.push('support');
  if (raftOn) reasons.push('raft');
  if (toolCount > 1) reasons.push('tool changes');
  const verb = reasons.length === 1 && reasons[0] !== 'tool changes' ? 'needs' : 'need';
  return { steps, seq, fallback: `print_sequence_fallback=by-layer (${reasons.join(', ')} ${verb} by-layer)` };
}

/** The comments at the start of the file: which settings made it. */
function describePrint(w: GcodeWriter, m: SliceModel, s: PrintSettings, seq: boolean, tower: PrimeTowerPlace | null): void {
  const { objs, raftOn, raftLayers, toolCount, toolColors } = m;
  w.comment('generated by MeshSlice (built-in engine)');
  w.comment(`layer_height=${s.layerHeight} first_layer_height=${s.firstLayerHeight} line_width=${s.lineWidth}`);
  if (s.adaptiveLayers) w.comment(`adaptive_layers=1 min_layer_height=${s.minLayerHeight}`);
  if (s.variableLayerHeight && s.layerHeightBands.length > 0) {
    w.comment(`variable_layer_height=1 bands=${s.layerHeightBands.length}`);
  }
  const rangeCount = objs.reduce((n, o) => n + (o.heightRanges?.length ?? 0), 0);
  if (rangeCount > 0) w.comment(`height_ranges=${rangeCount}`);
  w.comment(`perimeters=${s.perimeters} top_layers=${s.topLayers} bottom_layers=${s.bottomLayers} wall_order=${s.wallOrder}`);
  w.comment(`infill_density=${s.infillDensity}% infill_pattern=${s.infillPattern} gap_fill=${s.gapFill}`);
  w.comment(`support=${s.support} adhesion=${s.adhesion}`);
  if (s.support)
    w.comment(`support_style=${s.supportStyle} interface_pattern=${s.supportInterfacePattern} placement=${s.supportPlacement}`);
  w.comment(
    `wall_generator=${s.wallGenerator} precise_walls=${s.preciseWalls} scarf_seam=${s.scarfSeam}${s.scarfSeam ? ` scarf_length=${s.scarfLength}` : ''}`,
  );
  if (raftOn) w.comment(`raft=1 layers=${raftLayers} expansion=${s.raftExpansion}`);
  if (seq) w.comment(`print_sequence=by-object objects=${objs.length}`);
  if (s.layerTempStep && s.layerTempStepHeight > 0) {
    w.comment(`layer_temperature_step=${s.layerTempStep} every ${s.layerTempStepHeight} mm`);
  }
  if (s.fuzzySkin && s.fuzzySkinThickness > 0) {
    w.comment(`fuzzy_skin=1 thickness=${s.fuzzySkinThickness} point_dist=${s.fuzzySkinPointDist}`);
  }
  if (objs.some((o) => (o.seamPaint?.length ?? 0) > 0)) w.comment('seam_paint=1');
  if (objs.some((o) => (o.fuzzyPaint?.length ?? 0) > 0)) w.comment('fuzzy_paint=1');
  if (toolCount > 1) {
    w.comment(`tools=${toolCount} (one per color)`);
    for (let ti = 0; ti < toolColors.length; ti++) {
      w.comment(
        `tool T${ti} color=${toolColors[ti]} temp=${Math.round(s.extruderTemps[ti] ?? s.nozzleTemp)} flow=${s.extruderFlows[ti] ?? s.flow} retract=${s.extruderRetractions[ti] ?? s.retractLength}`,
      );
    }
    if (s.purgeLength > 0 || s.oozeControl) w.comment(`tool_change purge=${s.purgeLength} ooze_control=${s.oozeControl ? 1 : 0}`);
  }
  if (toolCount > 1 && (s.primeTower || s.purgeLength > 0)) {
    if (tower) w.comment(`prime_tower=1 size=${tower.size} at=${f3(tower.x0)},${f3(tower.y0)}`);
    else w.comment('prime_tower=0 (no free spot on the plate)');
  }
}

/** Writes one layer after the other and keeps what the printer does now: place, tool, heat and fan. */
export class PlateWriter {
  readonly w = new GcodeWriter();
  private readonly toolValues: ReturnType<typeof toolTemplateValues>;
  private readonly tower: PrimeTowerPlace | null;
  private pos: Pt;
  private fanPct = 0;
  private activeTool = 0;
  private activePaint: string | null = null;
  private lastFeature: Feature | null = null;
  private layerTemp: number;

  constructor(
    private readonly m: SliceModel,
    private readonly s: PrintSettings,
    private readonly lw: number,
    private readonly filamentArea: number,
  ) {
    // Prime tower: a small square in a free corner, used after each tool change.
    this.tower = m.toolCount > 1 && (s.primeTower || s.purgeLength > 0) ? findPrimeTower(s, m.bboxes) : null;
    this.toolValues = toolTemplateValues(s, m.toolCount);
    this.pos = [s.bedX / 2, s.bedY / 2];
    this.layerTemp = this.toolTemp(0);
  }

  // Per-tool temperature, flow and retraction. Empty lists use the plate settings.
  private toolTemp(tool: number): number {
    return Math.round(this.s.extruderTemps[tool] ?? this.s.nozzleTemp);
  }
  private toolFlow(tool: number): number {
    return Math.max(0.05, (this.s.extruderFlows[tool] ?? this.s.flow) / 100);
  }
  private toolRetract(tool: number): number {
    return Math.max(0, this.s.extruderRetractions[tool] ?? this.s.retractLength);
  }

  start(seq: boolean, fallback: string, stepCount: number): void {
    const { s, w } = this;
    w.maxFlow = Math.max(0, s.maxVolumetricSpeed);
    w.filamentArea = this.filamentArea;
    if (fallback) w.comment(fallback);
    describePrint(w, this.m, s, seq, this.tower);
    const startLines = startGcodeLines(s, this.toolValues);
    for (const line of startLines) w.cmd(line);
    w.accel = printAcceleration(startLines, s.acceleration);
    // The engine writes absolute XYZ, relative extrusion, in millimeters. These
    // lines come after the start G-code, so a custom template cannot change them.
    w.cmd('G21 ; millimeters');
    w.cmd('G90 ; absolute coordinates');
    w.cmd('M83 ; relative extrusion');
    if (s.pressureAdvance > 0) {
      if (s.flavor === 'klipper') w.cmd(`SET_PRESSURE_ADVANCE ADVANCE=${f5(s.pressureAdvance)}`);
      else if (s.flavor === 'marlin') w.cmd(`M900 K${f5(s.pressureAdvance)}`);
    }
    // Klipper shows the layer number on its screen and in Moonraker when the G-code sends it.
    if (s.flavor === 'klipper') w.cmd(`SET_PRINT_STATS_INFO TOTAL_LAYER=${stepCount}`);
    w.toolRetract = this.toolRetract(0);
  }

  /** Put the paths of a layer in print order. */
  private order(buckets: PathBuckets, li: number): ToolPath[] {
    const { s } = this;
    const { toolCount } = this.m;
    const order: Feature[] = ['Skirt', 'Brim', 'Raft', 'Support'];
    if (s.wallOrder === 'outer-first') order.push('Wall-Outer', 'Wall-Inner');
    else order.push('Wall-Inner', 'Wall-Outer');
    order.push('Gap-Fill', 'Solid', 'Ironing', 'Infill');

    const ordered: ToolPath[] = [];
    let seed = li * 7919;
    // Group by tool so each color prints in one block in the layer. A plate with one tool
    // keeps the plain feature order.
    for (let tool = 0; tool < toolCount; tool++) {
      for (const feature of order) {
        const all = buckets[feature];
        if (all.length === 0) continue;
        const list = toolCount === 1 ? all : all.filter((p) => (p.tool ?? 0) === tool);
        if (list.length === 0) continue;
        seed += 17;
        for (const p of orderPaths(list, this.pos, s.seamPosition, seed)) ordered.push(p);
      }
    }
    return ordered;
  }

  /** Print one layer. `stepIdx` counts the layers in print order; a new object starts above everything that is finished. */
  layer(buckets: PathBuckets, step: Step, stepIdx: number, seq: boolean, newObject: boolean): void {
    const { s, w } = this;
    const { tops, firstPrinted, lastPrinted } = this.m;
    const { li, oi: only } = step;
    const ordered = this.order(buckets, li);
    if (ordered.length === 0) return;
    const zTop = tops[li];

    // Fan control: only on layers that print something. Bridge layers get full fan.
    const bridging = ordered.some((p) => p.bridge);
    const wantFan = bridging ? 100 : s.fanPercent > 0 && li >= s.fanFromLayer ? Math.min(100, s.fanPercent) : 0;
    if (wantFan !== this.fanPct) {
      if (wantFan > 0) w.cmd(`M106 S${Math.round((wantFan * 255) / 100)} ; fan on`);
      else w.cmd('M107 ; fan off');
      this.fanPct = wantFan;
    }

    w.comment('LAYER_CHANGE');
    w.comment(`LAYER:${seq ? stepIdx : li}`);
    w.comment(`Z:${f3(zTop)}`);
    if (s.flavor === 'klipper') w.cmd(`SET_PRINT_STATS_INFO CURRENT_LAYER=${stepIdx + 1}`);
    if (newObject) {
      // Move to the next object at a height that clears every finished object, then lower.
      let finishedTop = 0;
      for (let pj = 0; pj < (only ?? 0); pj++) {
        if (firstPrinted[pj] >= 0 && lastPrinted[pj] >= 0) finishedTop = Math.max(finishedTop, tops[lastPrinted[pj]]);
      }
      const clearZ = Math.max(finishedTop, zTop) + Math.max(1, s.zHop) + 2;
      const start = ordered[0].points[0];
      w.safeTravelTo(start[0], start[1], zTop, clearZ, s, this.toolRetract(this.activeTool));
      this.pos = [start[0], start[1]];
    } else {
      w.setZ(zTop, s.travelSpeed * 60);
    }
    // Per-layer temperature (temperature tower): change the nozzle temperature by one step
    // at the start of each height step, measured up from the bed.
    if (s.layerTempStep && s.layerTempStepHeight > 0 && li > 0) {
      const tempSteps = Math.floor((tops[li - 1] + 1e-6) / s.layerTempStepHeight);
      const temp = Math.max(0, Math.min(400, Math.round(this.toolTemp(this.activeTool) + tempSteps * s.layerTempStep)));
      if (temp !== this.layerTemp) {
        w.cmd(`M109 S${temp} ; layer temperature`);
        this.layerTemp = temp;
      }
    }

    this.lastFeature = null;
    for (const path of ordered) this.path(path, li);
    w.timeSec += 0.15; // per-layer overhead
  }

  private path(path: ToolPath, li: number): void {
    const { s, w } = this;
    const zTop = this.m.tops[li];
    const h = this.m.heights[li];
    const tool = path.tool ?? 0;
    if (tool !== this.activeTool) this.changeTool(tool, li);
    const pathPaint = path.paint ?? null;
    if (pathPaint !== this.activePaint) {
      w.comment(`COLOR:${pathPaint ?? 'none'}`);
      this.activePaint = pathPaint;
    }
    if (path.feature !== this.lastFeature) {
      w.comment(`TYPE:${path.feature}`);
      this.lastFeature = path.feature;
    }
    const pts = path.points;
    const first = pts[0];
    w.travelTo(first[0], first[1], zTop, s);
    this.pos = [first[0], first[1]];
    const feedRate = path.speed * 60;
    const count = path.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < count; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-5) continue;
      const width = path.width ?? this.lw;
      const segMul = path.segFlow?.[i] ?? 1;
      const e = (len * width * h * this.toolFlow(tool) * (path.flow ?? 1) * segMul) / this.filamentArea;
      w.extrudeTo(b[0], b[1], e, feedRate, path.speed);
      this.pos = [b[0], b[1]];
    }
  }

  private changeTool(tool: number, li: number): void {
    const { s, w, tower, lw, filamentArea } = this;
    const zTop = this.m.tops[li];
    const h = this.m.heights[li];
    const wallSpeed = li === 0 ? Math.min(s.firstLayerSpeed, s.wallSpeed) : s.wallSpeed;
    // Ooze control: retract and wipe the old tool before the change, then unretract the new one.
    if (s.oozeControl) w.retract({ ...s, wipeOnRetract: true }, this.toolRetract(this.activeTool), true);
    w.cmd(`T${tool} ; tool change`);
    this.activeTool = tool;
    w.toolRetract = this.toolRetract(tool);
    const nextTemp = this.toolTemp(tool);
    if (nextTemp !== this.layerTemp) {
      w.cmd(`M109 S${nextTemp} ; tool temperature`);
      this.layerTemp = nextTemp;
    }
    if (s.oozeControl) w.unretract(s, this.toolRetract(tool), true);
    // Prime tower: clear the old color at the tower before this tool prints model lines.
    if (tower) {
      this.pos = primeNozzle(w, tower, zTop, h, lw, this.toolFlow(tool), filamentArea, wallSpeed, s);
      if (s.purgeLength > 0) {
        purgeAtTower(w, tower, zTop, h, lw, this.toolFlow(tool), filamentArea, s.purgeLength, wallSpeed, s);
        this.pos = [tower.x0 + lw + Math.min(s.purgeLength, tower.size - 2 * lw), tower.y0 + tower.size / 2];
      }
      this.activePaint = null;
      this.lastFeature = null;
    }
  }

  end(): void {
    const { s, w } = this;
    w.comment('end of print');
    if (s.retract) w.retract(s);
    for (const line of endGcodeLines(s, this.toolValues)) w.cmd(line);
  }
}
