// Camera fit math for focusing a selected object (the F key).

export interface CameraFit {
  /** Distance from the target along the view direction, in mm. */
  distance: number;
  /** Nearest clip plane, in mm. */
  near: number;
  /** Farthest clip plane, in mm. */
  far: number;
  /** Smallest orbit distance, in mm. */
  minDistance: number;
  /** Largest orbit distance, in mm. */
  maxDistance: number;
}

/**
 * Fit a bounding sphere of radius r (mm) in the camera view.
 * fovDeg is the vertical field of view and aspect is width / height.
 * bedRadius is half the plate diagonal in mm.
 */
export function fitCamera(r: number, fovDeg: number, aspect: number, bedRadius: number, margin = 1.2): CameraFit {
  const safeR = Math.max(0.25, Number.isFinite(r) ? r : 0.25);
  const halfFov = (Math.max(10, Math.min(120, Number.isFinite(fovDeg) ? fovDeg : 42)) * Math.PI) / 360;
  const tanV = Math.tan(halfFov);
  const sinV = Math.sin(halfFov);
  // The same field of view in the width direction.
  const tanH = tanV * Math.max(0.2, Number.isFinite(aspect) ? aspect : 1);
  const sinH = tanH / Math.sqrt(1 + tanH * tanH);
  // The sphere must fit in both the height and the width.
  const distance = (safeR / Math.max(0.01, Math.min(sinV, sinH))) * margin;
  const plate = Math.max(Number.isFinite(bedRadius) ? bedRadius : 0, safeR * 2, 1);
  return {
    distance,
    near: Math.max(0.05, Math.min(plate * 0.02, safeR * 0.05)),
    far: Math.max(plate * 30, distance + safeR * 20),
    minDistance: Math.max(0.05, Math.min(5, safeR * 0.2)),
    maxDistance: Math.max(plate * 8, distance * 3),
  };
}
