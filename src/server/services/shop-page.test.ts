import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ShopId } from "@/lib/brand";
import type { CustomerScope } from "@/server/authz";

const own = vi.hoisted(() => vi.fn());
const joinable = vi.hoisted(() => vi.fn());
const landing = vi.hoisted(() => vi.fn());
vi.mock("@/server/repos/memberships", () => ({ readOwnMemberShop: own }));
vi.mock("@/server/repos/shops", () => ({ findJoinableShopCode: joinable }));
vi.mock("./shop-landing", () => ({ loadShopLandingFor: landing }));

const { shopPageTitle } = await import("./shop-page");
const scope = {} as CustomerScope;
const shopId = "0d9b8f0e-3a55-4a52-9d53-0a4b8f6f2c11" as ShopId;

beforeEach(() => {
  own.mockReset().mockResolvedValue(null);
  joinable.mockReset().mockResolvedValue(null);
  landing.mockReset();
});

describe("[P5-14] W6: the shop page's tab title follows the page's own access rule", () => {
  it("a member's shop: its name, also while it is suspended or closed", async () => {
    own.mockResolvedValue({ name: "Brew & Bloom" });
    expect(await shopPageTitle(scope, shopId)).toBe("Brew & Bloom");
    expect(joinable).not.toHaveBeenCalled();
  });

  it("a shop taking members: its public name", async () => {
    joinable.mockResolvedValue("ABC123");
    landing.mockResolvedValue({ kind: "live", shop: { name: "Open Door Café" } });
    expect(await shopPageTitle(scope, shopId)).toBe("Open Door Café");
  });

  it("any other shop gives no name: unknown, pending, or away and not joined", async () => {
    expect(await shopPageTitle(scope, shopId)).toBeNull();
    expect(landing).not.toHaveBeenCalled();
    joinable.mockResolvedValue("ABC123");
    landing.mockResolvedValue({ kind: "gone", name: "Not Joined Café", status: "suspended" });
    expect(await shopPageTitle(scope, shopId)).toBeNull();
  });
});
