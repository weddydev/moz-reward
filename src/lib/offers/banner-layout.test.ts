import { describe, expect, it } from "vitest";
import { BANNER_CHARSET } from "./banner-charset";
import {
  HEADLINE_MAX_LINES,
  HEADLINE_SIZES,
  layoutBanner,
  SUBTEXT_MAX_LINES,
  SUBTEXT_SIZES,
  textWidth,
} from "./banner-layout";
import METRICS from "./banner-metrics.json";
import { BANNER_ALIGNS, BANNER_STYLES } from "./banner-spec";
import { BANNER_SAFE, BANNER_TEMPLATES, type Rect } from "./banner-templates";

const inside = (inner: Rect, outer: Rect, slack = 1e-6): boolean =>
  inner.x >= outer.x - slack &&
  inner.y >= outer.y - slack &&
  inner.x + inner.w <= outer.x + outer.w + slack &&
  inner.y + inner.h <= outer.y + outer.h + slack;

const LONGEST_HEADLINE = "W".repeat(60);
const LONGEST_SUBTEXT = "Wm ".repeat(100).slice(0, 300);
/** A run with no spaces: words wider than any line get broken, then cut with "…". */
const UNBROKEN = "Ä".repeat(60);
const CASES = [
  { headline: LONGEST_HEADLINE, subtext: LONGEST_SUBTEXT },
  { headline: UNBROKEN, subtext: "É".repeat(300) },
  { headline: "Free cookie", subtext: "" },
  { headline: "20% off your next visit", subtext: "On all drinks and pastries, all week." },
];

describe("[P3-04] banner layout: text never leaves its zone", () => {
  it("every template's zone sits inside the safe area (inset 96 / 90 px)", () => {
    expect(BANNER_SAFE).toEqual({ x: 96, y: 90, w: 1408, h: 720 });
    for (const t of BANNER_TEMPLATES) expect(inside(t.zone, BANNER_SAFE), t.id).toBe(true);
  });

  it("6 templates × each style × each alignment × longest, unbroken, short and empty-subtext texts: box ⊂ zone", () => {
    expect(BANNER_TEMPLATES).toHaveLength(6);
    for (const t of BANNER_TEMPLATES)
      for (const style of BANNER_STYLES)
        for (const align of BANNER_ALIGNS)
          for (const c of CASES) {
            const l = layoutBanner({ ...c, style, align }, t.zone, t.anchor);
            const what = `${t.id}/${style}/${align}/${c.headline.slice(0, 8)}`;
            expect(inside(l.box, t.zone), what).toBe(true);
            const head = l.lines.filter((x) => x.size === l.headlineSize && x.font !== "body");
            const sub = l.lines.filter((x) => x.font === "body");
            expect(head.length, what).toBeGreaterThan(0);
            expect(head.length, what).toBeLessThanOrEqual(HEADLINE_MAX_LINES);
            expect(sub.length, what).toBeLessThanOrEqual(SUBTEXT_MAX_LINES);
            expect(HEADLINE_SIZES).toContain(l.headlineSize);
            if (c.subtext) expect(SUBTEXT_SIZES).toContain(l.subtextSize);
            else expect(l.subtextSize).toBeNull();
            // Every line's ink (advance + side bearings) is inside the box.
            for (const line of l.lines) {
              expect(line.x, what).toBeGreaterThanOrEqual(l.box.x);
              expect(line.x + line.width, what).toBeLessThanOrEqual(l.box.x + l.box.w + 1e-6);
            }
          }
  });

  it("a short headline gets the largest size; longer text steps down; too long at 56 px ends in …", () => {
    const t = BANNER_TEMPLATES[0];
    const short = layoutBanner(
      { headline: "Free cookie", subtext: "", style: "display", align: "left" },
      t.zone,
      t.anchor,
    );
    expect(short.headlineSize).toBe(112);
    expect(short.truncated).toBe(false);
    const long = layoutBanner(
      { headline: LONGEST_HEADLINE, subtext: LONGEST_SUBTEXT, style: "headline", align: "left" },
      t.zone,
      t.anchor,
    );
    expect(long.headlineSize).toBe(56);
    expect(long.subtextSize).toBe(28);
    expect(long.truncated).toBe(true);
    expect(long.lines.at(-1)?.text.endsWith("…")).toBe(true);
    const headLines = long.lines.filter((x) => x.font === "headline");
    expect(headLines.at(-1)?.text.endsWith("…")).toBe(true);
  });

  it("alignment: left lines start together, right lines end together, centred lines share a midpoint", () => {
    const t = BANNER_TEMPLATES[4];
    const input = { headline: "Two coffees for the price of one", subtext: "Today only" };
    const at = (align: "left" | "center" | "right") =>
      layoutBanner({ ...input, style: "display", align }, t.zone, t.anchor).lines.filter(
        (l) => l.font === "display",
      );
    const left = at("left");
    expect(new Set(left.map((l) => l.x)).size).toBe(1);
    const right = at("right");
    expect(new Set(right.map((l) => Math.round((l.x + l.width) * 1000))).size).toBe(1);
    const centre = at("center");
    expect(new Set(centre.map((l) => Math.round((l.x + l.width / 2) * 1000))).size).toBe(1);
  });

  it("widths come from the committed advance tables, with no kerning (sum of advances)", () => {
    const f = METRICS.fonts.display;
    const i = Array.from(BANNER_CHARSET).indexOf("A");
    const v = Array.from(BANNER_CHARSET).indexOf("V");
    expect(textWidth("AV", "display", 100)).toBeCloseTo(
      (((f.advances[i] ?? 0) + (f.advances[v] ?? 0)) * 100) / f.unitsPerEm,
      9,
    );
    expect(textWidth("☕", "display", 100)).toBe(0);
  });

  it("is deterministic (the preview and the worker get the same layout for the same input)", () => {
    const t = BANNER_TEMPLATES[2];
    const input = {
      headline: "Half-price brunch",
      subtext: "Sat & Sun",
      style: "display",
      align: "right",
    } as const;
    expect(layoutBanner(input, t.zone, t.anchor)).toEqual(layoutBanner(input, t.zone, t.anchor));
  });
});
