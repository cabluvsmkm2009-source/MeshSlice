import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { clearingLines, clearingProblem, stepClearing } from '../src/core/bedClearing';
import { failureScore } from '../src/core/failureScore';
import {
  evaluateFailure,
  FAIL_STREAK,
  newFailureWatch,
  QUIET_AFTER_RESUME_MS,
  resumeFailureWatch,
  STUCK_FRAMES,
  WARMUP_SAMPLES,
} from '../src/core/failureWatch';
import { bambuJobName, gcodeFilaments, gcodeMachine, machineProblem, stampMachine } from '../src/core/machineMatch';
import { qrCode, qrPath } from '../src/core/qr';
import { cleanSpools, gramsUsed, spoolProblem, takeFromSpool } from '../src/core/spools';
import type { PrinterConfig, PrinterStatus } from '../src/shared/api';

const status = (patch: Partial<PrinterStatus> = {}): PrinterStatus => ({
  state: 'idle',
  stateText: '',
  fileName: '',
  progress: 100,
  layer: null,
  layers: null,
  nozzleTemp: 30,
  nozzleTarget: 0,
  bedTemp: 60,
  bedTarget: 0,
  timeElapsed: null,
  timeRemaining: null,
  ...patch,
});

describe('printer match', () => {
  test('the printer comes from the slicer comments or from the MeshSlice label', () => {
    expect(gcodeMachine('; printer_model = Bambu Lab A1\n; printer_settings_id = "Bambu Lab A1 0.4 nozzle"\n')).toBe(
      'Bambu Lab A1 0.4 nozzle',
    );
    expect(gcodeMachine('; printer_model = \n; printer_settings_id = MeshSlice\n')).toBe('');
    const stamped = stampMachine('G28', 'Ender 3\nM112');
    expect(gcodeMachine(stamped)).toBe('Ender 3 M112');
    expect(stamped.split('\n').filter((l) => l && !l.startsWith(';'))).toEqual(['G28']);
    expect(stampMachine(stamped, 'Other')).toBe(stamped);
  });

  test('a known mismatch is refused, and a Bambu Lab printer needs a known match', () => {
    const p = { name: 'P', kind: 'octoprint' as const, model: 'Ender 3' };
    expect(machineProblem('ender  3', p)).toBe('');
    expect(machineProblem('Prusa MK4', p)).toContain('sliced for Prusa MK4');
    expect(machineProblem('', p)).toBe('');
    expect(machineProblem('', p, true)).not.toBe('');
    expect(machineProblem('Bambu Lab A1 0.4 nozzle', { ...p, model: '' })).not.toBe('');
    expect(machineProblem('', { ...p, kind: 'bambu', model: 'Bambu Lab A1 0.4 nozzle' })).not.toBe('');
  });

  test('filament list and job names', () => {
    expect(gcodeFilaments('; filament: 1,3\n')).toEqual([1, 3]);
    expect(gcodeFilaments('G28')).toEqual([1]);
    expect(bambuJobName('My part, v2.gcode')).toBe('My_part_v2');
    expect(bambuJobName('/cache/My_part_v2.gcode.3mf')).toBe('My_part_v2');
  });
});

describe('spools', () => {
  test('a finished print uses the plan, a stopped one a part of it', () => {
    expect(gramsUsed(20, 'completed', 3)).toBe(20);
    expect(gramsUsed(20, 'cancelled', 25)).toBe(5);
    expect(gramsUsed(20, 'error', NaN)).toBe(0);
    expect(gramsUsed(null, 'completed', 100)).toBe(0);
  });

  test('bad spools are dropped and the weight never goes below zero', () => {
    const spools = cleanSpools([
      { id: 'a', name: 'Black', totalGrams: 1000, remainingGrams: 1200, colorHex: '#00ff00' },
      { id: 'a', totalGrams: 1, remainingGrams: 1 },
      { id: 'b', totalGrams: 0, remainingGrams: 0 },
      null,
    ]);
    expect(spools).toEqual([{ id: 'a', name: 'Black', material: '', colorHex: '00FF00', totalGrams: 1000, remainingGrams: 1000 }]);
    expect(takeFromSpool(spools, 'a', 1500)[0].remainingGrams).toBe(0);
    const p = { name: 'P' } as PrinterConfig;
    expect(spoolProblem(p, 5, 6)).toContain('5 g');
    expect(spoolProblem(p, null, 6)).toBe('');
  });
});

describe('bed clearing', () => {
  const cfg = { autoClear: 'gcode' as const, clearBedTemp: 35 };
  test('waits for a cool bed, sends once, then confirms after the wait', () => {
    const cooling = { phase: 'cooling' as const, until: 0 };
    expect(stepClearing(cooling, cfg, status(), '', 0)).toEqual({ next: cooling, action: 'none' });
    expect(stepClearing(cooling, cfg, status({ bedTemp: null }), '', 0).action).toBe('none');
    const sent = stepClearing(cooling, cfg, status({ bedTemp: 35 }), '', 0);
    expect(sent).toEqual({ next: { phase: 'clearing', until: 0 }, action: 'send' });
    expect(stepClearing(sent.next!, cfg, status({ bedTemp: 30 }), '', 1).action).toBe('none');
    const settling = { phase: 'settling' as const, until: 10 };
    expect(stepClearing(settling, cfg, status(), '', 9).action).toBe('none');
    expect(stepClearing(settling, cfg, status(), '', 10)).toEqual({ next: null, action: 'confirm' });
  });

  test('a new print, an alert or a lost printer ends it without a confirmation', () => {
    const settling = { phase: 'settling' as const, until: 0 };
    for (const s of [status({ state: 'printing' }), status({ state: 'offline' }), undefined]) {
      expect(stepClearing(settling, cfg, s, '', 5)).toEqual({ next: null, action: 'none' });
    }
    expect(stepClearing(settling, cfg, status(), 'stalled', 5)).toEqual({ next: null, action: 'none' });
  });

  test('setup problems are named', () => {
    expect(clearingLines('G28 ; home\n\n; only text\nG1 Y200')).toEqual(['G28', 'G1 Y200']);
    expect(clearingProblem({ kind: 'moonraker', autoClear: 'gcode', clearGcode: '; x' })).not.toBe('');
    expect(clearingProblem({ kind: 'prusalink', autoClear: 'gcode', clearGcode: 'G28' })).not.toBe('');
    expect(clearingProblem({ kind: 'bambu', autoClear: 'gcode', clearGcode: 'G28', bambuMode: 'connect' })).toContain('Developer Mode');
    expect(clearingProblem({ kind: 'prusalink', autoClear: 'file' })).toBe('');
  });
});

describe('failure watch', () => {
  const feed = (scores: number[], start = newFailureWatch('k')) => {
    let state = start;
    const failedAt: number[] = [];
    scores.forEach((s, i) => {
      const r = evaluateFailure(state, s, `f${i}-${Math.random()}`, i * 10_000);
      state = r.state;
      if (r.failed) failedAt.push(i);
    });
    return { state, failedAt };
  };

  test('one bad picture is not a failure, a lasting one is reported once', () => {
    expect(feed([0, 0, 0, 1, 0, 0, 1, 1, 0]).failedAt).toEqual([]);
    expect(feed([0, 0, 0, 0, 1, 1, 1, 1, 1]).failedAt).toEqual([4 + FAIL_STREAK - 1]);
    expect(feed(Array(WARMUP_SAMPLES).fill(1)).failedAt).toEqual([]);
  });

  test('after a resume it stays quiet for a while, then watches again', () => {
    const { state } = feed([0, 0, 0, 0, 1, 1, 1]);
    let s = resumeFailureWatch(state, 0);
    const fails: number[] = [];
    for (let i = 1; i < 80; i++) {
      const r = evaluateFailure(s, 1, `n${i}`, i * 10_000);
      s = r.state;
      if (r.failed) fails.push(i * 10_000);
    }
    expect(fails).toEqual([QUIET_AFTER_RESUME_MS]);
  });

  test('a camera that repeats one picture counts as not watching', () => {
    const s = newFailureWatch('k');
    let r = evaluateFailure(s, 1, 'same', 0);
    for (let i = 1; i < STUCK_FRAMES; i++) r = evaluateFailure(r.state, 1, 'same', i);
    expect(r).toMatchObject({ stuck: true, failed: false });
  });

  test('overlapping boxes count once and noise does not count', () => {
    const boxes = [0, 0, 0.5, 0.5, 0.01, 0, 0.5, 0.5, 0.6, 0.6, 0.9, 0.9, 0, 0, 1, 1];
    expect(failureScore(boxes, [0.5, 0.4, 0.2, 0.05])).toBeCloseTo(0.7);
    expect(failureScore(boxes, [0.9, 0, 0.9, 0])).toBe(1);
    expect(failureScore([], [])).toBe(0);
  });
});

test('QR code: the size fits the text, and the pattern is one that a real reader accepted', () => {
  const text = 'http://192.168.1.50:8787/#'.padEnd(58, 'aZ9_-').slice(0, 58);
  const code = qrCode(text)!;
  expect(code.length).toBe(33);
  expect(createHash('sha256').update(qrPath(code)).digest('hex').slice(0, 16)).toBe('5157d2fdb2d54b67');
  expect(qrCode('x'.repeat(300))).toBeNull();
});
