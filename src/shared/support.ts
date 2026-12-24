/** Default support density: 50% for small parts, 60% for parts 80 mm or larger (largest size). */
export const SUPPORT_DENSITY_SMALL = 50;
export const SUPPORT_DENSITY_LARGE = 60;
export const SUPPORT_LARGE_OBJECT_MM = 80;

/** Pick the default support density from the size of an object in mm (x, y, z). Null = no object: 50%. */
export function defaultSupportDensity(dims: [number, number, number] | null): number {
  if (!dims) return SUPPORT_DENSITY_SMALL;
  const largest = Math.max(dims[0], dims[1], dims[2]);
  return largest >= SUPPORT_LARGE_OBJECT_MM ? SUPPORT_DENSITY_LARGE : SUPPORT_DENSITY_SMALL;
}
