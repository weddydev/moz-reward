import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { listingEditInput, listingInput } from "@/lib/marketplace/listing";
import { type CustomerScope, mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { listings, marketplaceSellers, users } from "@/server/db/schema";
import { type AppError, isAppError } from "@/server/errors";
import { readOwnListings } from "@/server/repos/listings";
import { loadListingDetail } from "@/server/services/listing-reads";
import {
  createListing,
  editListing,
  LISTING_ERRORS,
  setListingPhoneHidden,
} from "@/server/services/listings";
import { makeCustomerProfile, makeUser } from "@/server/testing/factories";

/**
 * [P4-03] step E (plan docs/phases/P4-03-plan.md §5.1, D8): the seller hides or shows their number. Against the real
 * database as moz_app under the customer's scope (RLS `listings_own_update`, `listings_guard`'s hide rule). The
 * reveal side ("hidden" at once, not counted) is in tests/integration/listing-reveal.test.ts; the action's role
 * matrix in tests/authz/listings.authz.test.ts.
 */

const DAY = 86_400_000;

type Seller = { id: string; scope: CustomerScope };

async function seller(): Promise<Seller> {
  const u = await makeUser();
  await makeCustomerProfile(u.id, { isAdultConfirmed: true, adultConfirmedAt: new Date() });
  return { id: u.id, scope: mintCustomerScope({ userId: u.id }) };
}

const fields = {
  title: "Road bike, 54 cm",
  description: "Barely used. Collection only.",
  pricePence: 12_000,
  category: "sports",
  area: "Camden, NW1",
  sellerType: "private",
  photoIds: [],
  rulesAccepted: true,
} as const;

const form = (over: Record<string, unknown> = {}) =>
  listingInput.parse({ ...fields, phone: "07911 123456", ...over });

const editForm = (listingId: string, version: number, over: Record<string, unknown> = {}) =>
  listingEditInput.parse({ ...fields, listingId, version, ...over });

/** A listing written by the owner role, in any state. */
async function seedListing(
  sellerId: string,
  status: "active" | "pending_review" | "sold" | "ended" | "removed" = "active",
): Promise<string> {
  const id = newId();
  const open = status === "active" || status === "pending_review";
  await db()
    .insert(listings)
    .values({
      id,
      sellerId,
      status,
      title: "Seeded",
      description: "Seeded listing",
      pricePence: 0,
      category: "other",
      areaLabel: "Leeds",
      sellerType: "private",
      expiresAt: new Date(Date.now() + 30 * DAY),
      endedAt: open ? null : new Date(),
    });
  return id;
}

const row = async (id: string) => {
  const [r] = await db().select().from(listings).where(eq(listings.id, id));
  if (!r) throw new Error("no listing");
  return r;
};

async function refusal(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return err;
    throw err;
  }
  throw new Error("expected a refusal");
}

describe("[P4-03] hide or show the number (plan §5.1)", () => {
  it("the owner hides and shows it on a live listing; the version stays, so an open edit form still saves", async () => {
    const s = await seller();
    const id = await seedListing(s.id);
    const before = await row(id);
    expect(before.contactPhoneHidden).toBe(false);

    const hidden = await setListingPhoneHidden(s.scope, { listingId: id, hidden: true });
    expect(hidden).toMatchObject({ listingId: id, phoneHidden: true, version: before.version });
    const after = await row(id);
    expect(after.contactPhoneHidden).toBe(true);
    expect({ ...after, contactPhoneHidden: false, updatedAt: before.updatedAt }).toEqual(before);

    // The edit form opened before the hide (version 1) still saves, and leaving the box out keeps it hidden.
    const edited = await editListing(s.scope, editForm(id, before.version, { title: "Renamed" }));
    expect(edited).toMatchObject({ version: before.version + 1, phoneHidden: true });

    const shown = await setListingPhoneHidden(s.scope, { listingId: id, hidden: false });
    expect(shown).toMatchObject({ phoneHidden: false, version: before.version + 1 });
    expect((await row(id)).contactPhoneHidden).toBe(false);
  });

  it("a listing waiting for review can be hidden too", async () => {
    const s = await seller();
    const id = await seedListing(s.id, "pending_review");
    await setListingPhoneHidden(s.scope, { listingId: id, hidden: true });
    expect((await row(id)).contactPhoneHidden).toBe(true);
  });

  it("asking for the state it already has changes nothing (not even updated_at)", async () => {
    const s = await seller();
    const id = await seedListing(s.id);
    const before = await row(id);
    expect(await setListingPhoneHidden(s.scope, { listingId: id, hidden: false })).toMatchObject({
      phoneHidden: false,
      version: before.version,
    });
    expect(await row(id)).toEqual(before);
  });

  it("another customer's listing, or one that doesn't exist → NOT_FOUND, nothing changes", async () => {
    const [owner, other] = [await seller(), await seller()];
    const id = await seedListing(owner.id);
    const before = await row(id);
    expect(
      await refusal(() => setListingPhoneHidden(other.scope, { listingId: id, hidden: true })),
    ).toMatchObject({ code: "NOT_FOUND" });
    expect(
      await refusal(() => setListingPhoneHidden(other.scope, { listingId: newId(), hidden: true })),
    ).toMatchObject({ code: "NOT_FOUND" });
    expect(await row(id)).toEqual(before);
  });

  it("a sold, ended or removed listing → CONFLICT 'has ended', nothing changes", async () => {
    const s = await seller();
    for (const status of ["sold", "ended", "removed"] as const) {
      const id = await seedListing(s.id, status);
      const before = await row(id);
      expect(
        await refusal(() => setListingPhoneHidden(s.scope, { listingId: id, hidden: true })),
      ).toMatchObject({ code: "CONFLICT", message: LISTING_ERRORS.closed });
      expect(await row(id)).toEqual(before);
    }
  });

  it("an admin-blocked or erased seller → FORBIDDEN, nothing changes", async () => {
    for (const mark of [{ blockedAt: new Date() }, { erasedAt: new Date() }]) {
      const s = await seller();
      const id = await seedListing(s.id);
      await db().update(users).set(mark).where(eq(users.id, s.id));
      expect(
        await refusal(() => setListingPhoneHidden(s.scope, { listingId: id, hidden: true })),
      ).toMatchObject({ code: "FORBIDDEN", message: LISTING_ERRORS.account });
      expect((await row(id)).contactPhoneHidden).toBe(false);
    }
  });

  it("10 toggles at once on one listing all succeed (row lock), the version never moves, the last word stands", async () => {
    const s = await seller();
    const id = await seedListing(s.id);
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        setListingPhoneHidden(s.scope, { listingId: id, hidden: i % 2 === 0 }),
      ),
    );
    expect(results.filter((r) => r.status === "rejected")).toEqual([]);
    const after = await row(id);
    expect(after.version).toBe(1);
    expect(typeof after.contactPhoneHidden).toBe("boolean");
  });
});

describe("[P4-03] the sell form's 'Hide my number' box", () => {
  it("a new listing can start hidden; one without the box starts shown", async () => {
    const s = await seller();
    const hidden = await createListing(s.scope, form({ phoneHidden: true }));
    const shown = await createListing(s.scope, form());
    expect(hidden.phoneHidden).toBe(true);
    expect(shown.phoneHidden).toBe(false);
    expect((await row(hidden.listingId)).contactPhoneHidden).toBe(true);
    expect((await row(shown.listingId)).contactPhoneHidden).toBe(false);
  });

  it("an edit that changes the box and the content raises the version once and stores both", async () => {
    const s = await seller();
    const made = await createListing(s.scope, form());
    const edited = await editListing(
      s.scope,
      editForm(made.listingId, made.version, { title: "New title", phoneHidden: true }),
    );
    expect(edited).toMatchObject({ version: made.version + 1, phoneHidden: true });
    const r = await row(made.listingId);
    expect(r).toMatchObject({ title: "New title", contactPhoneHidden: true, version: 2 });
    // And back: unticking shows it again.
    await editListing(s.scope, editForm(made.listingId, 2, { phoneHidden: false }));
    expect(await row(made.listingId)).toMatchObject({ contactPhoneHidden: false, version: 3 });
  });

  it("a stale edit with the box changed is refused whole: neither the content nor the box changes", async () => {
    const s = await seller();
    const made = await createListing(s.scope, form());
    await editListing(s.scope, editForm(made.listingId, 1, { title: "First tab" }));
    expect(
      await refusal(() =>
        editListing(
          s.scope,
          editForm(made.listingId, 1, { title: "Second tab", phoneHidden: true }),
        ),
      ),
    ).toMatchObject({ code: "CONFLICT", message: LISTING_ERRORS.stale });
    expect(await row(made.listingId)).toMatchObject({
      title: "First tab",
      contactPhoneHidden: false,
    });
  });

  it("the listing page tells buyers and visitors it is hidden (not secret), and the seller sees their own state", async () => {
    const [s, b] = [await seller(), await seller()];
    // Others see a live listing only beside its seller row (written by the first create).
    await db()
      .insert(marketplaceSellers)
      .values({ userId: s.id, sellerCode: newId().replace(/-/g, "").slice(0, 12) });
    const id = await seedListing(s.id);
    const hiddenOf = async (scope: CustomerScope | null) => {
      const v = await loadListingDetail(scope, id);
      return !v || v.kind === "ended" ? null : v.listing.phoneHidden;
    };
    expect([await hiddenOf(b.scope), await hiddenOf(null), await hiddenOf(s.scope)]).toEqual([
      false,
      false,
      false,
    ]);
    await setListingPhoneHidden(s.scope, { listingId: id, hidden: true });
    expect([await hiddenOf(b.scope), await hiddenOf(null), await hiddenOf(s.scope)]).toEqual([
      true,
      true,
      true,
    ]);
  });

  it("My listings reads the state per listing (the switch's starting position)", async () => {
    const s = await seller();
    const a = await seedListing(s.id);
    const b = await seedListing(s.id);
    await setListingPhoneHidden(s.scope, { listingId: b, hidden: true });
    const own = await readOwnListings(s.scope);
    expect(own.find((l) => l.id === a)?.contactPhoneHidden).toBe(false);
    expect(own.find((l) => l.id === b)?.contactPhoneHidden).toBe(true);
  });
});
