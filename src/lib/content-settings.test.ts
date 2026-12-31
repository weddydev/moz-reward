import { describe, expect, it } from "vitest";
import {
  ALLOWED_EXCEPTIONS_MAX,
  BANNER_TEXT_TEMPLATE_IDS,
  CONTENT_SETTING_DEFAULTS,
  CONTENT_SETTING_EDITORS,
  CONTENT_SETTING_KEYS,
  CONTENT_SETTING_INPUTS,
  CONTENT_SETTING_SCHEMAS,
  chipEditList,
  contentSettingValue,
  MARKETPLACE_CATEGORIES_DEFAULT,
  PROHIBITED_KEYWORDS_MAX,
} from "./content-settings";
import { FEEDBACK_CHIPS } from "./feedback";
import { BANNER_TEMPLATE_IDS, BANNER_TEMPLATES } from "./offers/banner-templates";

describe("content settings (P4-01 read API; P4-09 adds the editor)", () => {
  it("[P4-01] seeds the 10 PRODUCT §13 marketplace categories in order, unique slugs", () => {
    expect(MARKETPLACE_CATEGORIES_DEFAULT.map((c) => c.label)).toEqual([
      "Electronics",
      "Mobiles and tablets",
      "Home and furniture",
      "Fashion",
      "Kids and baby",
      "Sports and outdoors",
      "Books and hobbies",
      "Vehicles and parts",
      "Collectibles",
      "Other",
    ]);
    const slugs = MARKETPLACE_CATEGORIES_DEFAULT.map((c) => c.slug);
    expect(new Set(slugs).size).toBe(10);
    for (const s of slugs) expect(s).toMatch(/^[a-z][a-z0-9_]{0,39}$/);
  });

  it("[P4-01] every key has a default that its own schema accepts", () => {
    for (const key of CONTENT_SETTING_KEYS) {
      expect(contentSettingValue(key, CONTENT_SETTING_DEFAULTS[key])).toEqual(
        CONTENT_SETTING_DEFAULTS[key],
      );
    }
  });

  it("[P4-01] a stored value that fails its schema falls back to the default, never throws", () => {
    const fallback = CONTENT_SETTING_DEFAULTS.marketplace_categories;
    expect(contentSettingValue("marketplace_categories", null)).toEqual(fallback);
    expect(contentSettingValue("marketplace_categories", "Electronics")).toEqual(fallback);
    expect(contentSettingValue("marketplace_categories", [])).toEqual(fallback);
    expect(
      contentSettingValue("marketplace_categories", [
        { slug: "a", label: "A" },
        { slug: "a", label: "B" },
      ]),
    ).toEqual(fallback);
    expect(
      contentSettingValue("marketplace_categories", [{ slug: "Bad Slug", label: "A" }]),
    ).toEqual(fallback);
  });

  it("[P4-01] a valid stored list is used as is", () => {
    const stored = [
      { slug: "bikes", label: "Bikes" },
      { slug: "other", label: "Other" },
    ];
    expect(contentSettingValue("marketplace_categories", stored)).toEqual(stored);
  });

  it("[P4-04] seeds the moderation keys: COMPLIANCE §4 terms and the documented allowed phrases", () => {
    const terms = CONTENT_SETTING_DEFAULTS.prohibited_keywords;
    expect(terms.length).toBeGreaterThan(100);
    expect(terms).toEqual(expect.arrayContaining(["vape", "knife", "crossbow", "gift card"]));
    expect(CONTENT_SETTING_DEFAULTS.allowed_keyword_exceptions).toEqual(
      expect.arrayContaining(["vapour barrier", "gun metal grey"]),
    );
  });

  it("[P4-04] keyword lists: empty is valid; blank, too long and too many fall back", () => {
    const fallback = CONTENT_SETTING_DEFAULTS.prohibited_keywords;
    expect(contentSettingValue("prohibited_keywords", [])).toEqual([]);
    expect(contentSettingValue("prohibited_keywords", [" Vape "])).toEqual(["Vape"]);
    expect(contentSettingValue("prohibited_keywords", ["vape", "!!"])).toEqual(fallback);
    expect(contentSettingValue("prohibited_keywords", ["x".repeat(61)])).toEqual(fallback);
    expect(contentSettingValue("prohibited_keywords", "vape")).toEqual(fallback);
    const many = Array.from({ length: PROHIBITED_KEYWORDS_MAX + 1 }, (_, i) => `term${String(i)}x`);
    expect(contentSettingValue("prohibited_keywords", many)).toEqual(fallback);
    expect(
      contentSettingValue("prohibited_keywords", many.slice(0, PROHIBITED_KEYWORDS_MAX)),
    ).toHaveLength(PROHIBITED_KEYWORDS_MAX);
    const allowedFallback = CONTENT_SETTING_DEFAULTS.allowed_keyword_exceptions;
    const tooManyAllowed = Array.from(
      { length: ALLOWED_EXCEPTIONS_MAX + 1 },
      (_, i) => `ok${String(i)}x`,
    );
    expect(contentSettingValue("allowed_keyword_exceptions", tooManyAllowed)).toEqual(
      allowedFallback,
    );
    expect(contentSettingValue("allowed_keyword_exceptions", ["y".repeat(81)])).toEqual(
      allowedFallback,
    );
  });

  it("[P5-14] two stored phrases that normalise alike keep the list: the first stays, only the editor refuses them", () => {
    // Stored while they still differed; the look-alike folding (Greek capital Eta reads as H) made them one term.
    const stored = ["hash", "\u0397ash", "our own term"];
    for (const key of ["prohibited_keywords", "allowed_keyword_exceptions"] as const) {
      expect(contentSettingValue(key, stored), key).toEqual(["hash", "our own term"]);
      expect(CONTENT_SETTING_INPUTS[key].safeParse(stored).success, key).toBe(false);
      expect(CONTENT_SETTING_INPUTS[key].safeParse(["hash", "our own term"]).success, key).toBe(
        true,
      );
    }
  });

  const chips = CONTENT_SETTING_SCHEMAS.review_chips;
  /** Digits as letters: chip labels refuse digits (NOTE 14). */
  const letters = (n: number) =>
    String(n)
      .split("")
      .map((d) => String.fromCharCode(97 + Number(d)))
      .join("");
  const chip = (n: number, extra: object = {}) => ({
    id: `chip-${letters(n)}`,
    label: `Chip ${letters(n)}`,
    ...extra,
  });

  it("[P4-09] review_chips: PRODUCT §7's chips are the default", () => {
    expect(CONTENT_SETTING_DEFAULTS.review_chips).toEqual(FEEDBACK_CHIPS);
    expect(chips.safeParse(FEEDBACK_CHIPS).success).toBe(true);
  });

  it("[P4-09] review_chips: empty, or nothing active, is refused", () => {
    expect(chips.safeParse([]).success).toBe(false);
    expect(chips.safeParse([{ id: "clean", label: "Clean", retired: true }]).success).toBe(false);
    expect(contentSettingValue("review_chips", [])).toEqual(FEEDBACK_CHIPS);
  });

  it.each([
    ["minStars", { minStars: 4 }],
    ["ratings", { ratings: [4, 5] }],
    ["stars", { stars: 5 }],
    ["retired: false", { retired: false }],
  ])("[P4-09] review_chips: a chip can't carry a rating or anything else (%s)", (_n, extra) => {
    expect(chips.safeParse([{ id: "clean", label: "Clean", ...extra }]).success).toBe(false);
  });

  it("[P4-09] review_chips: id pattern, label 1–30, unique ids, labels unique (any case) among active", () => {
    const ok = (list: unknown) => chips.safeParse(list).success;
    expect(ok([{ id: "Clean", label: "Clean" }])).toBe(false);
    expect(ok([{ id: "1clean", label: "Clean" }])).toBe(false);
    expect(ok([{ id: "c".repeat(41), label: "Clean" }])).toBe(false);
    expect(ok([{ id: "c".repeat(40), label: "Clean" }])).toBe(true);
    expect(ok([{ id: "clean", label: "   " }])).toBe(false);
    expect(ok([{ id: "clean", label: "x".repeat(31) }])).toBe(false);
    expect(ok([{ id: "clean", label: "x".repeat(30) }])).toBe(true);
    expect(
      ok([
        { id: "clean", label: "Clean" },
        { id: "clean", label: "Tidy", retired: true },
      ]),
    ).toBe(false);
    expect(
      ok([
        { id: "clean", label: "Clean" },
        { id: "clean-2", label: " CLEAN " },
      ]),
    ).toBe(false);
    expect(
      ok([
        { id: "clean", label: "Clean" },
        { id: "clean-old", label: "clean", retired: true },
      ]),
    ).toBe(true);
  });

  it.each([
    "5 stars",
    "★",
    "☆ Great",
    "Great review",
    "Free coffee",
    "Reward",
    "£",
    "STAR",
    "Rewards",
    "Reviews",
  ])("[P4-09] NOTE 14 review_chips: an active label that nudges is refused (%s)", (label) => {
    expect(chips.safeParse([{ id: "chip", label }]).success).toBe(false);
  });

  it.each(["Friendly staff", "Starbucks-style", "Freebie", "Value for money", "Clean"])(
    "[P4-09] NOTE 14 review_chips: a plain label is allowed (%s)",
    (label) => {
      expect(chips.safeParse([{ id: "chip", label }]).success).toBe(true);
    },
  );

  it("[P4-09] review_chips: 1–20 active, ≤ 200 entries in all (retired included)", () => {
    const active = (n: number) => Array.from({ length: n }, (_, i) => chip(i));
    const retired = (n: number, from: number) =>
      Array.from({ length: n }, (_, i) => chip(from + i, { retired: true }));
    expect(chips.safeParse(active(20)).success).toBe(true);
    expect(chips.safeParse(active(21)).success).toBe(false);
    expect(chips.safeParse([...active(20), ...retired(180, 20)]).success).toBe(true);
    expect(chips.safeParse([...active(20), ...retired(181, 20)]).success).toBe(false);
  });

  it("[P4-09] banner_template_texts: one name and suggested headline per template, the templates' names by default", () => {
    expect([...BANNER_TEXT_TEMPLATE_IDS]).toEqual([...BANNER_TEMPLATE_IDS]);
    const texts = CONTENT_SETTING_DEFAULTS.banner_template_texts;
    for (const t of BANNER_TEMPLATES) {
      expect(texts[t.id].name).toBe(t.name);
      expect(texts[t.id].headline.length).toBeGreaterThan(0);
    }
  });

  it("[P4-09] banner_template_texts: name ≤ 24, headline ≤ 60 in banner-font characters, strict shape", () => {
    const schema = CONTENT_SETTING_SCHEMAS.banner_template_texts;
    const base = CONTENT_SETTING_DEFAULTS.banner_template_texts;
    const withMolten = (molten: object) => schema.safeParse({ ...base, molten });
    expect(withMolten({ name: "x".repeat(24), headline: "y".repeat(60) }).success).toBe(true);
    expect(withMolten({ name: "x".repeat(25), headline: "Hi" }).success).toBe(false);
    expect(withMolten({ name: "", headline: "Hi" }).success).toBe(false);
    expect(withMolten({ name: "Molten", headline: "y".repeat(61) }).success).toBe(false);
    expect(withMolten({ name: "Molten", headline: "" }).success).toBe(false);
    expect(withMolten({ name: "Molten", headline: "Coffee ☕ time" }).success).toBe(false);
    expect(withMolten({ name: "Molten", headline: "Two\nlines" }).success).toBe(false);
    expect(withMolten({ name: "Molten", headline: "Café: £5 off – today…" }).success).toBe(true);
    expect(withMolten({ name: "Molten", headline: "Hi", colour: "gold" }).success).toBe(false);
    expect(schema.safeParse({ ...base, extra: { name: "X", headline: "Y" } }).success).toBe(false);
    const { ribbon: _ribbon, ...missing } = base;
    expect(schema.safeParse(missing).success).toBe(false);
  });

  // Bidi override, zero-width space, a control character and a line break: none belongs in a one-line label.
  const HIDDEN = ["Cafe\u202Etxt", "Clean\u200B", "Tidy\u0007", "Two\nlines"];

  it.each(HIDDEN)(
    "[P4-09] P4-C close: security L1/L3: a hidden or control character in a chip, category or template name is refused (%j)",
    (bad) => {
      expect(chips.safeParse([{ id: "chip", label: bad }]).success).toBe(false);
      expect(chipEditList.safeParse([{ label: bad }]).success).toBe(false);
      expect(
        CONTENT_SETTING_SCHEMAS.marketplace_categories.safeParse([{ slug: "cafe", label: bad }])
          .success,
      ).toBe(false);
      const base = CONTENT_SETTING_DEFAULTS.banner_template_texts;
      expect(
        CONTENT_SETTING_SCHEMAS.banner_template_texts.safeParse({
          ...base,
          molten: { name: bad, headline: "Hi" },
        }).success,
      ).toBe(false);
    },
  );

  it("[P4-09] P4-C close: security L1: a chip label with a link, web or email address is refused; emoji with a joiner stay", () => {
    for (const label of ["moz.co.uk", "www.example", "see https://x", "me@example.com"]) {
      expect(chips.safeParse([{ id: "chip", label }]).success).toBe(false);
      expect(chipEditList.safeParse([{ label }]).success).toBe(false);
    }
    expect(
      chips.safeParse([{ id: "chip", label: "Family friendly 👨\u200D👩\u200D👧" }]).success,
    ).toBe(true);
    expect(chips.safeParse([{ id: "chip", label: "Cosy space" }]).success).toBe(true);
  });

  it.each(["Gold bars", "Points", "Bonus", "Great offers", "Prizes", "Win", "Discount", "Plays"])(
    "[P4-09] P4-C close: security L2 (COMPLIANCE §1): an incentive word in an active chip is refused (%s)",
    (label) => {
      expect(chips.safeParse([{ id: "chip", label }]).success).toBe(false);
    },
  );

  it.each(["Golden pastries", "Kids' play area", "Winter warmers", "Pointed advice"])(
    "[P4-09] P4-C close: security L2: a word that only starts like an incentive word is allowed (%s)",
    (label) => {
      expect(chips.safeParse([{ id: "chip", label }]).success).toBe(true);
    },
  );

  it("[P4-09] CONTENT_SETTING_EDITORS: owner + moderator for every content key, game settings owner only", () => {
    for (const key of CONTENT_SETTING_KEYS)
      expect([...CONTENT_SETTING_EDITORS[key]].sort()).toEqual(["moderator", "owner"]);
    expect(CONTENT_SETTING_EDITORS.game_platform_settings).toEqual(["owner"]);
  });
});
