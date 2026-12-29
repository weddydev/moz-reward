import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { removeOfferAction } from "@/features/admin/offers/actions";
import {
  claimOfferAction,
  confirmClaimAction,
  showClaimCodeAction,
  skipPrivateOfferAction,
} from "@/features/offer-claims/actions";
import { sendPrivateOfferAction } from "@/features/offers/actions";
import { newId } from "@/lib/id";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { offerClaims } from "@/server/db/schema";
import { env } from "@/server/env";
import { cacheUrl } from "@/server/jobs/connection";
import { transaction } from "@/server/repos/_base";
import { claimOffer } from "@/server/services/offer-claims";
import { loadFeed } from "@/server/services/offers-feed";
import { bumpOffersFeed } from "@/server/services/offers-feed-cache";
import {
  makeCustomerProfile,
  makeMembership,
  makeOffer,
  makeUser,
} from "@/server/testing/factories";
import { authzMatrix, type Role, world } from "./harness";
import { scanKeys } from "../support/redis-keys";

/**
 * P3-06. Claim and Show code: any signed-in account, for its own membership only (a random id is NOT_FOUND, counted as
 * "let through"). Confirm: the shop's active team in its own shop. Removal: admin owner and moderator only.
 */
const SIGNED_IN: Role[] = [
  "customer",
  "staff_other_shop",
  "owner_other_shop",
  "staff_own_shop",
  "owner_own_shop",
  "owner_own_shop_no_mfa",
  "staff_own_shop_inactive",
  "admin_owner",
  "admin_support",
  "admin_moderator",
  "admin_finance",
  "admin_owner_no_mfa",
];

authzMatrix("claimOfferAction", {
  allow: SIGNED_IN,
  allowCodes: ["NOT_FOUND"],
  run: () => claimOfferAction({ offerId: newId() }),
});

authzMatrix("showClaimCodeAction", {
  allow: SIGNED_IN,
  allowCodes: ["NOT_FOUND"],
  run: () => showClaimCodeAction({ claimId: newId() }),
});

authzMatrix("skipPrivateOfferAction", {
  allow: SIGNED_IN,
  allowCodes: ["NOT_FOUND"],
  run: () => skipPrivateOfferAction({ offerId: newId() }),
});

/** Staff without "Can manage offers" are refused by the service (tested in private-offers.test.ts). */
authzMatrix("sendPrivateOfferAction", {
  allow: ["owner_own_shop"],
  run: (w) =>
    sendPrivateOfferAction({
      shopId: w.shopA.id,
      title: "A coffee on us",
      description: "Any hot drink.",
      terms: "",
      endsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
      ageRestricted: false,
      target: { segment: "new" },
    }),
});

authzMatrix("confirmClaimAction", {
  allow: ["staff_own_shop", "owner_own_shop"],
  allowCodes: ["NOT_FOUND"],
  run: (w) => confirmClaimAction({ shopId: w.shopA.id, memberId: "ZZZZZZ", code: "ZZZZZZ" }),
});

authzMatrix("removeOfferAction", {
  allow: ["admin_owner", "admin_moderator"],
  allowCodes: ["NOT_FOUND"],
  run: () => removeOfferAction({ offerId: newId(), reason: "Misleading price claim" }),
});

async function claimed(shopId: string) {
  const u = await makeUser();
  const { memberId } = await makeCustomerProfile(u.id);
  await makeMembership(u.id, shopId);
  const scope = mintCustomerScope({ userId: u.id });
  const offerId = await makeOffer(shopId);
  const c = await transaction(scope, (tx) => claimOffer(scope, offerId, tx));
  return { ...c, memberId };
}

it("[P3-06] another shop's team can't confirm shop A's claim, even naming shop A", async () => {
  const w = await world();
  const c = await claimed(w.shopA.id);
  for (const role of ["staff_other_shop", "owner_other_shop"] as const) {
    const own = await runAsPrincipal(w.principals[role], () =>
      confirmClaimAction({ shopId: w.shopB.id, memberId: c.memberId, code: c.code }),
    );
    expect(own).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    const named = await runAsPrincipal(w.principals[role], () =>
      confirmClaimAction({ shopId: w.shopA.id, memberId: c.memberId, code: c.code }),
    );
    expect(named).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  }
  const [row] = await db().select().from(offerClaims).where(eq(offerClaims.id, c.claimId));
  expect(row?.confirmedAt).toBeNull();
  const ok = await runAsPrincipal(w.principals.staff_own_shop, () =>
    confirmClaimAction({ shopId: w.shopA.id, memberId: c.memberId, code: c.code }),
  );
  expect(ok).toMatchObject({ ok: true, data: { claimId: c.claimId } });
});

it("[P3-06] another customer can't show a claim's code", async () => {
  const w = await world();
  const c = await claimed(w.shopA.id);
  const res = await runAsPrincipal(w.principals.customer, () =>
    showClaimCodeAction({ claimId: c.claimId }),
  );
  expect(res).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
});

it("[P3-06] the inputs take no member row, shop, status or confirmer", async () => {
  const w = await world();
  for (const input of [
    { offerId: newId(), membershipId: newId() },
    { offerId: newId(), shopId: w.shopA.id },
    { offerId: "not-a-uuid" },
  ]) {
    const res = await runAsPrincipal(w.principals.customer, () =>
      claimOfferAction(input as { offerId: string }),
    );
    expect(res, JSON.stringify(input)).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
  }
});

it("[P3-06] a removal drops the visitors' cached feed at once", async () => {
  const w = await world();
  const offerId = await makeOffer(w.shopA.id);
  await bumpOffersFeed();
  const now = new Date();
  const shown = async () =>
    (
      await loadFeed(null, { search: null, category: null, after: null, countries: ["GB"] }, now)
    ).cards.some((c) => c.id === offerId);
  expect(await shown()).toBe(true);
  // The page is stored after it is served.
  await vi.waitFor(async () => {
    const keys = await scanKeys(cacheUrl(), `${env().REDIS_KEY_PREFIX}cache:offers-feed:v4:*`);
    expect(keys.length).toBeGreaterThan(0);
  });
  const res = await runAsPrincipal(w.principals.admin_moderator, () =>
    removeOfferAction({ offerId, reason: "Misleading price claim" }),
  );
  expect(res).toMatchObject({ ok: true });
  expect(await shown()).toBe(false);
});

it("[P3-06] the last claim turns the visitors' cached card to All claimed at once", async () => {
  const w = await world();
  const u = await makeUser();
  await makeCustomerProfile(u.id);
  await makeMembership(u.id, w.shopA.id);
  const offerId = await makeOffer(w.shopA.id, { stockLimit: 1 });
  await bumpOffersFeed();
  const now = new Date();
  const soldOut = async () =>
    (
      await loadFeed(null, { search: null, category: null, after: null, countries: ["GB"] }, now)
    ).cards.find((c) => c.id === offerId)?.soldOut;
  expect(await soldOut()).toBe(false);
  await vi.waitFor(async () => {
    const keys = await scanKeys(cacheUrl(), `${env().REDIS_KEY_PREFIX}cache:offers-feed:v4:*`);
    expect(keys.length).toBeGreaterThan(0);
  });
  const principal = await loadPrincipal({
    userId: u.id,
    mfaVerified: true,
    sessionCreatedAt: new Date(),
  });
  const res = await runAsPrincipal(principal, () => claimOfferAction({ offerId }));
  expect(res).toMatchObject({ ok: true });
  expect(await soldOut()).toBe(true);
});
