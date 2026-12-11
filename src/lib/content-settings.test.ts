import { describe, expect, it } from "vitest";
import {
  CONTENT_SETTING_DEFAULTS,
  CONTENT_SETTING_KEYS,
  contentSettingValue,
  MARKETPLACE_CATEGORIES_DEFAULT,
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
});
