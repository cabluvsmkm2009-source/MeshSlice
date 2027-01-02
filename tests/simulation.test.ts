import { beforeEach, describe, expect, test } from 'bun:test';
import type { ParsedGcode } from '../src/core/parseGcode';
import { SIM_SPEEDS, SIM_START_SPEED } from '../src/core/simulate';
import { useStore } from '../src/renderer/store';
import { staleSlice } from '../src/renderer/store-helpers';
import type { AppState } from '../src/renderer/store-types';

// Three layers, two 10 mm extrusion segments each and one 10 mm travel per layer.
// Time line: 0.3 s layer change + 10/150 s travel + 2 * 10/60 s extrusion = 0.7 s per layer, 2.1 s total.
const preview: ParsedGcode = {
  segments: new Float32Array([
    0, 0, 0.2, 10, 0, 0.2, 10, 0, 0.2, 20, 0, 0.2, 0, 0, 0.4, 10, 0, 0.4, 10, 0, 0.4, 20, 0, 0.4, 0, 0, 0.6, 10, 0, 0.6, 10, 0, 0.6, 20, 0,
    0.6,
  ]),
  colors: new Float32Array(36),
  travels: new Float32Array([0, 0, 0.2, 0, 10, 0.2, 0, 0, 0.4, 0, 10, 0.4, 0, 0, 0.6, 0, 10, 0.6]),
  layers: [
    { index: 0, z: 0.2, segStart: 0, travelStart: 0 },
    { index: 1, z: 0.4, segStart: 2, travelStart: 1 },
    { index: 2, z: 0.6, segStart: 4, travelStart: 2 },
  ],
  segCount: 6,
  travelCount: 3,
};

const TOTAL = 2.1;
const LAYER_START = [0, 0.7, 1.4];

beforeEach(() => {
  useStore.setState({
    preview,
    previewLayer: 2,
    sliceStats: null,
    sliceSource: 'Built-in',
    gcode: 'G1 X1',
    mode: 'preview',
    objects: [],
    busy: false,
    simulating: false,
    simPlaying: false,
    simTime: 0,
    simTotal: 0,
    simSpeed: 60,
    notice: null,
  });
});

describe('print simulation controls', () => {
  test('a new simulation starts at 10 times speed', () => {
    expect(SIM_SPEEDS).toEqual([1, 5, 10, 30, 60, 120, 300, 600]);
    expect(SIM_START_SPEED).toBe(10);
    expect(SIM_SPEEDS).toContain(SIM_START_SPEED);
    useStore.getState().startSimulation();
    expect(useStore.getState().simSpeed).toBe(10);
    // A picked speed lasts for this run; the next simulation starts at 10× again.
    useStore.getState().setSimSpeed(120);
    expect(useStore.getState().simSpeed).toBe(120);
    useStore.getState().stopSimulation();
    useStore.getState().startSimulation();
    expect(useStore.getState().simSpeed).toBe(10);
    // A speed that is not a number falls back to the start speed.
    useStore.getState().setSimSpeed(Number.NaN);
    expect(useStore.getState().simSpeed).toBe(10);
  });

  test('a simulation starts at the first layer, plays and stops at the end', () => {
    useStore.getState().startSimulation();
    let s = useStore.getState();
    expect(s.simulating).toBe(true);
    expect(s.simPlaying).toBe(true);
    expect(s.simTime).toBe(0);
    expect(s.simTotal).toBeCloseTo(TOTAL, 5);
    expect(s.previewLayer).toBe(0);
    expect(s.simSpeed).toBe(10);

    // At 10× a tenth of a real second plays one second of the print.
    s.advanceSimulation(0.05);
    expect(useStore.getState().simTime).toBeCloseTo(0.5, 5);
    expect(useStore.getState().previewLayer).toBe(0);
    s = useStore.getState();
    s.advanceSimulation(0.05);
    s = useStore.getState();
    expect(s.simTime).toBeCloseTo(1.0, 5);
    expect(s.previewLayer).toBe(1);
    expect(s.simPlaying).toBe(true);

    s.advanceSimulation(0.2);
    s = useStore.getState();
    expect(s.simTime).toBeCloseTo(TOTAL, 5);
    expect(s.previewLayer).toBe(2);
    expect(s.simPlaying).toBe(false);
  });

  test('play at the end restarts from the start; pause stops the time', () => {
    useStore.getState().startSimulation();
    useStore.getState().seekSimulation(999);
    expect(useStore.getState().simTime).toBeCloseTo(TOTAL, 5);
    expect(useStore.getState().previewLayer).toBe(2);

    useStore.getState().setSimPlaying(true);
    let s = useStore.getState();
    expect(s.simPlaying).toBe(true);
    expect(s.simTime).toBe(0);
    expect(s.previewLayer).toBe(0);

    s.setSimPlaying(false);
    s = useStore.getState();
    expect(s.simPlaying).toBe(false);
    s.advanceSimulation(1);
    expect(useStore.getState().simTime).toBe(0);
  });

  test('fast forward, rewind, seek and the layer slider move the simulated time', () => {
    useStore.getState().startSimulation();
    useStore.getState().setSimPlaying(false);
    useStore.getState().seekSimulation(1.0);
    let s = useStore.getState();
    expect(s.simTime).toBeCloseTo(1.0, 5);
    expect(s.previewLayer).toBe(1);

    s.stepSimulation(0.5);
    s = useStore.getState();
    expect(s.simTime).toBeCloseTo(1.5, 5);
    expect(s.previewLayer).toBe(2);

    s.stepSimulation(-0.6);
    s = useStore.getState();
    expect(s.simTime).toBeCloseTo(0.9, 5);
    expect(s.previewLayer).toBe(1);

    s.stepSimulation(-50);
    expect(useStore.getState().simTime).toBe(0);
    expect(useStore.getState().previewLayer).toBe(0);
    s = useStore.getState();
    s.seekSimulation(Number.NaN);
    expect(useStore.getState().simTime).toBe(0);

    useStore.getState().setPreviewLayer(2);
    s = useStore.getState();
    expect(s.simTime).toBeCloseTo(LAYER_START[2], 5);
    expect(s.previewLayer).toBe(2);
    useStore.getState().setPreviewLayer(-5);
    s = useStore.getState();
    expect(s.simTime).toBe(0);
    expect(s.previewLayer).toBe(0);
  });

  test('stop, switching to Model and a stale slice turn the simulation off', () => {
    useStore.getState().startSimulation();
    useStore.getState().advanceSimulation(0.5);
    useStore.getState().stopSimulation();
    let s = useStore.getState();
    expect(s.simulating).toBe(false);
    expect(s.simPlaying).toBe(false);
    expect(s.simTime).toBe(0);
    expect(s.simTotal).toBe(0);
    expect(s.previewLayer).toBe(2);

    // Switching to Model stops the simulation hidden in the other tab.
    useStore.getState().startSimulation();
    useStore.getState().setMode('model');
    s = useStore.getState();
    expect(s.mode).toBe('model');
    expect(s.simulating).toBe(false);
    expect(s.simPlaying).toBe(false);
    expect(s.simTime).toBe(0);
    expect(s.simTotal).toBe(0);
    expect(s.previewLayer).toBe(2);

    // A stale slice clears the preview and the simulation fields.
    useStore.getState().setMode('preview');
    useStore.getState().startSimulation();
    expect(useStore.getState().simulating).toBe(true);
    const patch = staleSlice(useStore.getState());
    expect(patch.preview).toBeNull();
    expect(patch.simulating).toBe(false);
    expect(patch.simPlaying).toBe(false);
    expect(patch.simTime).toBe(0);
    expect(patch.simTotal).toBe(0);
    useStore.setState(patch);
    s = useStore.getState();
    expect(s.mode).toBe('model');
    expect(s.simulating).toBe(false);
  });

  test('start does nothing without a preview; the time estimate scales the time line', () => {
    useStore.setState({ preview: null });
    useStore.getState().startSimulation();
    expect(useStore.getState().simulating).toBe(false);

    const stats = { timeSec: 42 } as unknown as AppState['sliceStats'];
    useStore.setState({ preview, sliceStats: stats });
    useStore.getState().startSimulation();
    const s = useStore.getState();
    expect(s.simulating).toBe(true);
    expect(s.simTotal).toBeCloseTo(42, 5);
    expect(s.simSpeed).toBe(10);

    // Non-simulation calls leave the simulation state alone.
    useStore.getState().setMode('preview');
    expect(useStore.getState().simulating).toBe(true);
  });
});
