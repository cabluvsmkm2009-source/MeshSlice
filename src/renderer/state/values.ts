// Small values that several parts of the store share.

export const PALETTE = ['#6ea8fe', '#f4a261', '#2dd4bf', '#c084fc', '#fb7185', '#93c5fd', '#facc15'];
export const DEG = Math.PI / 180;
let counter = 0;
export const uid = () => `obj_${++counter}_${Math.random().toString(36).slice(2, 7)}`;
export const plateUid = () => `plate_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

/** Simulation state fields when no simulation runs. */
export const SIM_OFF = { simulating: false, simPlaying: false, simTime: 0, simTotal: 0 };
