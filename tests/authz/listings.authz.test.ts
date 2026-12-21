import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  blockSellerAction,
  createListingAction,
  deleteListingAction,
  editListingAction,
  markListingSoldAction,
  moreListingsAction,
  nearListingsAction,
  renewListingAction,
  setListingPhoneHiddenAction,
  unblockSellerAction,
} from "@/features/marketplace/actions";
import { newId } from "@/lib/id";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { listings } from "@/server/db/schema";
import { makeCustomerProfile, makeUser } from "@/server/testing/factories";
import { authzMatrix, ROLES, type Role } from "./harness";

/**
 * P4-01 step D (plan §4, §7): the listing actions. A customer account only, while the marketplace is on: staff and
 * admin accounts are refused (`decideMarketCustomer`); a staff member whose membership was ended is a customer
 * again. The matrix's allowed cases reach a business answer (a category not in force; a listing that isn't theirs:
 * NOT_FOUND); the owner-only cases against another customer's real listing are below and in
 * tests/integration/listings.test.ts.
 */

/** `createListing` and `editListing` read the request (demo mode, DI-03): a plain one, no test flags. */
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));

const ALLOWED: Role[] = ["customer", "staff_own_shop_inactive"];

beforeAll(() => {
  vi.stubEnv("FLAG_MARKETPLACE", "true");
});
afterAll(() => {
  vi.unstubAllEnvs();
});

const fields = {
  title: "Road bike",
  description: "Barely used.",
  pricePence: 12_000,
  category: "sports",
  area: "NW1",
  sellerType: "private",
  phone: "07911 123456",
  photoIds: [],
  rulesAccepted: true,
} as const;

authzMatrix("createListingAction", {
  allow: ALLOWED,
  allowCodes: ["VALIDATION"],
  run: () => createListingAction({ ...fields, category: "not_a_category" }),
});

authzMatrix("editListingAction", {
  allow: ALLOWED,
  allowCodes: ["NOT_FOUND"],
  run: () => editListingAction({ ...fields, listingId: newId(), version: 1 }),
});

authzMatrix("renewListingAction", {
  allow: ALLOWED,
  allowCodes: ["NOT_FOUND"],
  run: () => renewListingAction({ listingId: newId() }),
});

authzMatrix("markListingSoldAction", {
  allow: ALLOWED,
  allowCodes: ["NOT_FOUND"],
  run: () => markListingSoldAction({ listingId: newId() }),
});

authzMatrix("deleteListingAction", {
  allow: ALLOWED,
  allowCodes: ["NOT_FOUND"],
  run: () => deleteListingAction({ listingId: newId() }),
});

// P4-03 step E (plan §7 matrix): the hide/show switch is a seller's, like edit; a listing that isn't theirs: NOT_FOUND.
authzMatrix("setListingPhoneHiddenAction", {
  allow: ALLOWED,
  allowCodes: ["NOT_FOUND"],
  run: () => setListingPhoneHiddenAction({ listingId: newId(), hidden: true }),
});

// Step E: reads are open to visitors and any signed-in account (as a customer: their own blocks apply); blocks are
// a customer account's, like selling. The cross-user cases (a block hides both ways; one customer's unblock never
// removes another's block) are in tests/integration/listing-reads.test.ts.
const NO_QUERY = { search: null, category: null, cursor: null };

authzMatrix("moreListingsAction", {
  allow: ROLES,
  run: () => moreListingsAction(NO_QUERY),
});

authzMatrix("nearListingsAction", {
  allow: ROLES,
  run: () => nearListingsAction({ ...NO_QUERY, place: "NW1" }),
});

authzMatrix("blockSellerAction", {
  allow: ALLOWED,
  run: () => blockSellerAction({ listingId: newId() }),
});

authzMatrix("unblockSellerAction", {
  allow: ALLOWED,
  run: () => unblockSellerAction({ sellerCode: "zzzzzzzzzzzz" }),
});

async function adultCustomer() {
  const u = await makeUser();
  await makeCustomerProfile(u.id, { isAdultConfirmed: true, adultConfirmedAt: new Date() });
  return loadPrincipal({ userId: u.id, mfaVerified: false, sessionCreatedAt: new Date() });
}

it("[P4-01][P4-03] owner-only: another customer's edit, renew, sold, delete and hide/show answer NOT_FOUND and change nothing", async () => {
  const [owner, other] = [await adultCustomer(), await adultCustomer()];
  const made = await runAsPrincipal(owner, () => createListingAction(fields));
  if (!made.ok) throw new Error(JSON.stringify(made.error));
  const listingId = made.data.listingId;
  const before = await db().select().from(listings).where(eq(listings.id, listingId));
  const results = await runAsPrincipal(other, async () => [
    await editListingAction({ ...fields, title: "Hijacked", listingId, version: 1 }),
    await renewListingAction({ listingId }),
    await markListingSoldAction({ listingId }),
    await deleteListingAction({ listingId }),
    await setListingPhoneHiddenAction({ listingId, hidden: true }),
  ]);
  for (const r of results) expect(r).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  expect(await db().select().from(listings).where(eq(listings.id, listingId))).toEqual(before);
  // The owner's own delete goes through.
  expect(await runAsPrincipal(owner, () => deleteListingAction({ listingId }))).toMatchObject({
    ok: true,
    data: { status: "ended" },
  });
});

it("[P4-01] with the marketplace off, every listing, read and block action answers NOT_FOUND before any role or data check", async () => {
  vi.stubEnv("FLAG_MARKETPLACE", "false");
  try {
    const p = await adultCustomer();
    const results = await runAsPrincipal(p, async () => [
      await createListingAction(fields),
      await editListingAction({ ...fields, listingId: newId(), version: 1 }),
      await renewListingAction({ listingId: newId() }),
      await markListingSoldAction({ listingId: newId() }),
      await deleteListingAction({ listingId: newId() }),
      await setListingPhoneHiddenAction({ listingId: newId(), hidden: true }),
      await moreListingsAction(NO_QUERY),
      await nearListingsAction({ ...NO_QUERY, place: "NW1" }),
      await blockSellerAction({ listingId: newId() }),
      await unblockSellerAction({ sellerCode: "zzzzzzzzzzzz" }),
    ]);
    for (const r of results) expect(r).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    // A visitor too.
    const visitor = await runAsPrincipal(null, () => moreListingsAction(NO_QUERY));
    expect(visitor).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  } finally {
    vi.stubEnv("FLAG_MARKETPLACE", "true");
  }
});

it("[P4-01] the create action fails closed when Redis is down: 503 with Retry-After, nothing written", async () => {
  const p = await adultCustomer();
  const { limiterRedis } = await import("@/server/security/rate-limit");
  const spy = vi.spyOn(limiterRedis(), "eval").mockRejectedValue(new Error("down"));
  try {
    const r = await runAsPrincipal(p, () => createListingAction(fields));
    expect(r).toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
  } finally {
    spy.mockRestore();
  }
  const rows = await db()
    .select({ id: listings.id })
    .from(listings)
    .where(eq(listings.sellerId, p.userId));
  expect(rows).toHaveLength(0);
});
