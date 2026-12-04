import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { moreOffersAction, nearMeAction, saveOfferAction } from "@/features/offers-feed/actions";
import { runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { savedOffers } from "@/server/db/schema";
import { makeOffer, makeUser } from "@/server/testing/factories";
import { authzMatrix, ROLES, world } from "./harness";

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
