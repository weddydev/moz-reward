import { describe, expect, it } from "vitest";
import { MARKETPLACE_CATEGORIES_DEFAULT as CATS } from "@/lib/content-settings";
import {
  categoryLabel,
  marketHref,
  marketQueryOf,
  nearLabel,
  postedLabel,
  postedShort,
  sellerTypeLabel,
} from "./view";

const NOW = Date.parse("2026-12-11T12:00:00Z");
const ago = (ms: number): string => new Date(NOW - ms).toISOString();
const MIN = 60_000;

describe("[P4-01] Market view helpers", () => {
  it("marketHref carries the search and category only", () => {
    expect(marketHref({ search: null, category: null })).toBe("/market");
    expect(marketHref({ search: "road bike", category: "sports" })).toBe(
      "/market?q=road+bike&c=sports",
    );
    expect(marketHref({ search: null, category: "books" })).toBe("/market?c=books");
  });

  it("marketQueryOf keeps a 3+ character search and a known category, drops the rest", () => {
    expect(marketQueryOf({ q: "bike", c: "sports" }, CATS)).toEqual({
      search: "bike",
      category: "sports",
    });
    expect(marketQueryOf({ q: "ab", c: "weapons" }, CATS)).toEqual({
      search: null,
      category: null,
    });
    // Repeated parameters (an array) are ignored, never joined.
    expect(marketQueryOf({ q: ["bike", "sofa"], c: ["sports"] }, CATS)).toEqual({
      search: null,
      category: null,
    });
    expect(marketQueryOf({ q: "<script>alert(1)</script>" }, CATS).search).toBe(
      "<script>alert(1)</script>",
    );
  });

  it("postedLabel and postedShort in UK words, never negative", () => {
    expect(postedLabel(ago(10_000), NOW)).toBe("Posted just now");
    expect(postedLabel(ago(MIN), NOW)).toBe("Posted 1 minute ago");
    expect(postedLabel(ago(5 * MIN), NOW)).toBe("Posted 5 minutes ago");
    expect(postedLabel(ago(60 * MIN), NOW)).toBe("Posted 1 hour ago");
    expect(postedLabel(ago(23 * 60 * MIN), NOW)).toBe("Posted 23 hours ago");
    expect(postedLabel(ago(24 * 60 * MIN), NOW)).toBe("Posted yesterday");
    expect(postedLabel(ago(3 * 24 * 60 * MIN), NOW)).toBe("Posted 3 days ago");
    // A clock slightly behind the server's.
    expect(postedLabel(new Date(NOW + 5_000).toISOString(), NOW)).toBe("Posted just now");
    expect(postedShort(ago(30_000), NOW)).toBe("Just now");
    expect(postedShort(ago(5 * MIN), NOW)).toBe("5m ago");
    expect(postedShort(ago(2 * 60 * MIN), NOW)).toBe("2h ago");
    expect(postedShort(ago(29 * 24 * 60 * MIN), NOW)).toBe("29d ago");
  });

  it("labels: category from the setting (unknown → Other), seller type, distance", () => {
    expect(categoryLabel("sports", CATS)).toBe("Sports and outdoors");
    expect(categoryLabel("gone", CATS)).toBe("Other");
    expect(sellerTypeLabel("private")).toBe("Private seller");
    expect(sellerTypeLabel("business")).toBe("Business");
    expect(nearLabel(400)).toBe("Under 1 km");
    expect(nearLabel(12_400)).toBe("12 km away");
  });
});
