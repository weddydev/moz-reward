import { randomInt } from "node:crypto";
import { eq, type SQL, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { mintCustomerScope, mintShopScope, type Scope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { listings, marketplaceSellers, uploads, userBlocks } from "@/server/db/schema";
import { withScope } from "@/server/repos/_base";
import { makeCustomerProfile, makeShop, makeUser } from "@/server/testing/factories";

/**
 * [P4-01] step B (plan docs/phases/P4-01-plan.md §1, §9): the database's own walls on listings, their photos, blocks
 * and customer-owned uploads (migration 0122). Raw SQL as the web role (moz_app) under a customer scope; no service
 * rule helps here.
 */

const DENIED = "42501";
const CHECK = "23514";
const DAY = 86_400_000;

type PgError = { code?: string; constraint_name?: string };

function asPgError(err: unknown): PgError {
  const e = err as PgError & { cause?: PgError };
  return e.cause?.code ? e.cause : e;
}

async function pgError(run: () => Promise<unknown>): Promise<PgError> {
  try {
    await run();
  } catch (err) {
    return asPgError(err);
  }
  return {};
}
const pgCode = async (run: () => Promise<unknown>) => (await pgError(run)).code;

const run = (scope: Scope, q: SQL) => withScope(scope, (tx) => tx.execute(q));
const rows = async <T>(scope: Scope, q: SQL): Promise<T[]> =>
  (await withScope(scope, (tx) => tx.execute(q))) as unknown as T[];

/** The seller's "listings ever posted" count (only listing_admit raises it). */
async function postedCount(user: string): Promise<number | undefined> {
  const [row] = await db()
    .select({ n: marketplaceSellers.listingsPosted })
    .from(marketplaceSellers)
    .where(eq(marketplaceSellers.userId, user));
  return row?.n;
}

const CODE_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const sellerCode = () =>
  Array.from({ length: 12 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");

type Customer = { id: string; scope: Scope };

/** A customer; `seller` also gets their marketplace_sellers row (inserted as themself, as the service will). */
async function customer(o: { adult?: boolean; seller?: boolean } = {}): Promise<Customer> {
  const adult = o.adult ?? true;
  const u = await makeUser();
  await makeCustomerProfile(u.id, {
    isAdultConfirmed: adult,
    adultConfirmedAt: adult ? new Date() : null,
  });
  const scope = mintCustomerScope({ userId: u.id });
  if (o.seller ?? true)
    await run(
      scope,
      sql`INSERT INTO marketplace_sellers (user_id, seller_code) VALUES (${u.id}, ${sellerCode()})`,
    );
  return { id: u.id, scope };
}

/** A listing created through the web role (the guard fills status, times and version). */
async function createListing(c: Customer, id: string = newId()): Promise<string> {
  await run(
    c.scope,
    sql`INSERT INTO listings (id, seller_id, status, title, description, price_pence, category, area_label,
          seller_type, expires_at, created_at, version)
        VALUES (${id}, ${c.id}, 'active', 'Oak table', 'Solid oak, seats four.', 4500, 'home_furniture',
          'Leeds', 'private', now() + interval '400 days', now() - interval '3 days', 9)`,
  );
  return id;
}

/** A listing written by the owner role (no guard): for history the web role can't create. */
async function seedListing(
  sellerId: string,
  o: { status?: string; expiresAt?: Date; createdAt?: Date; endedAt?: Date | null } = {},
): Promise<string> {
  const id = newId();
  const status = o.status ?? "active";
  const open = status === "active" || status === "pending_review";
  await db()
    .insert(listings)
    .values({
      id,
      sellerId,
      status: status as "active",
      title: "Seeded",
      description: "Seeded listing",
      pricePence: 0,
      category: "other",
      areaLabel: "Leeds",
      sellerType: "private",
      expiresAt: o.expiresAt ?? new Date(Date.now() + 30 * DAY),
      createdAt: o.createdAt ?? new Date(),
      endedAt: o.endedAt === undefined ? (open ? null : new Date()) : o.endedAt,
    });
  return id;
}

async function listingRow(id: string) {
  const [row] = await db().select().from(listings).where(eq(listings.id, id));
  return row;
}

/** A customer's ready `listing` upload, written by the owner role (the worker's part). */
async function readyListingUpload(
  ownerUserId: string,
  o: { status?: "ready" | "submitted"; released?: boolean } = {},
): Promise<string> {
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
      status: o.status ?? "ready",
      expiresAt: new Date(Date.now() + 5 * 60_000),
      submittedAt: new Date(),
      etag: "etag",
      processedAt: (o.status ?? "ready") === "ready" ? new Date() : null,
      variants:
        (o.status ?? "ready") === "ready"
          ? [{ format: "webp", width: 640, height: 480, key: `listing-photos/${id}/x-640.webp` }]
          : null,
      releasedAt: o.released ? new Date() : null,
    });
  return id;
}

const addPhoto = (c: Customer, listingId: string, uploadId: string, position = 0) =>
  run(
    c.scope,
    sql`INSERT INTO listing_photos (listing_id, upload_id, position)
        VALUES (${listingId}, ${uploadId}, ${position})`,
  );

describe("[P4-01] listings: insert defaults and the admission walls", () => {
  it("forces creation time, 30-day expiry and version 1; the first 3 ever wait for review, the 4th goes live", async () => {
    const s = await customer();
    const first = await createListing(s);
    const row = await listingRow(first);
    expect(row?.status).toBe("pending_review");
    expect(row?.version).toBe(1);
    expect(row?.endedAt).toBeNull();
    expect(Math.abs((row?.createdAt.getTime() ?? 0) - Date.now())).toBeLessThan(60_000);
    expect(Math.abs((row?.expiresAt.getTime() ?? 0) - (Date.now() + 30 * DAY))).toBeLessThan(
      60_000,
    );

    const second = await createListing(s);
    await createListing(s);
    // End two (the seller's own choice), so the 4th fits under the 3-active wall: it skips review.
    for (const id of [first, second])
      await run(
        s.scope,
        sql`UPDATE listings SET status = 'ended', ended_at = now(), version = version + 1 WHERE id = ${id}`,
      );
    const fourth = await createListing(s);
    expect((await listingRow(fourth))?.status).toBe("active");
  });

  it("refuses a 4th active listing with the named constraint; expired and ended ones don't count", async () => {
    const s = await customer();
    await seedListing(s.id);
    await seedListing(s.id, { status: "pending_review" });
    await seedListing(s.id, { expiresAt: new Date(Date.now() - DAY) }); // expired: not counted
    await seedListing(s.id, { status: "ended" });
    await seedListing(s.id, { status: "sold" });
    await createListing(s); // the 3rd counted one
    const e = await pgError(() => createListing(s));
    expect(e.code).toBe(CHECK);
    expect(e.constraint_name).toBe("listings_active_limit");
  });

  it("10 parallel creates for a seller with 2 active: exactly one succeeds", async () => {
    const s = await customer();
    await seedListing(s.id);
    await seedListing(s.id);
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => createListing(s)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const codes = results
      .filter((r): r is PromiseRejectedResult => r.status === "rejected")
      .map((r) => asPgError(r.reason));
    expect(new Set(codes.map((c) => c.constraint_name))).toEqual(
      new Set(["listings_active_limit"]),
    );
  });

  it("refuses an 11th listing of the London day (the DB's second count)", async () => {
    const s = await customer();
    for (let i = 0; i < 10; i++) await seedListing(s.id, { status: "ended" });
    // Yesterday's (London) listings don't count.
    await seedListing(s.id, { status: "ended", createdAt: new Date(Date.now() - 2 * DAY) });
    const e = await pgError(() => createListing(s));
    expect(e.code).toBe(CHECK);
    expect(e.constraint_name).toBe("listings_daily_limit");
  });

  it("refuses a seller without the 18+ confirmation, and one with no seller row", async () => {
    const minor = await customer({ adult: false });
    const e = await pgError(() => createListing(minor));
    expect(e.code).toBe(DENIED);
    expect(e.constraint_name).toBe("listings_adult_required");

    const noRow = await customer({ seller: false });
    expect((await pgError(() => createListing(noRow))).constraint_name).toBe(
      "listings_seller_required",
    );
  });

  it("a customer can't create a listing for someone else, and a shop scope can't create one at all", async () => {
    const a = await customer();
    const b = await customer();
    expect(await pgCode(() => createListing({ id: b.id, scope: a.scope }))).toBe(DENIED);
    const shop = await makeShop();
    const team = mintShopScope({ userId: a.id, shopId: shop.id, role: "owner" });
    expect(await pgCode(() => createListing({ id: a.id, scope: team }))).toBe(DENIED);
  });

  it("listing_admit (definer) admits only the calling customer's own listings", async () => {
    const a = await customer();
    const b = await customer();
    const call = (scope: Scope, seller: string, insert: boolean) =>
      run(scope, sql`SELECT public.listing_admit(${seller}::uuid, ${newId()}::uuid, ${insert})`);
    // Raw SQL as moz_app naming another seller: refused before any count moves.
    const before = await postedCount(b.id);
    expect(await pgCode(() => call(a.scope, b.id, true))).toBe(DENIED);
    expect(await pgCode(() => call(a.scope, b.id, false))).toBe(DENIED);
    expect(await postedCount(b.id)).toBe(before);
    const shop = await makeShop();
    const team = mintShopScope({ userId: a.id, shopId: shop.id, role: "owner" });
    expect(await pgCode(() => call(team, a.id, false))).toBe(DENIED);
    // The caller's own renew check still answers.
    expect(await pgCode(() => call(a.scope, a.id, false))).toBeUndefined();
  });
});

describe("[P4-01] listings_guard: updates", () => {
  const update = (c: Customer, id: string, set: SQL) =>
    run(c.scope, sql`UPDATE listings SET ${set} WHERE id = ${id}`);

  it("edits content with version + 1 only; id, seller and creation time never change", async () => {
    const s = await customer();
    const id = await createListing(s);
    await update(s, id, sql`title = 'Oak table (two chairs)', version = version + 1`);
    expect((await listingRow(id))?.version).toBe(2);
    expect(await pgCode(() => update(s, id, sql`title = 'No version bump'`))).toBe(DENIED);
    expect(await pgCode(() => update(s, id, sql`version = version + 2`))).toBe(DENIED);
    expect(
      await pgCode(() =>
        update(s, id, sql`created_at = now() - interval '1 day', version = version + 1`),
      ),
    ).toBe(DENIED);
    const other = await customer();
    expect(
      await pgCode(() =>
        db().execute(sql`UPDATE listings SET seller_id = ${other.id} WHERE id = ${id}`),
      ),
    ).toBe(DENIED);
  });

  it("ends a listing or sells an active one, stamped now; never back to active, never removed", async () => {
    const s = await customer();
    const pending = await createListing(s);
    expect(
      await pgCode(() => update(s, pending, sql`status = 'active', version = version + 1`)),
    ).toBe(DENIED);
    expect(
      await pgCode(() =>
        update(s, pending, sql`status = 'sold', ended_at = now(), version = version + 1`),
      ),
    ).toBe(DENIED);
    expect(
      await pgCode(() =>
        update(s, pending, sql`status = 'removed', ended_at = now(), version = version + 1`),
      ),
    ).toBe(DENIED);
    // Ending must not slip a content change in.
    expect(
      await pgCode(() =>
        update(
          s,
          pending,
          sql`status = 'ended', ended_at = now(), title = 'x', version = version + 1`,
        ),
      ),
    ).toBe(DENIED);
    await update(s, pending, sql`status = 'ended', ended_at = now(), version = version + 1`);
    expect((await listingRow(pending))?.status).toBe("ended");
    // Nothing changes on an ended listing.
    expect(
      await pgCode(() => update(s, pending, sql`title = 'Again', version = version + 1`)),
    ).toBe(DENIED);

    const active = await seedListing(s.id);
    await update(s, active, sql`status = 'sold', ended_at = now(), version = version + 1`);
    const sold = await listingRow(active);
    expect(sold?.status).toBe("sold");
    expect(sold?.endedAt).not.toBeNull();
  });

  it("renews an active listing to 30 days from now; an expired one only under the 3-active wall", async () => {
    const s = await customer();
    const live = await seedListing(s.id, { expiresAt: new Date(Date.now() + 2 * DAY) });
    await update(s, live, sql`expires_at = now() + interval '30 days', version = version + 1`);
    expect(
      Math.abs(((await listingRow(live))?.expiresAt.getTime() ?? 0) - (Date.now() + 30 * DAY)),
    ).toBeLessThan(60_000);
    expect(
      await pgCode(() =>
        update(s, live, sql`expires_at = now() + interval '90 days', version = version + 1`),
      ),
    ).toBe(DENIED);
    const pending = await seedListing(s.id, { status: "pending_review" });
    expect(
      await pgCode(() =>
        update(s, pending, sql`expires_at = now() + interval '30 days', version = version + 1`),
      ),
    ).toBe(DENIED);

    const expired = await seedListing(s.id, { expiresAt: new Date(Date.now() - DAY) });
    await seedListing(s.id); // live + pending + this = 3 counted
    const e = await pgError(() =>
      update(s, expired, sql`expires_at = now() + interval '30 days', version = version + 1`),
    );
    expect(e.constraint_name).toBe("listings_active_limit");
  });
});

describe("[P4-01] listings RLS", () => {
  const visible = async (c: Customer | { scope: Scope }, id: string) =>
    (await rows<{ id: string }>(c.scope, sql`SELECT id FROM listings WHERE id = ${id}`)).length ===
    1;

  it("others see only active, unexpired listings; the seller sees all of their own", async () => {
    const s = await customer();
    const buyer = await customer({ seller: false });
    const active = await seedListing(s.id);
    const pending = await seedListing(s.id, { status: "pending_review" });
    const expired = await seedListing(s.id, { expiresAt: new Date(Date.now() - DAY) });
    const removed = await seedListing(s.id, { status: "removed" });
    expect(await visible(buyer, active)).toBe(true);
    for (const id of [pending, expired, removed]) {
      expect(await visible(buyer, id)).toBe(false);
      expect(await visible(s, id)).toBe(true);
    }
    // A shop scope reads no listing at all.
    const shop = await makeShop();
    expect(
      await visible(
        { scope: mintShopScope({ userId: buyer.id, shopId: shop.id, role: "owner" }) },
        active,
      ),
    ).toBe(false);
  });

  it("a block hides listings both ways", async () => {
    const s = await customer();
    const buyer = await customer();
    const id = await seedListing(s.id);
    const theirs = await seedListing(buyer.id);
    await run(
      buyer.scope,
      sql`INSERT INTO user_blocks (blocker_id, blocked_id) VALUES (${buyer.id}, ${s.id})`,
    );
    expect(await visible(buyer, id)).toBe(false);
    expect(await visible(s, theirs)).toBe(false);
    // The blocked user can't see the block itself.
    expect(
      await rows(s.scope, sql`SELECT 1 FROM user_blocks WHERE blocked_id = ${s.id}`),
    ).toHaveLength(0);
  });

  it("[P4-01] (P4-A close) app_blocked_between answers only about the caller's own blocks (FOLLOWUPS P4-01 H1 L5)", async () => {
    const a = await customer();
    const b = await customer();
    const nosy = await customer();
    await run(
      a.scope,
      sql`INSERT INTO user_blocks (blocker_id, blocked_id) VALUES (${a.id}, ${b.id})`,
    );
    const ask = async (who: { scope: Scope }, x: string, y: string) =>
      (
        await rows<{ v: boolean }>(
          who.scope,
          sql`SELECT public.app_blocked_between(${x}::uuid, ${y}::uuid) AS v`,
        )
      )[0]!.v;
    expect(await ask(a, a.id, b.id)).toBe(true);
    expect(await ask(b, a.id, b.id)).toBe(true); // either side may ask (the listings policy asks as the viewer)
    expect(await ask(nosy, a.id, b.id)).toBe(false); // a third customer learns nothing
    expect(await ask(nosy, b.id, a.id)).toBe(false);
  });

  it("nobody but the seller updates a listing; the web role deletes none (a seller's delete ends it)", async () => {
    const s = await customer();
    const other = await customer();
    const id = await seedListing(s.id);
    await run(
      other.scope,
      sql`UPDATE listings SET title = 'Mine now', version = version + 1 WHERE id = ${id}`,
    );
    expect((await listingRow(id))?.title).toBe("Seeded");
    // Deletes are soft (ended_at; the retention purge removes the row): moz_app has no DELETE at all.
    const removed = await seedListing(s.id, { status: "removed" });
    for (const [scope, target] of [
      [other.scope, id],
      [s.scope, id],
      [s.scope, removed],
    ] as const)
      expect(await pgCode(() => run(scope, sql`DELETE FROM listings WHERE id = ${target}`))).toBe(
        DENIED,
      );
    expect(await listingRow(id)).toBeDefined();
    expect(await listingRow(removed)).toBeDefined();
  });

  it("the web role never reads the sealed phone columns", async () => {
    const s = await customer();
    await seedListing(s.id);
    expect(
      await pgCode(() =>
        run(s.scope, sql`SELECT contact_phone_enc FROM listings WHERE seller_id = ${s.id}`),
      ),
    ).toBe(DENIED);
    expect(
      await pgCode(() =>
        run(s.scope, sql`SELECT contact_phone_key_id FROM listings WHERE seller_id = ${s.id}`),
      ),
    ).toBe(DENIED);
  });
});

describe("[P4-01] listing photos", () => {
  it("takes the seller's own ready, unreleased listing upload; never another's, a pending or a released one", async () => {
    const s = await customer();
    const other = await customer();
    const id = await createListing(s);
    await addPhoto(s, id, await readyListingUpload(s.id), 0);
    for (const upload of [
      await readyListingUpload(other.id),
      await readyListingUpload(s.id, { status: "submitted" }),
      await readyListingUpload(s.id, { released: true }),
    ]) {
      const e = await pgError(() => addPhoto(s, id, upload, 1));
      expect(e.code).toBe(DENIED);
    }
  });

  it("holds at most 5 (positions 0–4); a row only ever changes position", async () => {
    const s = await customer();
    const id = await createListing(s);
    const u0 = await readyListingUpload(s.id);
    await addPhoto(s, id, u0, 0);
    expect(await pgCode(async () => addPhoto(s, id, await readyListingUpload(s.id), 5))).toBe(
      CHECK,
    );
    await run(s.scope, sql`UPDATE listing_photos SET position = 4 WHERE upload_id = ${u0}`);
    const u1 = await readyListingUpload(s.id);
    expect(
      await pgCode(() =>
        run(s.scope, sql`UPDATE listing_photos SET upload_id = ${u1} WHERE upload_id = ${u0}`),
      ),
    ).toBe(DENIED);
  });

  it("another customer can't add a photo to someone else's listing", async () => {
    const s = await customer();
    const other = await customer();
    const id = await createListing(s);
    expect(await pgCode(async () => addPhoto(other, id, await readyListingUpload(other.id)))).toBe(
      DENIED,
    );
  });
});

describe("[P4-01] customer-owned uploads", () => {
  it("a customer reads only their own listing uploads", async () => {
    const a = await customer();
    const b = await customer();
    const mine = await readyListingUpload(a.id);
    const theirs = await readyListingUpload(b.id);
    const seen = await rows<{ id: string }>(
      a.scope,
      sql`SELECT id FROM uploads WHERE id IN (${mine}, ${theirs})`,
    );
    expect(seen.map((r) => r.id)).toEqual([mine]);
  });

  it("inserts a listing upload only as its owner, with no shop", async () => {
    const a = await customer();
    const b = await customer();
    const insert = (owner: string, shop: string | null) =>
      run(
        a.scope,
        sql`INSERT INTO uploads (id, shop_id, owner_user_id, requested_by, purpose, content_type, size, expires_at)
            VALUES (${newId()}, ${shop}, ${owner}, ${a.id}, 'listing', 'image/jpeg', 1000, now() + interval '5 minutes')`,
      );
    await insert(a.id, null);
    expect(await pgCode(() => insert(b.id, null))).toBe(DENIED);
    const shop = await makeShop();
    expect(await pgCode(() => insert(a.id, shop.id))).toBe(DENIED);
  });

  it("the owner never changes, whoever writes", async () => {
    const a = await customer();
    const b = await customer();
    const id = await readyListingUpload(a.id);
    expect(
      await pgCode(() =>
        db().execute(sql`UPDATE uploads SET owner_user_id = ${b.id} WHERE id = ${id}`),
      ),
    ).toBe(DENIED);
  });

  it("attaches only beside its listing_photos row of this transaction; releases only once no listing uses it", async () => {
    const s = await customer();
    const id = await createListing(s);
    const lone = await readyListingUpload(s.id);
    expect(
      await pgCode(() =>
        run(s.scope, sql`UPDATE uploads SET attached_at = now() WHERE id = ${lone}`),
      ),
    ).toBe(DENIED);

    const used = await readyListingUpload(s.id);
    await withScope(s.scope, async (tx) => {
      await tx.execute(
        sql`INSERT INTO listing_photos (listing_id, upload_id, position) VALUES (${id}, ${used}, 0)`,
      );
      await tx.execute(sql`UPDATE uploads SET attached_at = now() WHERE id = ${used}`);
    });
    const [attached] = await db().select().from(uploads).where(eq(uploads.id, used));
    expect(attached?.attachedAt).not.toBeNull();

    // In use: no release. Unlinked in the same transaction: released.
    expect(
      await pgCode(() =>
        run(s.scope, sql`UPDATE uploads SET released_at = now() WHERE id = ${used}`),
      ),
    ).toBe(DENIED);
    await withScope(s.scope, async (tx) => {
      await tx.execute(sql`DELETE FROM listing_photos WHERE upload_id = ${used}`);
      await tx.execute(sql`UPDATE uploads SET released_at = now() WHERE id = ${used}`);
    });
    const [released] = await db().select().from(uploads).where(eq(uploads.id, used));
    expect(released?.releasedAt).not.toBeNull();
  });
});

describe("[P4-01] blocks, sellers and reveals", () => {
  it("a customer blocks as themself only, never themself, and at most 500 users", async () => {
    const a = await customer({ seller: false });
    const b = await customer({ seller: false });
    const block = (blocker: string, blocked: string) =>
      run(
        a.scope,
        sql`INSERT INTO user_blocks (blocker_id, blocked_id) VALUES (${blocker}, ${blocked})`,
      );
    expect(await pgCode(() => block(b.id, a.id))).toBe(DENIED);
    expect(await pgCode(() => block(a.id, a.id))).toBe(CHECK);

    const many = await Promise.all(Array.from({ length: 500 }, () => makeUser({ password: null })));
    await db()
      .insert(userBlocks)
      .values(many.map((u) => ({ blockerId: a.id, blockedId: u.id })));
    const e = await pgError(() => block(a.id, b.id));
    expect(e.constraint_name).toBe("user_blocks_limit");
  });

  it("a seller row starts at 0 posted, as its own user; its code and user never change", async () => {
    const a = await customer({ seller: false });
    const b = await customer({ seller: false });
    const insert = (user: string, posted: number) =>
      run(
        a.scope,
        sql`INSERT INTO marketplace_sellers (user_id, seller_code, listings_posted) VALUES (${user}, ${sellerCode()}, ${posted})`,
      );
    expect(await pgCode(() => insert(a.id, 5))).toBe(DENIED);
    expect(await pgCode(() => insert(b.id, 0))).toBe(DENIED);
    await insert(a.id, 0);
    expect(
      await pgCode(() =>
        run(
          a.scope,
          sql`UPDATE marketplace_sellers SET listings_posted = 0 WHERE user_id = ${a.id}`,
        ),
      ),
    ).toBe(DENIED);
    expect(
      await pgCode(() =>
        db().execute(
          sql`UPDATE marketplace_sellers SET seller_code = ${sellerCode()} WHERE user_id = ${a.id}`,
        ),
      ),
    ).toBe("23001"); // restrict_violation (reject_mutation), for the owner role too
  });

  it("the web role never writes a reveal (P4-03: nor reads one; only listing_reveal writes)", async () => {
    const s = await customer();
    const viewer = await customer({ seller: false });
    const id = await seedListing(s.id);
    expect(
      await pgCode(() =>
        run(
          viewer.scope,
          sql`INSERT INTO listing_reveals (id, listing_id, viewer_id, seller_id, reveal_day)
              VALUES (${newId()}, ${id}, ${viewer.id}, ${s.id}, current_date)`,
        ),
      ),
    ).toBe(DENIED);
  });
});
