import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { moreOffersAction, nearMeAction, saveOfferAction } from "@/features/offers-feed/actions";
import { runAsPrincipal } from "@/server/authz/principal";
import { mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { savedOffers } from "@/server/db/schema";
import { listOwnCountries } from "@/server/repos/memberships";
import { makeMembership, makeOffer, makeShop, makeUser } from "@/server/testing/factories";
import { authzMatrix, ROLES, world } from "./harness";

vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

/**
 * P3-05: the feed reads are public (visitors included); a bookmark needs a signed-in account and always lands on the
 * caller's own list. Who sees which offer: tests/integration/offers-feed.test.ts.
 */
const query = { search: null, category: null, after: null };

authzMatrix("moreOffersAction", { allow: ROLES, run: () => moreOffersAction(query) });

authzMatrix("nearMeAction", {
  allow: ROLES,
  run: () => nearMeAction({ ...query, from: { lat: 51.5, lng: -0.1 } }),
});

authzMatrix("saveOfferAction", {
  allow: ROLES.filter((r) => r !== "anonymous"),
  run: async (w) => saveOfferAction({ offerId: await makeOffer(w.shopA.id), saved: true }),
});

it("[P3-05] a bookmark can't name another user, and another shop's members-only offer is NOT_FOUND", async () => {
  const w = await world();
  const victim = await makeUser();
  const open = await makeOffer(w.shopA.id);
  const other = await makeOffer(w.shopB.id, { audience: "members" });
  const as = (input: unknown) =>
    runAsPrincipal(w.principals.customer, () => saveOfferAction(input));
  expect(await as({ offerId: open, saved: true, userId: victim.id })).toMatchObject({
    ok: false,
    error: { code: "VALIDATION" },
  });
  expect(await as({ offerId: other, saved: true })).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND" },
  });
  expect(await db().select().from(savedOffers).where(eq(savedOffers.userId, victim.id))).toEqual(
    [],
  );
});

describe("[IC-2] the country of the feed's actions", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  const asVisitor = <T>(run: () => Promise<T>): Promise<T> => runAsPrincipal(null, run);
  const here = { from: { lat: 51.5, lng: -0.1 } };
  const refused = { ok: false, error: { code: "VALIDATION" } };

  it("[IC-2] a country that is off, unknown or not exact is refused; none at all is answered (an old page)", async () => {
    vi.stubEnv("SHOP_COUNTRIES", "SA");
    for (const country of ["IN", "sa", "US", ""]) {
      const input = { ...query, country };
      expect(await asVisitor(() => moreOffersAction(input)), country).toMatchObject(refused);
      expect(await asVisitor(() => nearMeAction({ ...input, ...here })), country).toMatchObject(
        refused,
      );
    }
    for (const more of [{}, { country: null }, { country: "GB" }, { country: "SA" }]) {
      const input = { ...query, ...more };
      expect(await asVisitor(() => moreOffersAction(input))).toMatchObject({ ok: true });
      expect(await asVisitor(() => nearMeAction({ ...input, ...here }))).toMatchObject({
        ok: true,
      });
    }
  });

  it("[IC-2] near me takes a postcode in the UK only", async () => {
    vi.stubEnv("SHOP_COUNTRIES", "SA");
    const near = (country?: string) =>
      asVisitor(() => nearMeAction({ ...query, country, from: { postcode: "SW1A 1AA" } }));
    expect(await near("SA")).toMatchObject(refused);
    expect(await near("GB")).toMatchObject({ ok: true, data: { kind: "found" } });
    expect(await near()).toMatchObject({ ok: true, data: { kind: "found" } });
  });

  it("[IC-2] a customer's country read never returns another customer's shops", async () => {
    const [me, other] = [await makeUser(), await makeUser()];
    await makeMembership(other.id, (await makeShop({ country: "SA" })).id);
    await makeMembership(me.id, (await makeShop({ country: "PK" })).id);
    const rows = await listOwnCountries(mintCustomerScope({ userId: me.id }));
    expect(rows.map((r) => r.country)).toEqual(["PK"]);
  });
});
