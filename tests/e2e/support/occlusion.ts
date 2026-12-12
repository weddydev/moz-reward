import { expect, type Locator } from "@playwright/test";

/**
 * Every visible button and link inside `panel` is the topmost element at its centre, before any scrolling: nothing
 * fixed (the mobile dock, its raised Scan coin, a toast) sits on it, and it isn't below the fold (P4-B close Q3).
 * Finite animations inside the panel end first (an entrance), so each control is measured where it rests; idle
 * loops (the orbit button's light) and the gilded edge's glint never end and are left alone. A control scrolled
 * sideways out of view (a chip in a row that scrolls) is skipped.
 */
export async function expectNothingCovers(panel: Locator): Promise<void> {
  await panel.evaluate((root) =>
    Promise.all(
      root
        .getAnimations({ subtree: true })
        .filter((a) => a.effect?.getComputedTiming().endTime !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
  const covered = await panel.evaluate((root) => {
    const out: string[] = [];
    for (const el of root.querySelectorAll<HTMLElement>("button, a")) {
      if (!el.checkVisibility()) continue;
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      if (x < 0 || x > window.innerWidth) continue;
      const hit = document.elementFromPoint(x, y);
      if (hit && el.contains(hit)) continue;
      const what = hit
        ? `${hit.tagName.toLowerCase()}${hit.id ? `#${hit.id}` : ""}.${(
            hit.getAttribute("class") ?? ""
          )
            .split(" ")
            .slice(0, 2)
            .join(".")}`
        : "nothing (below the fold)";
      out.push(`"${el.textContent.trim()}" centre y ${String(Math.round(y))}: ${what}`);
    }
    return out;
  });
  expect(covered, "controls covered by something fixed, or below the fold").toEqual([]);
}

/**
 * WCAG 2.2 2.4.11 Focus Not Obscured (P4-C close QA): Tab from the top of the page until `target` has keyboard focus
 * (the browser scrolls it into view as a keyboard user would), then its box must not overlap the mobile dock's box
 * (`[data-portal-nav="bottom"]`) at all. The page is expected to be at the dock's widths (below lg for admin).
 */
export async function expectTabFocusClearOfDock(target: Locator, maxTabs = 120): Promise<void> {
  const page = target.page();
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    (document.activeElement as HTMLElement | null)?.blur();
  });
  let focused = false;
  for (let i = 0; i < maxTabs && !focused; i++) {
    await page.keyboard.press("Tab");
    focused = await target.evaluate((el) => el === document.activeElement);
  }
  expect(focused, "reached by Tab").toBe(true);
  const boxes = await target.evaluate((el) => {
    const dock = document.querySelector('[data-portal-nav="bottom"]');
    const r = el.getBoundingClientRect();
    const d = dock?.getBoundingClientRect();
    return {
      el: { top: r.top, bottom: r.bottom, left: r.left, right: r.right },
      dock:
        d && d.height > 0 ? { top: d.top, bottom: d.bottom, left: d.left, right: d.right } : null,
      viewport: window.innerHeight,
    };
  });
  expect(boxes.dock, "the dock shows at this width").not.toBeNull();
  const dock = boxes.dock ?? { top: 0, bottom: 0, left: 0, right: 0 };
  const overlaps =
    boxes.el.bottom > dock.top &&
    boxes.el.top < dock.bottom &&
    boxes.el.right > dock.left &&
    boxes.el.left < dock.right;
  expect(
    overlaps,
    `focused control ${JSON.stringify(boxes.el)} vs dock ${JSON.stringify(dock)}`,
  ).toBe(false);
  expect(boxes.el.top, "focused control in the viewport").toBeGreaterThanOrEqual(0);
  expect(boxes.el.bottom).toBeLessThanOrEqual(boxes.viewport);
}
