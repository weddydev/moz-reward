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
