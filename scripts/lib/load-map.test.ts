import { describe, expect, it } from "vitest";
import { normaliseShopCode } from "@/lib/codes";
import {
  LOAD_SCAN_SHOP_INDEX,
  LOAD_SIZES,
  loadCode,
  loadId,
  loadShopStatus,
} from "@/server/db/load-seed";
import { DAILY_REQUEST_CAP } from "@/server/services/point-requests";
import {
  REQUESTS_PER_DAY,
  SCAN_SHOP_INDEX,
  SHOPS,
  cookieHeader,
  customerIndex,
  customerShop,
  loadCodeOf,
  loadIdOf,
  scanShopRoles,
  shopIsActive,
} from "../../tests/load/lib/load-map.js";

/**
 * The k6 scripts map a load customer's user id to its shop with the seed's fixed pattern (P2-16 step I): these
 * tests hold the plain-JS twin in tests/load/lib to the seed's own functions, so a seed change can't silently
 * send load traffic to the wrong shop.
 */
describe("[P2-16] load-map (k6 twin of the load seed's ids)", () => {
  it("[P2-16] has the seed's shop count and scan shop, and the product's daily request cap", () => {
    expect(SHOPS).toBe(LOAD_SIZES.shops);
    expect(SCAN_SHOP_INDEX).toBe(LOAD_SCAN_SHOP_INDEX);
    expect(REQUESTS_PER_DAY).toBe(DAILY_REQUEST_CAP);
  });

  it("[P2-16] builds the same ids and codes as the seed for every shop", () => {
    for (let i = 0; i < LOAD_SIZES.shops; i++) {
      expect(loadIdOf("shop", i)).toBe(loadId("shop", i));
      expect(loadCodeOf(i)).toBe(loadCode(i));
      expect(normaliseShopCode(loadCodeOf(i))).toBe(loadCodeOf(i));
      expect(shopIsActive(i)).toBe(loadShopStatus(i) === "active");
    }
  });

  it("[P2-16] maps a customer's user id to the seed's shop (g % shops), across the whole range", () => {
    for (const g of [0, 1, 199, 200, 201, 4_999, 12_345, LOAD_SIZES.customers - 1]) {
      const userId = loadId("customer", g);
      expect(customerIndex(userId)).toBe(g);
      expect(customerShop(userId)).toEqual({
        index: g % LOAD_SIZES.shops,
        shopId: loadId("shop", g % LOAD_SIZES.shops),
        shopCode: loadCode(g % LOAD_SIZES.shops),
      });
    }
  });

  it("[P2-16] refuses an id that isn't a load customer's (never guesses a shop)", () => {
    expect(customerIndex(loadId("staff", 3))).toBeNull();
    expect(customerIndex(loadId("shop", 3))).toBeNull();
    expect(customerIndex("0192f0c4-0000-7000-8000-000000000001")).toBeNull();
    expect(customerIndex("not-a-uuid")).toBeNull();
    expect(customerShop("not-a-uuid")).toBeNull();
  });

  it("[P2-16] builds the Cookie header from the token file's cookie name and a value (the file holds values only)", () => {
    expect(cookieHeader({ cookieName: "__Secure-moz.session_token" }, "abc.def%3D")).toBe(
      "__Secure-moz.session_token=abc.def%3D",
    );
    expect(() => cookieHeader({}, "abc")).toThrow(/cookieName/);
    expect(() => cookieHeader({ cookieName: "a=b" }, "abc")).toThrow(/cookieName/);
  });

  it("[P2-16] splits the scan shop's customers into probe, scan and request roles with no overlap", () => {
    const users = Array.from({ length: 5_000 }, (_, g) => loadId("customer", g));
    const roles = scanShopRoles(users, 2);
    const all = [...roles.probe, ...roles.scan, ...roles.request];
    // 5,000 minted customers → 25 in shop 0 (g ≡ 0 mod 200).
    expect(all).toHaveLength(25);
    expect(new Set(all).size).toBe(25);
    expect(roles.probe).toHaveLength(2);
    expect(roles.scan.length).toBeGreaterThanOrEqual(11);
    expect(roles.request.length).toBeGreaterThanOrEqual(11);
    for (const u of all) expect(customerShop(u)?.index).toBe(SCAN_SHOP_INDEX);
    // P5-11: the load offers go to every scan-shop member; the probes' members are left alone.
    expect(new Set(roles.claim)).toEqual(new Set([...roles.scan, ...roles.request]));
  });

  it("[P2-16] gives every role at least one customer only when there are enough (else an empty role, named by the caller)", () => {
    const users = [0, 200].map((g) => loadId("customer", g));
    const roles = scanShopRoles(users, 2);
    expect(roles.probe).toHaveLength(2);
    expect(roles.scan).toHaveLength(0);
    expect(roles.request).toHaveLength(0);
    expect(roles.claim).toHaveLength(0);
  });
});
