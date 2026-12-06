import { describe, expect, it } from "vitest";
import type { ShareCardInput } from "@/lib/share-cards";
import { cardCacheKey } from "./key";

const ingot: ShareCardInput = { kind: "ingot", shopName: "Brew & Bloom Café", ingotNumber: 2 };

describe("[P3-12] share cards: cache key by content hash", () => {
  it("same inputs → same key (stable across calls and key order)", () => {
    const reordered = { ingotNumber: 2, shopName: "Brew & Bloom Café", kind: "ingot" } as const;
    expect(cardCacheKey(ingot, "portrait")).toBe(cardCacheKey(ingot, "portrait"));
    expect(cardCacheKey(reordered, "portrait")).toBe(cardCacheKey(ingot, "portrait"));
    expect(cardCacheKey(ingot, "portrait")).toMatch(/^[0-9a-f]{32}$/);
  });

  it("changed inputs → a new key: any value, the size or the kind", () => {
    const base = cardCacheKey(ingot, "portrait");
    expect(cardCacheKey({ ...ingot, ingotNumber: 3 }, "portrait")).not.toBe(base);
    expect(cardCacheKey({ ...ingot, shopName: "Brew & Bloom Cafe" }, "portrait")).not.toBe(base);
    expect(cardCacheKey(ingot, "story")).not.toBe(base);
    expect(
      cardCacheKey({ kind: "reward", shopName: "Brew & Bloom Café", rewardLabel: "2" }, "portrait"),
    ).not.toBe(base);
  });
});
