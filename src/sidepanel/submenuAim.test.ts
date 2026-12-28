import { describe, expect, it } from 'vitest';
import { isAimingAt, startAim, type AimRect } from './submenuAim';

// Mirrors the real layout: the flyout sits to the left of the menu and runs
// from above the trigger row to well below it.
const leftFlyout: AimRect = { left: 30, right: 290, top: 35, bottom: 330 };
// Same flyout mirrored to the right of a trigger at x≈200.
const rightFlyout: AimRect = { left: 300, right: 560, top: 35, bottom: 330 };

describe('isAimingAt', () => {
  it('holds while cutting diagonally across sibling rows to a low item', () => {
    // From the middle of the trigger toward "New window" near the flyout's
    // bottom edge.
    const aim = startAim(430, 62);
    const path: Array<[number, number]> = [
      [410, 90],
      [385, 130],
      [355, 180],
      [325, 235],
      [300, 280],
    ];

    for (const [x, y] of path) {
      expect(isAimingAt(aim, leftFlyout, x, y)).toBe(true);
    }
  });

  it('lets go when the pointer drops straight down to a sibling row', () => {
    const aim = startAim(430, 62);

    expect(isAimingAt(aim, leftFlyout, 430, 110)).toBe(false);
  });

  it('lets go when the pointer moves away from the flyout', () => {
    const aim = startAim(430, 62);

    expect(isAimingAt(aim, leftFlyout, 470, 70)).toBe(false);
  });

  it('lets go once the pointer doubles back after making headway', () => {
    const aim = startAim(430, 62);

    expect(isAimingAt(aim, leftFlyout, 360, 150)).toBe(true);
    // A couple of pixels of wobble is fine…
    expect(isAimingAt(aim, leftFlyout, 362, 152)).toBe(true);
    // …but a real retreat is not, even though it is still inside the triangle.
    expect(isAimingAt(aim, leftFlyout, 400, 100)).toBe(false);
  });

  it('lets go when the pointer overshoots below the flyout', () => {
    const aim = startAim(430, 62);

    expect(isAimingAt(aim, leftFlyout, 300, 345)).toBe(false);
  });

  it('works the same for a flyout on the right', () => {
    const aim = startAim(200, 62);

    expect(isAimingAt(aim, rightFlyout, 250, 150)).toBe(true);
    expect(isAimingAt(aim, rightFlyout, 290, 280)).toBe(true);
    expect(isAimingAt(aim, rightFlyout, 200, 110)).toBe(false);
  });

  it('never holds when the pointer starts right at the flyout edge', () => {
    // Trigger apex already past the flyout's near edge: no triangle to speak of.
    const aim = startAim(280, 62);

    expect(isAimingAt(aim, leftFlyout, 280, 120)).toBe(false);
  });
});
