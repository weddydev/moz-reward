import { describe, expect, it } from "vitest";
import { BANNER_CHARSET, normaliseBannerText, unsupportedChars } from "./banner-charset";
import { BANNER_SPEC, COLOUR_NOT_IN_TEMPLATE, parseBannerSpec } from "./banner-spec";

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

describe("[P5-08] parseBannerSpec (the browser's check, no zod) agrees with BANNER_SPEC", () => {
  const cases: [string, unknown][] = [
    ["valid", spec()],
    ["normalised text", spec({ headline: "  Two\n\nfor one ", subtext: " Café  crème " })],
    ["£ € accents quotes", spec({ headline: "Café crème — £3.50 or €4 “today” …" })],
    ["headline at 60", spec({ headline: "a".repeat(60) })],
    ["headline at 61", spec({ headline: "a".repeat(61) })],
    ["empty headline", spec({ headline: "   " })],
    ["empty and emoji", spec({ headline: " 🎉 " })],
    ["too long and emoji", spec({ headline: `${"a".repeat(61)}☕` })],
    ["subtext at 300", spec({ subtext: "é".repeat(300) })],
    ["subtext at 301", spec({ subtext: "é".repeat(301) })],
    ["emoji subtext", spec({ subtext: "Party 🎉 tonight 🍕" })],
    ["colour not in template", spec({ colour: "ink" })],
    ["colour of another template", spec({ template: "ingot", colour: "ink" })],
    ["each template's first colour", spec({ template: "crown", colour: "pearl" })],
    ["headline and colour both wrong", spec({ headline: "", colour: "ink" })],
    ["align center", spec({ align: "center", style: "headline" })],
  ];
  const zodView = (input: unknown) => {
    const r = BANNER_SPEC.safeParse(input);
    return r.success
      ? { ok: true as const, spec: r.data }
      : {
          ok: false as const,
          issues: r.error.issues.map((i) => ({ field: i.path[0] ?? null, message: i.message })),
        };
  };

  it.each(cases)("%s: same verdict, output and messages", (_name, input) => {
    expect(parseBannerSpec(input)).toEqual(zodView(input));
  });

  it.each<[string, unknown]>([
    ["unknown template", spec({ template: "neon" })],
    ["unknown style", spec({ style: "italic" })],
    ["unknown align", spec({ align: "justify" })],
    ["extra key", { ...spec(), svg: "<script/>" }],
    ["number headline", spec({ headline: 5 })],
    ["missing colour", { ...spec(), colour: undefined }],
    ["raw text past 4× the limit", spec({ headline: " ".repeat(241) })],
    ["long colour", spec({ colour: "x".repeat(41) })],
    ["not an object", "molten"],
    ["null", null],
  ])("%s: both refuse (on the same fields)", (_name, input) => {
    const mine = parseBannerSpec(input);
    const theirs = zodView(input);
    expect(mine.ok).toBe(false);
    expect(theirs.ok).toBe(false);
    if (!mine.ok && !theirs.ok)
      expect([...new Set(mine.issues.map((i) => i.field))].sort()).toEqual(
        [...new Set(theirs.issues.map((i) => i.field))].sort(),
      );
  });

  it("keeps the output's key order (the editor's cache key is its JSON)", () => {
    const r = parseBannerSpec({
      colour: "pearl",
      align: "left",
      style: "display",
      subtext: "",
      headline: "Hi",
      template: "molten",
    });
    expect(r.ok && Object.keys(r.spec)).toEqual([
      "template",
      "headline",
      "subtext",
      "style",
      "align",
      "colour",
    ]);
  });
});
