import type { CrossSection } from 'manifold-3d';
import { crossSectionPolygons } from './crossSection';
import { scanlineSegments } from './infill';
import { pushRing, type PathBuckets } from './toolpaths-core';
import type { PrintSettings } from './types';

// ---- Adhesion: skirt and brim on the first layer. ----

export function addSkirtPaths(buckets: PathBuckets, base: CrossSection, s: PrintSettings, lw: number, alignedSeam: boolean): void {
  for (let j = 0; j < s.skirtLoops; j++) {
    const dist = Math.max(0.2, s.skirtDistance) + (j + 0.5) * lw;
    const ring = base.offset(dist, 'Round');
    for (const poly of crossSectionPolygons(ring)) {
      pushRing(buckets, 'Skirt', poly, Math.min(s.firstLayerSpeed, s.skirtSpeed), alignedSeam, lw);
    }
    ring.delete();
  }
}

export function addBrimPaths(buckets: PathBuckets, footprint: CrossSection, s: PrintSettings, lw: number, alignedSeam: boolean): void {
  // Round to the nearest line count so the brim does not grow past the set width.
  const loops = Math.max(1, Math.min(60, Math.round(s.brimWidth / lw)));
  for (let k = 0; k < loops; k++) {
    const ring = footprint.offset((k + 0.5) * lw, 'Round');
    if (!ring.isEmpty()) {
      for (const poly of crossSectionPolygons(ring)) {
        pushRing(buckets, 'Brim', poly, Math.min(s.firstLayerSpeed, s.brimSpeed), alignedSeam, lw);
      }
    }
    ring.delete();
  }
}

// ---- Supports: sparse grid, dense on the top interface layers. ----

/** Tree support paths: two round walls along the branch region. Interface layers fill the region. */
function addTreeSupportPaths(
  buckets: PathBuckets,
  region: CrossSection,
  dense: boolean,
  s: PrintSettings,
  lw: number,
  speed: number,
): void {
  const lineSpeed = dense ? Math.min(s.supportInterfaceSpeed, speed) : speed;
  const maxLoops = dense ? 40 : 2;
  for (let k = 0; k < maxLoops; k++) {
    const ring = region.offset(-(k + 0.5) * lw, 'Round');
    if (ring.isEmpty() || ring.area() <= 1e-4) {
      ring.delete();
      break;
    }
    for (const poly of crossSectionPolygons(ring)) {
      pushRing(buckets, 'Support', poly, lineSpeed, false, lw);
    }
    ring.delete();
  }
}

export function addSupportPaths(
  buckets: PathBuckets,
  region: CrossSection,
  dense: boolean,
  s: PrintSettings,
  lw: number,
  speed: number,
  layerIndex = 0,
): void {
  const style = s.supportStyle;
  const lineSpeed = dense ? Math.min(s.supportInterfaceSpeed, speed) : speed;
  const polys = crossSectionPolygons(region);
  if (dense) {
    // Dense interface layers use the interface pattern for every support style.
    if (s.supportInterfacePattern === 'concentric') {
      for (let k = 0; k < 80; k++) {
        const ring = region.offset(-(k + 0.5) * lw, 'Round');
        if (ring.isEmpty() || ring.area() <= 1e-4) {
          ring.delete();
          break;
        }
        for (const poly of crossSectionPolygons(ring)) {
          pushRing(buckets, 'Support', poly, lineSpeed, false, lw);
        }
        ring.delete();
      }
      return;
    }
    const angles = s.supportInterfacePattern === 'grid' ? [0, 90] : [(layerIndex % 2) * 90];
    for (const angle of angles) {
      for (const [a, b] of scanlineSegments(polys, lw, angle)) {
        buckets.Support.push({ feature: 'Support', points: [a, b], closed: false, speed: lineSpeed });
      }
    }
    return;
  }
  if (style === 'organic') {
    // Round branch walls along the tree region.
    addTreeSupportPaths(buckets, region, false, s, lw, speed);
    return;
  }
  const spacing = lw / Math.max(0.05, s.supportDensity / 100);
  if (style === 'tree') {
    // A single branch outline plus a coarse cross lattice inside the tree region.
    for (const poly of polys) pushRing(buckets, 'Support', poly, lineSpeed, false, lw);
    for (const angle of [0, 90]) {
      for (const [a, b] of scanlineSegments(polys, spacing, angle)) {
        buckets.Support.push({ feature: 'Support', points: [a, b], closed: false, speed: lineSpeed });
      }
    }
    return;
  }
  if (style === 'snug') {
    // A support wall hugs the region outline; sparse lines fill the inside.
    for (const poly of polys) pushRing(buckets, 'Support', poly, lineSpeed, false, lw);
  }
  if (style === 'hybrid') addTreeSupportPaths(buckets, region, false, s, lw, speed);
  // Grid and hybrid use two crossing directions; normal uses one direction per layer.
  const angles = style === 'normal' ? [(layerIndex % 2) * 90] : [0, 90];
  for (const angle of angles) {
    for (const [a, b] of scanlineSegments(polys, spacing, angle)) {
      buckets.Support.push({ feature: 'Support', points: [a, b], closed: false, speed: lineSpeed });
    }
  }
}

/** Raft layers: dense base lines under the model footprint. The footprint is already expanded. */
export function addRaftPaths(
  buckets: PathBuckets,
  footprint: CrossSection,
  layerIndex: number,
  layers: number,
  s: PrintSettings,
  lw: number,
  alignedSeam: boolean,
): void {
  const polys = crossSectionPolygons(footprint);
  const spacing = lw;
  const isInterface = layerIndex === layers - 1;
  const angles = isInterface ? [45] : layerIndex % 2 === 0 ? [0] : [90];
  for (const angle of angles) {
    for (const [a, b] of scanlineSegments(polys, spacing, angle)) {
      buckets.Raft.push({ feature: 'Raft', points: [a, b], closed: false, speed: Math.min(s.firstLayerSpeed, s.supportSpeed) });
    }
  }
  // Outline loop on every raft layer keeps the pad edge clean.
  for (const poly of polys) {
    pushRing(buckets, 'Raft', poly, Math.min(s.firstLayerSpeed, s.supportSpeed), alignedSeam, lw);
  }
}
