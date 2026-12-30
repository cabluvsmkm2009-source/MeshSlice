import type { ReactNode } from 'react';
import type { GizmoMode } from './store';

/** Names of the icons used in the Edit menu icon grids and the bar at the bottom of the view. */
export type ToolIconName =
  | 'move'
  | 'rotate'
  | 'scale'
  | 'layflat'
  | 'measure'
  | 'sketch'
  | 'paint'
  | 'select'
  | 'direct'
  | 'smooth'
  | 'simplify'
  | 'drop'
  | 'center'
  | 'mirror'
  | 'arrange'
  | 'hollow'
  | 'round'
  | 'chamfer'
  | 'cut'
  | 'combine'
  | 'blocker'
  | 'pattern'
  | 'split'
  | 'repair'
  | 'bedfit'
  | 'layer';

const TOOL_ICONS: Record<ToolIconName, ReactNode> = {
  // Four-way arrows, like the move tool in Photoshop and Blender.
  move: (
    <>
      <path d="M12 3v18" />
      <path d="M3 12h18" />
      <path d="M9 6l3-3 3 3" />
      <path d="M9 18l3 3 3-3" />
      <path d="M6 9l-3 3 3 3" />
      <path d="M18 9l3 3-3 3" />
    </>
  ),
  // Circular arrow that runs around and ends in an arrowhead.
  rotate: (
    <>
      <path d="M19.5 14.7A8 8 0 1 1 16.6 5.4" />
      <path d="M16.6 1.6v3.8h-3.8" />
    </>
  ),
  // Two-headed diagonal arrow, like a resize handle.
  scale: (
    <>
      <path d="M5 19L19 5" />
      <path d="M11 5h8v8" />
      <path d="M13 19H5v-8" />
    </>
  ),
  // A face tilted above the bed, with an arrow down to the bed.
  layflat: (
    <>
      <path d="M12 3l5.2 4.3L12 11.6 6.8 7.3 12 3z" />
      <path d="M12 11.6v5.6" />
      <path d="M9.2 14.6l2.8 2.8 2.8-2.8" />
      <path d="M4.5 20.5h15" />
    </>
  ),
  // Diagonal ruler with tick marks.
  measure: (
    <g transform="rotate(-45 12 12)">
      <rect x="2.5" y="8.2" width="19" height="7.6" rx="1.4" />
      <path d="M6.5 8.2v2.8" />
      <path d="M10 8.2v4.2" />
      <path d="M13.5 8.2v2.8" />
      <path d="M17 8.2v4.2" />
    </g>
  ),
  // Pencil, like a drawing or sketching tool.
  sketch: (
    <>
      <path d="M4 20l1-4L16 5l3 3L8 19l-4 1z" />
      <path d="M14 7l3 3" />
    </>
  ),
  // Paint brush.
  paint: (
    <>
      <path d="M9.06 11.9l8.07-8.06a2.85 2.85 0 1 1 4.03 4.03l-8.06 8.08" />
      <path d="M7.07 14.94c-1.66 0-3 1.35-3 3.02 0 1.33-2.5 1.52-2 2.02 1.08 1.1 2.49 2.02 4 2.02 2.2 0 4-1.8 4-4.04a3.01 3.01 0 0 0-3-3.02z" />
    </>
  ),
  // Dashed selection box with a pointer inside.
  select: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="1.6" strokeDasharray="3 2.4" />
      <path d="M8.5 9l6.6 2.8-2.7 1.2 2 2.7-1.3.9-2-2.7-1.7 2.2z" />
    </>
  ),
  // Cube with an arrow up from its top face: pull a face out, or work an edge.
  direct: (
    <>
      <path d="M12 7.4V2.8" />
      <path d="M9.5 5.2L12 2.7l2.5 2.5" />
      <path d="M12 8.8l6.6 3.3v6.5L12 21.9l-6.6-3.3v-6.5L12 8.8z" />
      <path d="M12 15.35l6.6-3.25" />
      <path d="M12 15.35v6.55" />
      <path d="M12 15.35L5.4 12.1" />
    </>
  ),
  // Wavy line over a flat base: smooth or soften the surface.
  smooth: (
    <>
      <path d="M3 13c2.5-5.5 5-5.5 7.5 0s5 5.5 7.5 0 3-3.5 3-3.5" />
      <path d="M4 19h16" />
    </>
  ),
  // Three lines of falling length: fewer triangles.
  simplify: (
    <>
      <path d="M4 7h16" />
      <path d="M7 12h10" />
      <path d="M10 17h4" />
    </>
  ),
  // Arrow down to the bed line.
  drop: (
    <>
      <path d="M12 4v11" />
      <path d="M8 11l4 4 4-4" />
      <path d="M4 20h16" />
    </>
  ),
  // Target: move the object to the plate center.
  center: (
    <>
      <circle cx="12" cy="12" r="6" />
      <path d="M12 2.5v3.5" />
      <path d="M12 18v3.5" />
      <path d="M2.5 12H6" />
      <path d="M18 12h3.5" />
      <path d="M12 12h.01" />
    </>
  ),
  // Two shapes shown across a dashed mirror line.
  mirror: (
    <>
      <path d="M12 3v18" strokeDasharray="2.2 2.6" />
      <path d="M9 8.5L4.5 12 9 15.5v-7z" />
      <path d="M15 8.5l4.5 3.5-4.5 3.5v-7z" />
    </>
  ),
  // Four tiles on a grid: lay the objects out on the plate.
  arrange: (
    <>
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.4" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.4" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.4" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.4" />
    </>
  ),
  // Box with a hollow inside: keep a wall.
  hollow: (
    <>
      <rect x="3.5" y="3.5" width="17" height="17" rx="2.5" />
      <rect x="8" y="8" width="8" height="8" rx="1.2" />
    </>
  ),
  // Box with a rounded corner.
  round: <path d="M4 20V9a5 5 0 0 1 5-5h11v16H4z" />,
  // Box with a cut (chamfered) corner.
  chamfer: <path d="M4 20V9l5-5h11v16H4z" />,
  // Box split by a plane line.
  cut: (
    <>
      <path d="M4 5h16v14H4z" />
      <path d="M3 19L21 5" />
    </>
  ),
  // Two overlapping shapes: union, subtract or intersect.
  combine: (
    <>
      <rect x="3.5" y="3.5" width="11" height="11" rx="1.6" />
      <rect x="9.5" y="9.5" width="11" height="11" rx="1.6" />
    </>
  ),
  // Circle with a slash: stops support where it sits.
  blocker: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M6.4 17.6L17.6 6.4" />
    </>
  ),
  // Four squares: copies in a row or a ring.
  pattern: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </>
  ),
  // Two pieces pulled apart: split into parts.
  split: (
    <>
      <path d="M12 3v2.5M12 8.5v3M12 14.5v3M12 19v2" />
      <path d="M3 8l4 4-4 4z" />
      <path d="M21 8l-4 4 4 4z" />
    </>
  ),
  // Block cut in two halves: split a model that is too big for the bed.
  bedfit: (
    <>
      <rect x="3" y="6.5" width="7" height="11" rx="1.4" />
      <rect x="14" y="6.5" width="7" height="11" rx="1.4" />
      <path d="M12 3v18" strokeDasharray="2.2 2.6" />
      <path d="M10.2 12H6" />
      <path d="M13.8 12H18" />
    </>
  ),
  // Stacked layers over a support post: make overhangs printable.
  layer: (
    <>
      <path d="M4 8l8-4 8 4-8 4-8-4z" />
      <path d="M4 12l8 4 8-4" />
      <path d="M4 16l8 4 8-4" />
      <path d="M12 16v5" />
    </>
  ),
  // Adhesive bandage: check and repair the mesh.
  repair: (
    <g transform="rotate(-45 12 12)">
      <rect x="2.5" y="8" width="19" height="8" rx="4" />
      <rect x="9" y="8" width="6" height="8" />
      <path d="M5.5 11v2" />
      <path d="M18.5 11v2" />
    </g>
  ),
};

/** Gizmo modes shown as icon buttons: Move, Rotate and Scale. */
export const GIZMO_MODES: { id: GizmoMode; label: string; title: string; icon: ToolIconName }[] = [
  { id: 'translate', label: 'Move', title: 'Move: drag the arrows (M)', icon: 'move' },
  { id: 'rotate', label: 'Rotate', title: 'Rotate: drag the rings (R)', icon: 'rotate' },
  { id: 'scale', label: 'Scale', title: 'Scale: drag the handles (S)', icon: 'scale' },
];

/** One tool icon, drawn in the same line style as the rail icons. */
export function ToolIcon({ name }: { name: ToolIconName }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {TOOL_ICONS[name]}
    </svg>
  );
}
