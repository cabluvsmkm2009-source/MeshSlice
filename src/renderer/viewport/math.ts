// Small angle and vector helpers shared by the 3D view modules.
export const RAD2DEG = 180 / Math.PI;
export const DEG2RAD = Math.PI / 180;

export const sameVec = (a: readonly number[], b: readonly number[], eps = 1e-6) =>
  Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps && Math.abs(a[2] - b[2]) < eps;
