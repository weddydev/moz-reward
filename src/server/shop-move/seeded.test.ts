import { describe, expect, it } from "vitest";
import type { ShopCode } from "@/lib/brand";
import { DEMO_SHOPS } from "@/server/db/demo-seed";
import { LOAD_EMAIL_DOMAIN, LOAD_ID_PREFIX, loadCode, loadShopId } from "@/server/db/load-seed";
import { demoPersonIds } from "@/server/demo-ids";
import { realShopCode } from "@/server/testing/factories";
import { isLoadShop, isSeededShop, LOAD_EMAIL_LIKE, LOAD_ID_LIKE } from "./seeded";

describe("[P6-01] what the seeds wrote never moves", () => {
  it("recognises every demo shop, and no other", () => {
    for (const shop of DEMO_SHOPS) expect(isSeededShop(shop)).toBe(true);
    expect(isSeededShop({ id: "01900000-0000-7000-8000-0000000000aa" })).toBe(false);
    // The seeded people share the prefix; the SQL uses their ids.
    expect(demoPersonIds().length).toBeGreaterThan(10);
  });

  it("recognises a load-test shop by its id, its slug or its code", () => {
    const real = {
      id: "01900000-0000-7000-8000-0000000000aa",
      slug: "corner-shop",
      shopCode: "K7Q42M",
    };
    expect(isLoadShop(real)).toBe(false);
    expect(isLoadShop({ ...real, id: loadShopId(3) })).toBe(true);
    expect(isLoadShop({ ...real, slug: "load-shop-3" })).toBe(true);
    expect(isLoadShop({ ...real, shopCode: loadCode(3) })).toBe(true);
  });

  it("a test shop never draws a load-test code by chance", () => {
    const draws = ["ZZYETM", "ZZ7Q42", "K7Q42M"] as ShopCode[];
    expect(realShopCode(() => draws.shift() ?? ("K7Q42N" as ShopCode))).toBe("K7Q42M");
  });

  it("the SQL patterns are the load seed's", () => {
    expect(LOAD_ID_LIKE).toBe(`${LOAD_ID_PREFIX}%`);
    expect(LOAD_EMAIL_LIKE).toBe(`%@${LOAD_EMAIL_DOMAIN}`);
  });
});
