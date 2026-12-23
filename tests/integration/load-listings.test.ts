import { eq, inArray, sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { newId } from "@/lib/id";
import { incomingKeyOf, listingPublicPrefixOf, variantPrefixOf } from "@/lib/uploads";
import { mintCustomerScope } from "@/server/authz/scope";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import {
  LOAD_CUSTOMER_ID_LIKE,
  LOAD_ID_PREFIX,
  LOAD_LISTINGS_PER_SELLER,
  LOAD_SIZES,
  type LoadSizes,
  loadId,
  loadListingIdLike,
  removeLoadSeed,
  runLoadSeed,
} from "@/server/db/load-seed";
import { gameSessions, listingPhotos, moderationItems, uploads } from "@/server/db/schema";
import { incomingStorage, privateStorage, storage } from "@/server/integrations/storage";
import type { Limiter } from "@/server/security/rate-limit";
import { loadListingDetail, loadMarketFeed } from "@/server/services/listing-reads";
import { revealListingNumber } from "@/server/services/listing-reveal";
import { loadSeedMain } from "../../scripts/lib/load-seed-main";
import { makeUser } from "../fixtures/factories";
import { ensureBucket } from "../support/storage";

/**
 * P4-10 step F (criterion 3; FOLLOWUPS L300): the load seed's live Market listings, for the k6 smoke's Market home,
 * listing detail and reveal. Rows written by moz_worker like the rest of the load seed (fixed `10ad5eed-` ids, no
 * outbox, no moderation item, no new grant), removed with their sellers by `remove` (cascade as the table owner).
 */
const SIZES: LoadSizes = { shops: 2, customers: 4, staff: 2, owners: 1, listings: 7 };
const SELLERS = Math.ceil(7 / LOAD_LISTINGS_PER_SELLER);
const STAGING = { appEnv: "staging", flag: "1" } as const;
const seed = () => runLoadSeed(dbAs("system"), SIZES);
const remove = () => removeLoadSeed(dbAs("system"));

async function rows<T>(query: ReturnType<typeof sql>): Promise<T[]> {
  return [...((await db().execute(query)) as unknown as Iterable<T>)];
}
async function one<T>(query: ReturnType<typeof sql>): Promise<T> {
  const [row] = await rows<T>(query);
  return row as T;
}

const loadListings = () =>
  one<{ n: number; active: number; sealed: number }>(sql`
    SELECT count(*)::int AS n, count(*) FILTER (WHERE status = 'active' AND expires_at > now())::int AS active,
           count(*) FILTER (WHERE contact_phone_enc IS NOT NULL AND contact_phone_key_id IS NOT NULL
                              AND NOT contact_phone_hidden)::int AS sealed
      FROM listings WHERE id::text LIKE ${loadListingIdLike}`);

/** Lets every burst limit through (this file is about the seeded rows, not the reveal's per-minute limits). */
const noBurst: Limiter = () =>
  Promise.resolve({ ok: true, remaining: 1, resetAt: new Date(Date.now() + 60_000) });

afterEach(async () => {
  // As the owner: what a case plants on purpose (an open moderation item, a load listing moved to a real seller).
  await db().execute(
    sql`DELETE FROM moderation_items WHERE target_id::text LIKE ${loadListingIdLike}`,
  );
  await db().execute(sql`DELETE FROM listings WHERE id::text LIKE ${loadListingIdLike}`);
  await db().execute(
    sql`DELETE FROM uploads WHERE owner_user_id::text LIKE ${`${LOAD_ID_PREFIX}%`}`,
  );
  await db().execute(sql`DELETE FROM users WHERE id::text LIKE ${`${LOAD_ID_PREFIX}%`}`);
  await remove();
});

describe("[P4-10] load seed: live Market listings (step F, criterion 3)", () => {
  it("[P4-10] the launch tier seeds 60 listings, three a seller", () => {
    expect(LOAD_SIZES.listings).toBe(60);
    expect(LOAD_LISTINGS_PER_SELLER).toBe(3);
  });

  it("[P4-10] seeds live listings with sealed numbers, three a seller; twice = same; no outbox row, no moderation item", async () => {
    const outboxBefore = await one<{ n: number }>(sql`SELECT count(*)::int AS n FROM outbox`);
    const itemsBefore = await one<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM moderation_items`,
    );
    const first = await seed();
    expect(first).toMatchObject({ sellers: SELLERS, listings: 7 });
    expect(first.users).toBe(SIZES.customers + SIZES.staff + SELLERS);
    // Sellers are not load customers: the customer count (and the sessions CLI) never sees them.
    expect(first.customers).toBe(SIZES.customers);
    expect(await loadListings()).toEqual({ n: 7, active: 7, sealed: 7 });
    const perSeller = await rows<{ n: number; posted: number; code: string }>(sql`
      SELECT count(l.id)::int AS n, s.listings_posted AS posted, s.seller_code AS code
        FROM marketplace_sellers s LEFT JOIN listings l ON l.seller_id = s.user_id
       WHERE s.user_id::text LIKE ${`${LOAD_ID_PREFIX}%`} GROUP BY s.user_id, s.listings_posted, s.seller_code
       ORDER BY s.user_id`);
    expect(perSeller.map((s) => s.n)).toEqual([3, 3, 1]);
    for (const s of perSeller) {
      expect(s.posted).toBe(s.n);
      expect(s.code).toMatch(/^zzzz\d{8}$/);
    }
    // Every seller is an 18+ adult with a profile (a buyer's reveal needs a live seller), never a load customer id.
    expect(
      await one<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM customer_profiles c JOIN marketplace_sellers s ON s.user_id = c.user_id
         WHERE s.user_id::text LIKE ${`${LOAD_ID_PREFIX}0006-%`} AND c.is_adult_confirmed`),
    ).toEqual({ n: SELLERS });

    expect(await seed()).toEqual(first);
    expect(await one<{ n: number }>(sql`SELECT count(*)::int AS n FROM outbox`)).toEqual(
      outboxBefore,
    );
    expect(await one<{ n: number }>(sql`SELECT count(*)::int AS n FROM moderation_items`)).toEqual(
      itemsBefore,
    );
  });

  it("[P4-10] a load customer sees them on the Market and in detail, and reveals a number through the real service", async () => {
    await seed();
    const viewer = mintCustomerScope({ userId: loadId("customer", 0) });
    const page = await loadMarketFeed(viewer, { search: null, category: null, cursor: null });
    const seen = page.cards.map((c) => c.id).filter((id) => id.startsWith(LOAD_ID_PREFIX));
    expect(seen.length).toBe(7);
    const listingId = loadId("listing", 0);
    const detail = await loadListingDetail(viewer, listingId);
    expect(detail?.kind).toBe("live");
    if (detail?.kind === "live") {
      expect(detail.listing.id).toBe(listingId);
      expect(detail.seller).not.toBeNull();
    }
    const revealed = await revealListingNumber(
      viewer,
      { listingId },
      { ip: "81.2.69.160", requestId: "load-listings-test", limiter: noBurst },
    );
    // Ofcom's drama range (020 7946 0xxx): never a real person's number.
    expect(revealed.e164).toMatch(/^\+442079460\d{3}$/);
  });

  it("[P4-10] remove deletes the sellers, their listings, seller rows and reveals (cascade), and leaves 0 counts", async () => {
    await seed();
    const viewer = mintCustomerScope({ userId: loadId("customer", 1) });
    await revealListingNumber(
      viewer,
      { listingId: loadId("listing", 1) },
      { ip: "81.2.69.161", requestId: "load-listings-test", limiter: noBurst },
    );
    const removal = await remove();
    expect(removal.left.users).toBe(0);
    expect(removal.marketLeft).toEqual({ sellers: 0, listings: 0 });
    expect(await loadListings()).toEqual({ n: 0, active: 0, sealed: 0 });
    expect(
      await one<{ sellers: number; reveals: number }>(sql`
        SELECT (SELECT count(*)::int FROM marketplace_sellers WHERE user_id::text LIKE ${`${LOAD_ID_PREFIX}%`}) AS sellers,
               (SELECT count(*)::int FROM listing_reveals WHERE listing_id::text LIKE ${loadListingIdLike}) AS reveals`),
    ).toEqual({ sellers: 0, reveals: 0 });
  });

  it("[P4-10] the CLI's seed and remove lines carry the listing counts (counts only)", async () => {
    const lines: string[] = [];
    const io = { log: (l: string) => lines.push(l), error: (l: string) => lines.push(l) };
    expect(await loadSeedMain(["seed"], STAGING, io, async () => {}, SIZES)).toBe(0);
    expect(lines.at(-1)).toMatch(/"sellers":3,"listings":7\}$/);
    expect(await loadSeedMain(["remove"], STAGING, io, async () => {}, SIZES)).toBe(0);
    // `users: 0` covers the sellers (load accounts); their listings went with them.
    expect(lines.at(-1)).toMatch(/^load-seed: removed; left \{"users":0,/);
    expect(await loadListings()).toEqual({ n: 0, active: 0, sealed: 0 });
    expect(lines.join("\n")).not.toMatch(/@|\+44/);
  });
});

describe("[P5-14] load seed: remove takes load accounts' uploads and their files", () => {
  beforeAll(async () => {
    await ensureBucket();
  });

  /** A listing photo of `ownerUserId`, with all three of its stored files. */
  async function photo(ownerUserId: string, status: "issued" | "ready") {
    const ref = { id: newId(), shopId: null, purpose: "listing" as const };
    const file = "0123456789abcdef-640.webp";
    const keys = {
      incoming: incomingKeyOf(ref),
      variant: `${variantPrefixOf(ref)}${file}`,
      published: `${listingPublicPrefixOf(ref)}${file}`,
    };
    const done = status === "ready" ? new Date() : null;
    await db()
      .insert(uploads)
      .values({
        id: ref.id,
        ownerUserId,
        requestedBy: ownerUserId,
        purpose: "listing",
        contentType: "image/jpeg",
        size: 5,
        status,
        expiresAt: new Date(Date.now() + 600_000),
        etag: done ? "etag" : null,
        submittedAt: done,
        processedAt: done,
        variants: done ? [{ format: "webp", width: 640, height: 480, key: keys.variant }] : null,
      });
    const body = Buffer.from("photo");
    await privateStorage.put(keys.incoming, body, "image/jpeg");
    await privateStorage.put(keys.variant, body, "image/webp");
    await storage.put(keys.published, body, "image/webp");
    const files = async () => ({
      incoming: (await incomingStorage.head(keys.incoming)) !== null,
      variant: (await privateStorage.get(keys.variant)) !== null,
      published: (await storage.get(keys.published)) !== null,
    });
    return { id: ref.id, files };
  }
  const uploadIds = async (ids: string[]) =>
    (await db().select({ id: uploads.id }).from(uploads).where(inArray(uploads.id, ids))).map(
      (r) => r.id,
    );

  it("[P5-14] a photo on a load listing and a load customer's unfinished upload go, files first; a real seller's stay", async () => {
    await seed();
    const real = await makeUser();
    const listed = await photo(loadId("seller", 0), "ready");
    await db()
      .insert(listingPhotos)
      .values({ listingId: loadId("listing", 0), uploadId: listed.id, position: 0 });
    const open = await photo(loadId("customer", 1), "issued");
    const kept = await photo(real.id, "ready");

    const lines: string[] = [];
    const io = { log: (l: string) => lines.push(l), error: (l: string) => lines.push(l) };
    expect(await loadSeedMain(["remove"], STAGING, io, async () => {}, SIZES)).toBe(0);
    expect(lines[0]).toMatch(/"uploads":2\}/);
    expect(lines.at(-1)).toMatch(/^load-seed: removed; left \{"users":0,.*incoming\/.*C-127/);

    const all = { incoming: true, variant: true, published: true };
    const none = { incoming: false, variant: false, published: false };
    expect(await uploadIds([listed.id, open.id, kept.id])).toEqual([kept.id]);
    expect(await listed.files()).toEqual(none);
    expect(await open.files()).toEqual(none);
    expect(await kept.files()).toEqual(all);
    await db().delete(uploads).where(eq(uploads.id, kept.id));
  });

  it("[P5-14] storage failing stops remove before any row goes; the next run finishes it", async () => {
    await seed();
    const listed = await photo(loadId("seller", 0), "ready");
    const down = vi.spyOn(privateStorage, "deletePrefix").mockRejectedValueOnce(new Error("down"));
    try {
      await expect(remove()).rejects.toThrow("down");
    } finally {
      down.mockRestore();
    }
    expect(await uploadIds([listed.id])).toEqual([listed.id]);
    expect((await loadListings()).n).toBe(7);
    expect((await remove()).left.users).toBe(0);
    expect(await uploadIds([listed.id])).toEqual([]);
  });
});

describe("[P4-10] load seed: what remove must not miss (step F security review)", () => {
  const io = () => {
    const lines: string[] = [];
    return {
      lines,
      io: { log: (l: string) => lines.push(l), error: (l: string) => lines.push(l) },
    };
  };

  it("[P4-10] a load listing left after remove (its seller not a load account) is counted and the CLI exits 1", async () => {
    await seed();
    const keeper = await makeUser();
    // Planted as the owner: a copy of a load listing under a load listing id whose seller isn't a load account, so
    // no cascade removes it.
    await db().execute(sql`
      INSERT INTO listings
      SELECT (jsonb_populate_record(NULL::listings, to_jsonb(l) || jsonb_build_object(
                'id', ${loadId("listing", 999)}::text, 'seller_id', ${keeper.id}::text))).*
        FROM listings l WHERE l.id = ${loadId("listing", 0)}::uuid`);
    const out = io();
    expect(await loadSeedMain(["remove"], STAGING, out.io, async () => {}, SIZES)).toBe(1);
    const last = out.lines.at(-1) ?? "";
    expect(last).toMatch(/^load-seed: NOT all removed; left \{"users":0,/);
    expect(last).toContain('market {"sellers":0,"listings":1}');
  });

  it("[P4-10] an open moderation item on a load listing fails remove (exit 1, a clear line)", async () => {
    await seed();
    await db()
      .insert(moderationItems)
      .values({
        kind: "listing",
        targetId: loadId("listing", 2),
        subjectUserId: loadId("seller", 0),
        source: "report",
        slaDueAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      });
    expect((await remove()).moderationOpen).toBe(1);
    await db().execute(
      sql`DELETE FROM moderation_items WHERE target_id::text LIKE ${loadListingIdLike}`,
    );
    await seed();
    await db()
      .insert(moderationItems)
      .values({
        kind: "listing",
        targetId: loadId("listing", 2),
        source: "report",
        slaDueAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      });
    const out = io();
    expect(await loadSeedMain(["remove"], STAGING, out.io, async () => {}, SIZES)).toBe(1);
    const last = out.lines.at(-1) ?? "";
    expect(last).toMatch(/^load-seed: NOT all removed; /);
    expect(last).toContain("1 open moderation item(s) still name a load listing");
    // The listings themselves went; only the queue entry is left.
    expect(await loadListings()).toEqual({ n: 0, active: 0, sealed: 0 });
  });

  it("[P4-10] a load customer's game session goes with them on remove (cascade as the owner, KI-255)", async () => {
    await seed();
    await db()
      .insert(gameSessions)
      .values({
        userId: loadId("customer", 0),
        shopId: null,
        membershipId: null,
        ukDay: "2000-01-01",
        weekStart: "2000-01-01",
        eligible: false,
      });
    const count = () =>
      one<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM game_sessions WHERE user_id::text LIKE ${LOAD_CUSTOMER_ID_LIKE}`,
      );
    expect(await count()).toEqual({ n: 1 });
    const removal = await remove();
    expect(removal.left.users).toBe(0);
    expect(removal.moderationOpen).toBe(0);
    expect(await count()).toEqual({ n: 0 });
  });
});
