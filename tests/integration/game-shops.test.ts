import { describe, expect, it } from "vitest";
import { mintCustomerScope } from "@/server/authz/scope";
import { loadGameShops } from "@/server/services/game";
import { makeMembership, makeShop, makeUser, setShopStatus } from "@/server/testing/factories";

/**
 * P4-06 Stack the Gold shop picker: the caller's own current memberships where PRODUCT §15 allows game rewards
 * (active, expiring, grace, restricted), never a suspended or closed shop, a left membership or another
 * customer's shop.
 */
describe("[P4-06] game shop picker", () => {
  it("[P4-06] lists only the caller's joined shops the §15 matrix allows, by name", async () => {
    const me = await makeUser();
    const other = await makeUser();
    const shop = (name: string) => makeShop({ status: "active", name, tradingName: null });
    const [active, restricted, grace, suspended, closed, left, theirs] = await Promise.all([
      shop("Bakery Bee"),
      shop("Anchor Café"),
      shop("Copper Kettle"),
      shop("Dune Deli"),
      shop("Elm Eatery"),
      shop("Fig Florist"),
      shop("Gold Grocer"),
    ]);
    await Promise.all([
      makeMembership(me.id, active.id),
      makeMembership(me.id, restricted.id),
      makeMembership(me.id, grace.id),
      makeMembership(me.id, suspended.id),
      makeMembership(me.id, closed.id),
      makeMembership(me.id, left.id, { leftAt: new Date() }),
      makeMembership(other.id, theirs.id),
    ]);
    await Promise.all([
      setShopStatus(restricted.id, "restricted"),
      setShopStatus(grace.id, "grace"),
      setShopStatus(suspended.id, "suspended"),
      setShopStatus(closed.id, "closed"),
    ]);

    const picked = await loadGameShops(mintCustomerScope({ userId: me.id }));
    expect(picked.map((s) => s.name)).toEqual(["Anchor Café", "Bakery Bee", "Copper Kettle"]);
    expect(picked.map((s) => s.shopId)).not.toContain(theirs.id);

    // The other customer sees only their own shop (cross-user).
    const theirsPicked = await loadGameShops(mintCustomerScope({ userId: other.id }));
    expect(theirsPicked.map((s) => s.shopId)).toEqual([theirs.id]);
  });

  it("[P4-06] a customer with no shops gets an empty picker (practice only)", async () => {
    const me = await makeUser();
    expect(await loadGameShops(mintCustomerScope({ userId: me.id }))).toEqual([]);
  });

  it("[P4-06] the trading name is shown when the shop has one", async () => {
    const me = await makeUser();
    const s = await makeShop({
      status: "active",
      name: "Legal Name Ltd",
      tradingName: "Corner Café",
    });
    await makeMembership(me.id, s.id);
    expect((await loadGameShops(mintCustomerScope({ userId: me.id }))).map((x) => x.name)).toEqual([
      "Corner Café",
    ]);
  });

  it("[P4-08] sorts by the name shown: the trading name when there is one (FOLLOWUPS 306)", async () => {
    const me = await makeUser();
    const [zed, mid] = await Promise.all([
      makeShop({ status: "active", name: "Aardvark Holdings Ltd", tradingName: "Zed's Bakes" }),
      makeShop({ status: "active", name: "Middle Market", tradingName: null }),
    ]);
    await Promise.all([makeMembership(me.id, zed.id), makeMembership(me.id, mid.id)]);
    expect((await loadGameShops(mintCustomerScope({ userId: me.id }))).map((x) => x.name)).toEqual([
      "Middle Market",
      "Zed's Bakes",
    ]);
  });
});
