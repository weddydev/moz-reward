import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildBannerTables, GLYPHS_PATH, METRICS_PATH, serialise } from "./lib/banner-fonts";

describe("[P3-04] banner font tables", () => {
  it("the committed metrics and glyph tables match assets/fonts (else: tsx scripts/banner-metrics.ts)", async () => {
    const { metrics, glyphs } = buildBannerTables();
    expect(readFileSync(METRICS_PATH, "utf8")).toBe(await serialise(metrics, METRICS_PATH));
    expect(readFileSync(GLYPHS_PATH, "utf8")).toBe(await serialise(glyphs, GLYPHS_PATH));
  }, 30_000);

  it("Fraunces' '+' is repaired (KI-202): its ink stays within its advance, a bar each way", () => {
    const { metrics, glyphs } = buildBannerTables();
    const i = Array.from(metrics.charset).indexOf("+");
    const d = glyphs.fonts.display[i] ?? "";
    expect(d.match(/M/g)).toHaveLength(2);
    expect(metrics.fonts.display.overhangRight).toBeLessThan(100);
  }, 30_000);
});
