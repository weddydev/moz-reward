import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  VISUAL_CLOCK,
  VISUAL_PROJECTS,
  VISUAL_SCREENS,
  VISUAL_THRESHOLD,
  isVisualProject,
  seededCardIndexes,
  visualShotName,
} from "../e2e/support/visual";

/** The 20 names of DESIGN §15's screen table, in order (the table is the single source). */
function designScreenNames(): string[] {
  const doc = readFileSync(join(__dirname, "..", "..", "docs", "DESIGN.md"), "utf8");
  const section = doc.slice(doc.indexOf("## 15. Screen list"));
  return [...section.matchAll(/^\| (\d+) \| ([^|]+) \|/gm)].map((m) => (m[2] ?? "").trim());
}

describe("[P5-10] visual harness: the 20 key screens", () => {
  it("[P5-10] lists DESIGN §15's 20 screens, numbered 1–20 in the table's order and names", () => {
    expect(VISUAL_SCREENS.map((s) => s.n)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(VISUAL_SCREENS.map((s) => s.name)).toEqual(designScreenNames());
  });

  it("[P5-10] gives every screen a unique file-safe slug", () => {
    const slugs = VISUAL_SCREENS.map((s) => s.slug);
    expect(new Set(slugs).size).toBe(20);
    for (const slug of slugs) expect(slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  });

  it("[P5-10] names a shot by its zero-padded screen number and slug, with an optional state", () => {
    expect(visualShotName(2)).toBe("screen-02-sign-in.png");
    expect(visualShotName(14)).toBe("screen-14-shop-registration.png");
    expect(visualShotName(6, "sent")).toBe("screen-06-rate-your-visit-sent.png");
    expect(() => visualShotName(21)).toThrow(/no key screen 21/);
    expect(() => visualShotName(1, "Bad State")).toThrow(/state/);
  });
});

describe("[P5-10] visual harness: projects, threshold and clock", () => {
  it("[P5-10] shoots on mobile WebKit, mobile Chromium and desktop only", () => {
    expect(VISUAL_PROJECTS).toEqual(["iphone14", "pixel7", "desktop1440"]);
    expect(isVisualProject("iphone14")).toBe(true);
    expect(isVisualProject("chromium")).toBe(false);
    expect(isVisualProject("webkit")).toBe(false);
  });

  it("[P5-10] compares at 0.2% of pixels (TESTING §1)", () => {
    expect(VISUAL_THRESHOLD).toBe(0.002);
  });

  it("[P5-10] freezes the page clock at a fixed London instant (no daylight saving shift)", () => {
    const at = new Date(VISUAL_CLOCK);
    expect(Number.isNaN(at.getTime())).toBe(false);
    // December: London is on GMT, so the UTC hour is the hour the page shows.
    expect(VISUAL_CLOCK).toMatch(/^2026-12-\d{2}T\d{2}:\d{2}:00\.000Z$/);
  });
});

describe("[P5-10] visual harness: seeded cards on shared lists", () => {
  it("[P5-10] keeps the first card of each seeded title, in page order, and drops the rest", () => {
    const texts = ["Other shop latte", "Free cookie Camden", "Brunch Camden", "Free cookie Camden"];
    expect(seededCardIndexes(texts, ["Free cookie Camden", "Brunch Camden"])).toEqual([1, 2]);
  });

  it("[P5-10] keeps page order when the titles are given in another order", () => {
    expect(seededCardIndexes(["B", "A"], ["A", "B"])).toEqual([0, 1]);
  });

  it("[P5-10] matches a title inside a card's whole text (price, shop, labels around it)", () => {
    expect(seededCardIndexes(["Featured · Road bike £120 Aisha"], ["Road bike"])).toEqual([0]);
  });

  it("[P5-10] fails when a seeded title is missing, so a shot never hides the screen's own data", () => {
    expect(() => seededCardIndexes(["Something else"], ["Road bike"])).toThrow(/Road bike/);
  });
});
