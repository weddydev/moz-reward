/** Which sides of a horizontal scroll region have more content: drives the edge shadows and fades (C-13, P2-16). */
export type Overflow = "none" | "start" | "end" | "both";

/** Pure, so the hint rule is unit-tested without layout: 1px slack absorbs sub-pixel scroll positions. */
export function overflowSides(
  scrollLeft: number,
  scrollWidth: number,
  clientWidth: number,
): Overflow {
  const start = scrollLeft > 1;
  const end = scrollLeft + clientWidth < scrollWidth - 1;
  return start && end ? "both" : start ? "start" : end ? "end" : "none";
}

/**
 * The scroll position that shows a [left, right] span (in the scroller's own coordinates) `fade` px clear of each
 * edge, so a tab brought into view never lands under the 40 px edge fade (design review D2, 7 Dec). Moves only as far
 * as needed; a span wider than the clear middle keeps its start in view. Pure, for the unit test.
 */
export function revealScrollLeft(v: {
  scrollLeft: number;
  clientWidth: number;
  left: number;
  right: number;
  fade: number;
}): number {
  let next = v.scrollLeft;
  if (v.right + v.fade > next + v.clientWidth) next = v.right + v.fade - v.clientWidth;
  if (v.left - v.fade < next) next = v.left - v.fade;
  return Math.max(0, next);
}
