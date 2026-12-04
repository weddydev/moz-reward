import { describe, expect, it } from "vitest";
import { SHOP_CATEGORIES } from "@/lib/shop-categories";
import {
  distanceLabel,
  FEED_CATEGORIES,
  isFeedCategory,
  isRunning,
  metresBetween,
  normaliseSearch,
  SEARCH_MAX,
} from "./feed";

describe("[P3-05] feed rules", () => {
  it("[P3-05] every shop category sits in exactly one chip", () => {
    const grouped = Object.values(FEED_CATEGORIES).flatMap((c) => [...c.keys]);
    expect([...grouped].sort()).toEqual(Object.keys(SHOP_CATEGORIES).sort());
  });

  it("[P3-05] search text is trimmed, single-spaced and capped; empty is no search", () => {
    expect(normaliseSearch("  free   cookie ")).toBe("free cookie");
    expect(normaliseSearch("   ")).toBeNull();
    expect(normaliseSearch("ab ")).toBeNull(); // too short for the trigram index
    expect(normaliseSearch("abc")).toBe("abc");
    expect(normaliseSearch("\u0000")).toBeNull(); // Postgres refuses a NUL byte
    expect(normaliseSearch("free\u0000\u0007cookie")).toBe("free cookie");
    expect(normaliseSearch(["a"])).toBeNull();
    expect(normaliseSearch("é".repeat(80))).toBe("é".repeat(SEARCH_MAX));
  });

  it("[P3-05] categories are checked by own key only", () => {
    expect(isFeedCategory("cafes")).toBe(true);
    expect(isFeedCategory("toString")).toBe(false);
    expect(isFeedCategory(undefined)).toBe(false);
  });

  it("[P3-05] an offer runs from its start up to, not including, its end", () => {
    const card = { startsAt: "2027-02-10T09:00:00.000Z", endsAt: "2027-02-11T00:00:00.000Z" };
    expect(isRunning(card, Date.parse(card.startsAt) - 1)).toBe(false);
    expect(isRunning(card, Date.parse(card.startsAt))).toBe(true);
    expect(isRunning(card, Date.parse(card.endsAt) - 1)).toBe(true);
    expect(isRunning(card, Date.parse(card.endsAt))).toBe(false);
  });

  it("[P3-05] distances read naturally", () => {
    expect([0, 340, 970, 980, 1_249, 4_960].map(distanceLabel)).toEqual([
      "50 m",
      "350 m",
      "950 m",
      "1.0 km",
      "1.2 km",
      "5.0 km",
    ]);
  });

  it("[P3-05] the distance between two points is the great circle's", () => {
    const camden = { lat: 51.539, lng: -0.1426 };
    expect(metresBetween(camden, camden)).toBe(0);
    // King's Cross, about 1.6 km away.
    expect(metresBetween(camden, { lat: 51.5308, lng: -0.1238 })).toBeGreaterThan(1_500);
    expect(metresBetween(camden, { lat: 51.5308, lng: -0.1238 })).toBeLessThan(1_700);
  });
});
