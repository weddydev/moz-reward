import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createListingAction, editListingAction } from "@/features/marketplace/actions";
import type { ShopId } from "@/lib/brand";
import type { CountryCode } from "@/lib/countries";
import { newId } from "@/lib/id";
import { type ListingInput, listingEditInput, listingInput } from "@/lib/marketplace/listing";
import { type Currency, LISTING_PRICE_MAX } from "@/lib/money";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import {
  type CustomerScope,
  mintCustomerScope,
  mintShopScope,
  publicScope,
  type ShopScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { listings, pointRequests, shops } from "@/server/db/schema";
import { isAppError } from "@/server/errors";
import { transaction, withScope } from "@/server/repos/_base";
import { readAwardCap } from "@/server/repos/approvals";
import { approveRequest } from "@/server/services/approvals";
import { loadListingEditor, loadMyListings } from "@/server/services/listing-own";
import { loadListingDetail } from "@/server/services/listing-reads";
import { createListing, editListing } from "@/server/services/listings";
import { saveQuickPicks } from "@/server/services/shop-settings";
import {
  makeCustomerProfile,
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));

/** DI-03 step C: listing currency and the shop's own money, against the real database (0146). */
const ALL: readonly CountryCode[] = ["GB", "SA", "IN", "PK"];
const PHONE: Record<Currency, string> = {
  GBP: "07911 123456",
  SAR: "050 123 4567",
  INR: "98765 43210",
  PKR: "0301 2345678",
};

beforeAll(() => {
  vi.stubEnv("FLAG_MARKETPLACE", "true");
});
afterEach(() => {
  vi.stubEnv("SHOP_COUNTRIES", "");
});
afterAll(() => {
  vi.unstubAllEnvs();
});

async function seller(): Promise<{ id: string; scope: CustomerScope }> {
  const u = await makeUser();
  await makeCustomerProfile(u.id, { isAdultConfirmed: true, adultConfirmedAt: new Date() });
  return { id: u.id, scope: mintCustomerScope({ userId: u.id }) };
}

const fields = (currency: Currency, over: Record<string, unknown> = {}) => ({
  title: "Road bike, 54 cm",
  description: "Barely used. Collection only.",
  pricePence: 12_000,
  category: "sports",
  area: "Olaya",
  sellerType: "private",
  phone: PHONE[currency],
  photoIds: [],
  rulesAccepted: true,
  ...(currency === "GBP" ? {} : { currency }),
  ...over,
});
const form = (currency: Currency, over: Record<string, unknown> = {}): ListingInput =>
  listingInput.parse(fields(currency, over));

async function refusal(fn: () => Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await fn();
  } catch (err) {
    if (isAppError(err)) return err.fieldErrors ?? {};
    throw err;
  }
  throw new Error("expected a refusal");
}

/** The constraint a raw write hits, or null when it goes through. */
async function constraintOf(run: Promise<unknown>): Promise<string | null> {
  try {
    await run;
    return null;
  } catch (err) {
    const cause = (err as { cause?: unknown }).cause ?? err;
    return (cause as { constraint_name?: string }).constraint_name ?? String(cause);
  }
}

describe("[DI-03] a listing's own currency", () => {
  it.each(["SAR", "INR", "PKR"] as const)("%s: stored, read back and shown", async (currency) => {
    const s = await seller();
    const made = await createListing(
      s.scope,
      form(currency, { pricePence: LISTING_PRICE_MAX[currency] }),
      new Date(),
      ALL,
    );
    const [mine] = await loadMyListings(s.scope);
    expect(mine).toMatchObject({ currency, pricePence: LISTING_PRICE_MAX[currency] });
    expect((await loadListingEditor(s.scope, made.listingId))?.currency).toBe(currency);
    await db().update(listings).set({ status: "active" }).where(eq(listings.id, made.listingId));
    const shown = await loadListingDetail(null, made.listingId);
    expect(JSON.stringify(shown)).toContain(`"currency":"${currency}"`);
  });

  it("outside demo mode a tampered currency or a foreign number is refused, and nothing is stored", async () => {
    const s = await seller();
    expect(await refusal(() => createListing(s.scope, form("SAR")))).toHaveProperty("currency");
    expect(
      await refusal(() => createListing(s.scope, form("GBP", { phone: "+966 50 123 4567" }))),
    ).toEqual({ phone: ["Enter a UK phone number buyers can call."] });
    expect(await loadMyListings(s.scope)).toEqual([]);
  });

  it("[IC-1] the action itself reads the country switch: SAR is refused with it off and taken with it on", async () => {
    const s = await seller();
    const p = await loadPrincipal({
      userId: s.id,
      mfaVerified: false,
      sessionCreatedAt: new Date(),
    });
    const post = () => runAsPrincipal(p, () => createListingAction(fields("SAR")));
    vi.stubEnv("SHOP_COUNTRIES", "");
    const off = await post();
    expect(off.ok ? null : off.error.fieldErrors).toHaveProperty("currency");
    vi.stubEnv("SHOP_COUNTRIES", "SA,IN,PK");
    const on = await post();
    expect(on.ok).toBe(true);
    if (!on.ok) return;
    const edited = await runAsPrincipal(p, () =>
      editListingAction({
        ...fields("SAR", { pricePence: 9_900 }),
        listingId: on.data.listingId,
        version: on.data.version,
      }),
    );
    expect(edited.ok).toBe(true);
  });

  it("a listing keeps its currency: an edit naming another is refused, for a GBP and a SAR listing", async () => {
    const s = await seller();
    const pounds = await createListing(s.scope, form("GBP"), new Date(), ALL);
    const riyals = await createListing(s.scope, form("SAR"), new Date(), ALL);
    const edit = (id: string, currency: Currency) =>
      editListing(
        s.scope,
        listingEditInput.parse({ ...fields(currency), listingId: id, version: 1 }),
        ALL,
      );
    await expect(edit(pounds.listingId, "SAR")).rejects.toMatchObject({ code: "CONFLICT" });
    // No currency named reads as pounds, so a stale tab can't reprice a riyal listing either.
    await expect(edit(riyals.listingId, "GBP")).rejects.toMatchObject({ code: "CONFLICT" });
    await edit(pounds.listingId, "GBP");
    const own = await loadMyListings(s.scope);
    expect(own.map((l) => l.currency).sort()).toEqual(["GBP", "SAR"]);
  });

  it("an open SAR listing can still be edited after demo mode is switched off (its number kept)", async () => {
    const s = await seller();
    const made = await createListing(s.scope, form("SAR"), new Date(), ALL);
    const { phone: _phone, ...rest } = fields("SAR", { pricePence: 5_000 });
    const input = listingEditInput.parse({ ...rest, listingId: made.listingId, version: 1 });
    expect((await editListing(s.scope, input)).version).toBe(2);
  });

  it("the database's own walls: codes, a cap per currency, GBP by default, no change by the web role", async () => {
    const s = await seller();
    const made = await createListing(s.scope, form("GBP"));
    const [row] = await db().select().from(listings).where(eq(listings.id, made.listingId));
    expect(row?.currency).toBe("GBP");
    const set = (v: { currency: string; pricePence: number }) =>
      constraintOf(
        db()
          .update(listings)
          .set(v as { currency: Currency; pricePence: number })
          .where(eq(listings.id, made.listingId)),
      );
    expect(await set({ currency: "USD", pricePence: 1 })).toBe("listings_currency");
    for (const c of ["GBP", "SAR", "INR", "PKR"] as const) {
      expect(await set({ currency: c, pricePence: LISTING_PRICE_MAX[c] + 1 })).toBe(
        "listings_price",
      );
      expect(await set({ currency: c, pricePence: LISTING_PRICE_MAX[c] })).toBeNull();
    }
    const denied = await constraintOf(
      withScope(s.scope, (q) =>
        q.execute(sql`UPDATE listings SET currency = 'SAR' WHERE id = ${made.listingId}::uuid`),
      ),
    );
    expect(denied).toMatch(/permission denied/);
  });

  it("a release that names no currency still inserts (the old release during a Deploy)", async () => {
    const s = await seller();
    const id = newId();
    await db().execute(sql`
      INSERT INTO listings (id, seller_id, status, title, description, price_pence, category, area_label, seller_type,
                            expires_at)
      VALUES (${id}::uuid, ${s.id}::uuid, 'active', 'Lamp', 'Works.', 500, 'home', 'Leeds', 'private',
              now() + interval '30 days')`);
    const [row] = await db().select().from(listings).where(eq(listings.id, id));
    expect(row?.currency).toBe("GBP");
  });
});

describe("[DI-03] a shop's own money", () => {
  async function shopIn(country: CountryCode): Promise<{ id: string; owner: ShopScope }> {
    const shop = await makeShop({ country });
    const u = await makeUser();
    await makeStaff(shop.id, u.id, "owner");
    return { id: shop.id, owner: mintShopScope({ userId: u.id, shopId: shop.id, role: "owner" }) };
  }

  async function request(shopId: string): Promise<string> {
    const c = await makeUser();
    const m = await makeMembership(c.id, shopId);
    const id = newId();
    await db()
      .insert(pointRequests)
      .values({
        id,
        membershipId: m.id,
        userId: c.id,
        shopId,
        idempotencyKey: newId(),
        requestedAt: new Date(Date.now() - 60_000),
      });
    return id;
  }

  it("the award cap's money is about the same everywhere: £500, SAR 2,500, ₹50,000, PKR 100,000", async () => {
    const pence: number[] = [];
    for (const c of ALL) {
      const { owner } = await shopIn(c);
      const cap = await transaction(owner, (tx) => readAwardCap(owner, tx));
      expect(cap.gold).toBe(500);
      pence.push(cap.pence);
    }
    expect(pence).toEqual([50_000, 250_000, 5_000_000, 10_000_000]);
    // Outside a shop's own transaction the stored cap is unchanged.
    const visitor = publicScope("test: the cap outside a shop");
    const [row] = await withScope(visitor, (q) =>
      q.execute<{ pence: number }>(sql`SELECT pence FROM award_cap()`),
    );
    expect(row?.pence).toBe(50_000);
  });

  it.each([
    ["SA", 12_500, 250_000],
    ["IN", 250_000, 5_000_000],
    ["PK", 500_000, 10_000_000],
    ["GB", 2_500, 50_000],
  ] as const)(
    "%s: an ordinary bill earns by the shop's own unit; one over the cap is refused",
    async (country, bill, cap) => {
      const { id, owner } = await shopIn(country);
      await makeProgramme(id, 2_000, { earnMode: "per_pound", earnRate: 10, streak: null });
      const approve = async (amountPence: number) => {
        const requestId = await request(id);
        return transaction(owner, (tx) => approveRequest(owner, { requestId, amountPence }, tx));
      };
      const res = await approve(bill);
      expect(res).toMatchObject({ outcome: "approved", gold: 250 });
      await expect(approve(cap + 1)).rejects.toMatchObject({ code: "LIMIT_REACHED" });
    },
  );

  it("quick-pick prices take the shop's currency from its row", async () => {
    const picks = [{ label: "Family platter", pricePence: 1_500_000 }];
    const uk = await shopIn("GB");
    const pk = await shopIn("PK");
    const ip = "203.0.113.9";
    expect(await refusal(() => saveQuickPicks(uk.owner, { picks, ip }))).toHaveProperty("picks");
    expect((await saveQuickPicks(pk.owner, { picks, ip })).picks).toEqual(picks);
    const [row] = await db()
      .select({ quickPicks: shops.quickPicks })
      .from(shops)
      .where(eq(shops.id, pk.id as ShopId));
    expect(row?.quickPicks).toEqual(picks);
  });
});
