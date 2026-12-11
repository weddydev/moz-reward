import { describe, expect, it } from "vitest";
import {
  ALLOWED_EXCEPTIONS_MAX,
  CONTENT_SETTING_DEFAULTS,
  CONTENT_SETTING_KEYS,
  contentSettingValue,
  MARKETPLACE_CATEGORIES_DEFAULT,
  PROHIBITED_KEYWORDS_MAX,
} from "./content-settings";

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

  it("[P4-04] keyword lists: empty is valid; blank, too long, too many and normalised duplicates fall back", () => {
    const fallback = CONTENT_SETTING_DEFAULTS.prohibited_keywords;
    expect(contentSettingValue("prohibited_keywords", [])).toEqual([]);
    expect(contentSettingValue("prohibited_keywords", [" Vape "])).toEqual(["Vape"]);
    expect(contentSettingValue("prohibited_keywords", ["vape", "V4PE"])).toEqual(fallback);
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
});
