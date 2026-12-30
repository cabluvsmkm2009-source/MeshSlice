// The mechanical side of a simulated printer. It writes down every mistake that would damage a
// real one: a start on a bed that is not empty, a start during a print, a file for another model.
import { gcodeMachine } from '../../src/core/machineMatch';

export class SimMachine {
  state: 'idle' | 'printing' | 'paused' | 'finished' | 'stopped' = 'idle';
  file = '';
  progress = 0;
  bed = 60;
  partOnBed = false;
  prints: string[] = [];
  mistakes: string[] = [];
  lines: string[] = [];
  changed: () => void = () => undefined;

  /** clearsItself: the clearing G-code really removes the part. */
  constructor(
    readonly model: string,
    readonly clearsItself = false,
  ) {}

  start(file: string, gcode: string): void {
    if (this.state === 'printing' || this.state === 'paused') this.mistakes.push(`${file} started during ${this.file}`);
    if (this.partOnBed) this.mistakes.push(`${file} started on a bed with a part`);
    if (gcodeMachine(gcode) !== this.model) this.mistakes.push(`${file} was sliced for ${gcodeMachine(gcode) || 'nobody knows'}`);
    this.state = 'printing';
    this.file = file;
    this.progress = 0;
    this.partOnBed = true;
    this.bed = 60;
    this.prints.push(file);
    this.changed();
  }

  advance(percent: number): void {
    if (this.state === 'printing') {
      this.progress = Math.min(100, this.progress + percent);
      if (this.progress >= 100) this.state = 'finished';
    } else if (this.state !== 'paused') this.bed = Math.max(22, this.bed - percent);
    this.changed();
  }

  pause(): void {
    if (this.state === 'printing') this.state = 'paused';
    this.changed();
  }

  resume(): void {
    if (this.state === 'paused') this.state = 'printing';
    this.changed();
  }

  stop(): void {
    if (this.state === 'printing' || this.state === 'paused') this.state = 'stopped';
    this.changed();
  }

  gcodeLines(lines: string[]): void {
    if (this.state === 'printing' || this.state === 'paused') this.mistakes.push('clearing G-code during a print');
    if (this.bed > 35) this.mistakes.push('clearing G-code on a hot bed');
    this.lines.push(...lines);
    if (this.clearsItself) this.partOnBed = false;
  }

  /** A person takes the part off. */
  clearByHand(): void {
    this.partOnBed = false;
  }
}
