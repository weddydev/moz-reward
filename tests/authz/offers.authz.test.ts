import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import {
  createOfferAction,
  deleteDraftOfferAction,
  endOfferEarlyAction,
  publishOfferAction,
  renderBannerAction,
  updateOfferAction,
} from "@/features/offers/actions";
import { newId } from "@/lib/id";
import { runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { shopStaff } from "@/server/db/schema";
import { authzMatrix, world } from "./harness";

/**
 * P3-04: offers are written by the shop's owner, or by staff the owner allowed (`can_manage_offers`, off by default
 * and so off for the matrix's staff: FORBIDDEN). The other shop's team, customers and every admin role are refused
 * (an admin viewing the shop reads only; P3-06 adds admin removal). A random offer id lets an allowed owner through
 * to the scoped lookup (NOT_FOUND). What an allowed call does: tests/integration/offers.test.ts.
 */

const OWNER = ["owner_own_shop"] as const;

const draft = (shopId: string) => ({
  shopId,
  kind: "shop" as const,
  publish: false,
  title: "Free cookie with any coffee",
  description: "Any hot drink, all week.",
  terms: "",
  bannerUploadId: null,
  startsAt: "now" as const,
  endsAt: null,
  audience: "all" as const,
  audienceSegment: null,
  ageRestricted: false,
  claimsPerCustomer: 1,
  stockLimit: null,
  notify: false,
});

const edit = (shopId: string, offerId: string) => {
  const { kind: _k, publish: _p, ...rest } = draft(shopId);
  return { ...rest, offerId };
};

authzMatrix("createOfferAction", {
  allow: OWNER,
  run: (w) => createOfferAction(draft(w.shopA.id)),
});

authzMatrix("updateOfferAction", {
  allow: OWNER,
  allowCodes: ["NOT_FOUND"],
  run: (w) => updateOfferAction(edit(w.shopA.id, newId())),
});

authzMatrix("publishOfferAction", {
  allow: OWNER,
  allowCodes: ["NOT_FOUND"],
  run: (w) => publishOfferAction({ shopId: w.shopA.id, offerId: newId() }),
});

authzMatrix("endOfferEarlyAction", {
  allow: OWNER,
  allowCodes: ["NOT_FOUND"],
  run: (w) => endOfferEarlyAction({ shopId: w.shopA.id, offerId: newId() }),
});

authzMatrix("deleteDraftOfferAction", {
  allow: OWNER,
  allowCodes: ["NOT_FOUND"],
  run: (w) => deleteDraftOfferAction({ shopId: w.shopA.id, offerId: newId() }),
});

// Step C: the banner render (an `offer_banner` upload made by the worker); the allowed owner gets an upload id.
const BANNER = {
  template: "molten",
  headline: "Free cookie",
  subtext: "",
  style: "display",
  align: "left",
  colour: "pearl",
} as const;

authzMatrix("renderBannerAction", {
  allow: OWNER,
  run: (w) => renderBannerAction({ shopId: w.shopA.id, spec: BANNER }),
});

it("[P3-04] cross-shop: shop B's owner can't touch shop A's real offer through their own shop (NOT_FOUND)", async () => {
  const w = await world();
  const created = await runAsPrincipal(w.principals.owner_own_shop, () =>
    createOfferAction(draft(w.shopA.id)),
  );
  if (!created.ok) throw new Error(JSON.stringify(created));
  const offerId = created.data.offerId;
  const calls: (() => Promise<{ ok: boolean; error?: { code: string } }>)[] = [
    () => updateOfferAction(edit(w.shopB.id, offerId)),
    () => publishOfferAction({ shopId: w.shopB.id, offerId }),
    () => endOfferEarlyAction({ shopId: w.shopB.id, offerId }),
    () => deleteDraftOfferAction({ shopId: w.shopB.id, offerId }),
  ];
  for (const call of calls) {
    const res = await runAsPrincipal(w.principals.owner_other_shop, call);
    expect(res.ok ? "ok" : res.error?.code).toBe("NOT_FOUND");
  }
});

it("[P3-04] staff of shop A with the owner's permission pass; without it FORBIDDEN", async () => {
  const w = await world();
  const staff = w.principals.staff_own_shop;
  if (!staff) throw new Error("no staff principal");
  const where = and(eq(shopStaff.shopId, w.shopA.id), eq(shopStaff.userId, staff.userId));
  const before = await runAsPrincipal(staff, () => createOfferAction(draft(w.shopA.id)));
  expect(before.ok ? "ok" : before.error.code).toBe("FORBIDDEN");
  await db().update(shopStaff).set({ canManageOffers: true }).where(where);
  try {
    const after = await runAsPrincipal(staff, () => createOfferAction(draft(w.shopA.id)));
    expect(after.ok ? "ok" : after.error.code).toBe("ok");
  } finally {
    await db().update(shopStaff).set({ canManageOffers: false }).where(where);
  }
});
