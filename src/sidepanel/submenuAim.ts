// Diagonal-aim grace for submenu flyouts (the "safe triangle").
//
// Heading from an open submenu's trigger row toward an item in its flyout
// usually means cutting diagonally across the sibling rows in between. Those
// rows would normally close the submenu on hover. While the pointer stays
// inside the triangle spanned by where it last was on the trigger (the apex)
// and the flyout's near edge — and keeps making headway toward the flyout —
// the siblings are ignored instead.

export interface AimRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface SubmenuAim {
  /** Last pointer position on the trigger row: the triangle's apex. */
  x: number;
  y: number;
  /** Furthest horizontal progress made toward the flyout so far. */
  reach: number;
}

/** How far the apex is pulled back from the flyout, widening the triangle
    right where the pointer leaves the trigger. */
const APEX_BLEED = 8;
/** Slack above and below the flyout's near edge. */
const EDGE_PAD = 6;
/** How far the pointer may drift back from its furthest progress before it
    no longer counts as heading for the flyout. */
const RETREAT_TOLERANCE = 4;

export function startAim(x: number, y: number): SubmenuAim {
  return { x, y, reach: 0 };
}

/**
 * Whether a pointer at (x, y) is still on course from the trigger to the
 * flyout. Records the progress made on `aim`, so call it once per pointer
 * move.
 */
export function isAimingAt(
  aim: SubmenuAim,
  flyout: AimRect,
  x: number,
  y: number,
): boolean {
  // The flyout opens on whichever side has room, so work in "distance toward
  // the flyout" rather than left/right.
  const dir = (flyout.left + flyout.right) / 2 < aim.x ? -1 : 1;
  const nearX = dir < 0 ? flyout.right : flyout.left;
  const apexX = aim.x - dir * APEX_BLEED;

  const span = (nearX - apexX) * dir;
  const travelled = (x - apexX) * dir;
  if (span <= 0 || travelled < 0 || travelled > span) return false;

  if (travelled < aim.reach - RETREAT_TOLERANCE) return false;
  aim.reach = Math.max(aim.reach, travelled);

  const t = travelled / span;
  const top = aim.y + (flyout.top - EDGE_PAD - aim.y) * t;
  const bottom = aim.y + (flyout.bottom + EDGE_PAD - aim.y) * t;
  return y >= top && y <= bottom;
}
