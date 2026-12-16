import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { listingPreviewPath } from "@/lib/uploads";
import type { Principal } from "@/server/authz/policies";
import { type CustomerScope, mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { listingPhotos, listings, uploads, users } from "@/server/db/schema";
import {
  countsTowardsLimit,
  loadListingEditor,
  loadMyListings,
  loadSellStanding,
  marketSellerScope,
} from "@/server/services/listing-own";
import { makeCustomerProfile, makeUser } from "@/server/testing/factories";

/**
 * [P4-01] step G2: the seller's own listings (My listings, the sell form's standing, the edit form's values) against
 * the real database as moz_app under the customer's scope. Cross-customer: another customer's listing never appears
 * and its id reads as missing; the sealed number is never part of any answer.
 */

const DAY = 86_400_000;

async function seller(o: { adult?: boolean } = {}): Promise<{ id: string; scope: CustomerScope }> {
  const adult = o.adult ?? true;
  const u = await makeUser();
  await makeCustomerProfile(u.id, {
    isAdultConfirmed: adult,
    adultConfirmedAt: adult ? new Date() : null,
  });
  return { id: u.id, scope: mintCustomerScope({ userId: u.id }) };
}

type Status = "active" | "pending_review" | "sold" | "ended" | "removed";

async function seed(
  sellerId: string,
  o: { status?: Status; expiresAt?: Date; title?: string; createdAt?: Date } = {},
): Promise<string> {
  const id = newId();
  const status = o.status ?? "active";
  const open = status === "active" || status === "pending_review";
  await db()
    .insert(listings)
    .values({
      id,
      sellerId,
      status,
      title: o.title ?? `Listing ${status}`,
      description: "Line one\nLine two",
      pricePence: 1_250,
      category: "home",
      areaLabel: "Camden, NW1",
      areaDistrict: "NW1",
      sellerType: "business",
      businessName: "Rahman Retro",
      businessAddress: "1 High Street, London",
      contactPhoneEnc: "sealed-never-read",
      contactPhoneKeyId: "k1",
      createdAt: o.createdAt ?? new Date(),
      expiresAt: o.expiresAt ?? new Date(Date.now() + 30 * DAY),
      endedAt: open ? null : new Date(),
    });
  return id;
}

async function photo(ownerUserId: string, listingId: string, position: number): Promise<string> {
  const id = newId();
  await db()
    .insert(uploads)
    .values({
      id,
      shopId: null,
      ownerUserId,
      requestedBy: ownerUserId,
      purpose: "listing",
      contentType: "image/jpeg",
      size: 1000,
      status: "ready",
      expiresAt: new Date(Date.now() + 5 * 60_000),
      submittedAt: new Date(),
      processedAt: new Date(),
      etag: "etag",
      variants: [
        { format: "webp", width: 640, height: 480, key: `listing-photos/${id}/x-640.webp` },
      ],
      attachedAt: new Date(),
    });
  await db().insert(listingPhotos).values({ listingId, uploadId: id, position });
  return id;
}

describe("[P4-01] step G2: the seller's own listings", () => {
  it("My listings: every state of the caller's own, newest first, the first photo as an owner preview; never another's", async () => {
    const [a, b] = await Promise.all([seller(), seller()]);
    const old = await seed(a.id, { status: "sold", createdAt: new Date(Date.now() - 3 * DAY) });
    const pending = await seed(a.id, {
      status: "pending_review",
      createdAt: new Date(Date.now() - 2 * DAY),
    });
    const live = await seed(a.id, { createdAt: new Date(Date.now() - DAY) });
    const first = await photo(a.id, live, 0);
    await photo(a.id, live, 1);
    const theirs = await seed(b.id);

    const mine = await loadMyListings(a.scope);
    expect(mine.map((l) => l.id)).toEqual([live, pending, old]);
    expect(mine.map((l) => l.status)).toEqual(["active", "pending_review", "sold"]);
    expect(mine[0]).toMatchObject({ photoUrl: listingPreviewPath(first), version: 1 });
    expect(mine[1]?.photoUrl).toBeNull();
    expect(mine.some((l) => l.id === theirs)).toBe(false);
    expect(JSON.stringify(mine)).not.toContain("sealed-never-read");
    expect((await loadMyListings(b.scope)).map((l) => l.id)).toEqual([theirs]);
  });

  it("the sell form's standing counts live and pending unexpired listings (the database's 3), and the 18+ and block state", async () => {
    const s = await seller();
    await seed(s.id);
    await seed(s.id, { status: "pending_review" });
    await seed(s.id, { expiresAt: new Date(Date.now() - 1_000) }); // expired: not counted
    await seed(s.id, { status: "sold" });
    expect(await loadSellStanding(s.scope)).toEqual({
      adult: true,
      barred: false,
      activeCount: 2,
      activeMax: 3,
      suspension: null,
    });
    const minor = await seller({ adult: false });
    expect(await loadSellStanding(minor.scope)).toMatchObject({ adult: false, activeCount: 0 });
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, minor.id));
    expect((await loadSellStanding(minor.scope)).barred).toBe(true);
  });

  it("the edit form: the caller's own open listing with its photos in order; another's, a closed or a missing one is null", async () => {
    const [a, b] = await Promise.all([seller(), seller()]);
    const id = await seed(a.id, { title: "Lamp" });
    const p0 = await photo(a.id, id, 0);
    const p1 = await photo(a.id, id, 1);
    const values = await loadListingEditor(a.scope, id);
    expect(values).toMatchObject({
      id,
      title: "Lamp",
      description: "Line one\nLine two",
      sellerType: "business",
      businessName: "Rahman Retro",
      businessAddress: "1 High Street, London",
      areaLabel: "Camden, NW1",
      version: 1,
      photos: [
        { uploadId: p0, url: listingPreviewPath(p0) },
        { uploadId: p1, url: listingPreviewPath(p1) },
      ],
    });
    expect(JSON.stringify(values)).not.toContain("sealed-never-read");
    expect(await loadListingEditor(b.scope, id)).toBeNull();
    expect(await loadListingEditor(a.scope, newId())).toBeNull();
    for (const status of ["sold", "ended", "removed"] as const)
      expect(await loadListingEditor(a.scope, await seed(a.id, { status })), status).toBeNull();
    expect(
      await loadListingEditor(a.scope, await seed(a.id, { status: "pending_review" })),
    ).not.toBeNull();
  });

  it("countsTowardsLimit: open and unexpired only", () => {
    const now = Date.now();
    const later = new Date(now + DAY).toISOString();
    const earlier = new Date(now - 1).toISOString();
    expect(countsTowardsLimit({ status: "active", expiresAt: later }, now)).toBe(true);
    expect(countsTowardsLimit({ status: "pending_review", expiresAt: later }, now)).toBe(true);
    expect(countsTowardsLimit({ status: "active", expiresAt: earlier }, now)).toBe(false);
    expect(countsTowardsLimit({ status: "sold", expiresAt: later }, now)).toBe(false);
  });
});

describe("[P4-01] the Market's seller scope (DECISIONS 10 Dec step C (1))", () => {
  const principal = (over: Partial<Principal>): Principal => ({
    userId: newId(),
    mfaVerified: true,
    sessionCreatedAt: new Date(),
    shopRoles: [],
    adminRole: null,
    hasPasskey: false,
    ...over,
  });

  it("a customer gets their own scope; a staff or admin account gets none (the page says it can't sell); a visitor is refused", async () => {
    const customer = principal({});
    expect(await marketSellerScope(customer)).toMatchObject({
      kind: "customer",
      userId: customer.userId,
    });
    expect(
      await marketSellerScope(
        principal({ shopRoles: [{ shopId: newId(), role: "owner", perAwardLimit: null }] }),
      ),
    ).toBeNull();
    expect(await marketSellerScope(principal({ adminRole: "moderator" }))).toBeNull();
    await expect(marketSellerScope(null)).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  });
});
