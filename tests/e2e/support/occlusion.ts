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
