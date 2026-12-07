import { describe, expect, it } from "vitest";
import { revealScrollLeft } from "./overflow-sides";

describe("[P2-16] revealScrollLeft (Tabs: the chosen tab never sits under the 40 px edge fade)", () => {
  // A 300 px wide scroller over a 900 px row; a tab spans [left, right] in the row's own coordinates.
  const view = { clientWidth: 300, fade: 40 };

  it("[P2-16] leaves the row alone when the tab is clear of both fades", () => {
    expect(revealScrollLeft({ ...view, scrollLeft: 100, left: 160, right: 240 })).toBe(100);
  });

  it("[P2-16] scrolls left so the tab ends 40 px clear of the start fade", () => {
    // Fully visible but under the start fade (left 110 is 10 px into the view).
    expect(revealScrollLeft({ ...view, scrollLeft: 100, left: 110, right: 190 })).toBe(70);
    // Cut off to the left.
    expect(revealScrollLeft({ ...view, scrollLeft: 300, left: 200, right: 280 })).toBe(160);
    // The first tab: never below 0 (the browser would clamp; the helper does too).
    expect(revealScrollLeft({ ...view, scrollLeft: 50, left: 6, right: 90 })).toBe(0);
  });

  it("[P2-16] scrolls right so the tab ends 40 px clear of the end fade", () => {
    // Fully visible but under the end fade (right 390 is 10 px short of the view's end at 400).
    expect(revealScrollLeft({ ...view, scrollLeft: 100, left: 310, right: 390 })).toBe(130);
    // Cut off to the right.
    expect(revealScrollLeft({ ...view, scrollLeft: 0, left: 500, right: 580 })).toBe(320);
  });

  it("[P2-16] with no fade (data-overflow none), reveals flush as before", () => {
    expect(
      revealScrollLeft({ clientWidth: 300, fade: 0, scrollLeft: 100, left: 110, right: 190 }),
    ).toBe(100);
    expect(
      revealScrollLeft({ clientWidth: 300, fade: 0, scrollLeft: 0, left: 500, right: 580 }),
    ).toBe(280);
  });

  it("[P2-16] a tab wider than the clear middle keeps its start in view (start wins)", () => {
    expect(revealScrollLeft({ ...view, scrollLeft: 0, left: 400, right: 650 })).toBe(360);
  });
});
