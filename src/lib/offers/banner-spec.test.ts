import { describe, expect, it } from "vitest";
import { BANNER_CHARSET, normaliseBannerText, unsupportedChars } from "./banner-charset";
import { BANNER_SPEC, COLOUR_NOT_IN_TEMPLATE } from "./banner-spec";

const spec = (over: Record<string, unknown> = {}) => ({
  template: "molten",
  headline: "Free cookie",
  subtext: "",
  style: "display",
  align: "left",
  colour: "pearl",
  ...over,
});
const messages = (input: unknown): string[] => {
  const r = BANNER_SPEC.safeParse(input);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

describe("[P3-04] banner spec: only text the fonts can draw", () => {
  it("refuses an emoji with the friendly message naming it", () => {
    expect(messages(spec({ headline: "Coffee ☕ time" }))).toEqual([
      "The banner can't show ☕: use letters, numbers and punctuation.",
    ]);
    expect(messages(spec({ subtext: "Party 🎉 tonight 🍕" }))).toEqual([
      "The banner can't show 🎉 🍕: use letters, numbers and punctuation.",
    ]);
  });

  it("accepts £, €, accents, curly quotes, dashes and the ellipsis", () => {
    expect(messages(spec({ headline: "Café crème — £3.50 or €4 “today” …" }))).toEqual([]);
  });

  it("normalises: NFC, one space for any whitespace run, trimmed", () => {
    expect(normaliseBannerText("  Café \n\t crème  ")).toBe("Café crème");
    const r = BANNER_SPEC.parse(spec({ headline: "  Two\n\nfor one " }));
    expect(r.headline).toBe("Two for one");
  });

  it("limits: headline 1–60 and subtext ≤ 300 characters (code points)", () => {
    expect(messages(spec({ headline: "a".repeat(60) }))).toEqual([]);
    expect(messages(spec({ headline: "a".repeat(61) }))).toEqual(["Use 60 characters or fewer."]);
    expect(messages(spec({ headline: "   " }))).toEqual(["Add a headline."]);
    expect(messages(spec({ subtext: "é".repeat(300) }))).toEqual([]);
    expect(messages(spec({ subtext: "é".repeat(301) }))).toEqual(["Use 300 characters or fewer."]);
  });

  it("the colour must be one of the template's own; unknown template, style or keys refused", () => {
    expect(messages(spec({ colour: "ink" }))).toEqual([COLOUR_NOT_IN_TEMPLATE]);
    expect(messages(spec({ template: "ingot", colour: "ink" }))).toEqual([]);
    expect(messages(spec({ template: "neon" })).length).toBeGreaterThan(0);
    expect(messages(spec({ style: "italic" })).length).toBeGreaterThan(0);
    expect(messages({ ...spec(), svg: "<script/>" }).length).toBeGreaterThan(0);
  });

  it("the charset is printable and has no soft hyphen or ±; unsupportedChars lists each once", () => {
    expect(BANNER_CHARSET).not.toMatch(/[\u0000-\u001f\u007f- ­±]/u);
    expect(unsupportedChars("a☕b☕😀")).toEqual(["☕", "😀"]);
  });
});
