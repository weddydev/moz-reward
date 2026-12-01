import { describe, expect, it, vi } from "vitest";
import { cacheKey, cacheRedis } from "@/server/cache";
import { lookupPostcode, type PostcodeProvider } from "@/server/integrations/postcodes";

const key = (postcode: string): string => cacheKey(`postcode:v1:${postcode}`);

/** A provider that answers once per postcode from `answers`; `down` makes it throw (postcodes.io unavailable). */
function provider(answers: Record<string, { lat: number; lng: number } | null>, down = false) {
  const lookup = vi.fn<PostcodeProvider["lookup"]>(async (postcode) => {
    if (down) throw new Error("postcodes.io responded 503");
    const hit = answers[postcode];
    return hit ? { postcode, district: "Testshire", ...hit } : null;
  });
  return { lookup };
}

describe("[P2-05] postcode lookup (settings location pin)", () => {
  it("normalises the input, finds the centre and reuses the cached answer", async () => {
    await cacheRedis().del(key("LS1 4AP"));
    const p = provider({ "LS1 4AP": { lat: 53.8, lng: -1.55 } });
    const first = await lookupPostcode(" ls14ap ", p);
    expect(first).toEqual({
      kind: "found",
      result: { postcode: "LS1 4AP", lat: 53.8, lng: -1.55, district: "Testshire" },
    });
    // The cache write is fire-and-forget: wait for it, then a second lookup never reaches the provider.
    await vi.waitFor(async () => {
      expect(await cacheRedis().get(key("LS1 4AP"))).not.toBeNull();
    });
    const down = provider({}, true);
    await expect(lookupPostcode("LS1 4AP", down)).resolves.toEqual(first);
    expect(down.lookup).not.toHaveBeenCalled();
    const ttl = await cacheRedis().ttl(key("LS1 4AP"));
    expect(ttl).toBeGreaterThan(23 * 60 * 60);
    expect(ttl).toBeLessThanOrEqual(24 * 60 * 60);
  });

  it("an unknown postcode is not_found; a malformed one is invalid and never asked for", async () => {
    await cacheRedis().del(key("ZZ9 9ZZ"));
    const p = provider({});
    await expect(lookupPostcode("ZZ9 9ZZ", p)).resolves.toEqual({ kind: "not_found" });
    await expect(lookupPostcode("not a postcode", p)).resolves.toEqual({ kind: "invalid" });
    expect(p.lookup).toHaveBeenCalledTimes(1);
  });

  it("postcodes.io down → unavailable (manual pin), and the failure is not cached", async () => {
    await cacheRedis().del(key("BS1 5TR"));
    await expect(lookupPostcode("BS1 5TR", provider({}, true))).resolves.toEqual({
      kind: "unavailable",
    });
    expect(await cacheRedis().get(key("BS1 5TR"))).toBeNull();
    const back = provider({ "BS1 5TR": { lat: 51.45, lng: -2.59 } });
    await expect(lookupPostcode("BS1 5TR", back)).resolves.toMatchObject({ kind: "found" });
  });
});
