import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { newId } from "@/lib/id";
import { listingInput } from "@/lib/marketplace/listing";
import { listingPublicPrefixOf, variantPrefixOf } from "@/lib/uploads";
import { REVIEW_ACCESS_MAX_MS } from "@/server/auth/review-access";
import {
  REVIEW_LISTING_IDS,
  REVIEW_SELLER_ID,
  REVIEW_SHOP_ID,
  REVIEW_USER_ID,
} from "@/server/auth/review-account";
import { mintAdminScope, mintCustomerScope, systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { featureFlags, listings } from "@/server/db/schema";
import { storage } from "@/server/integrations/storage";
import { healthTick, monitorKey } from "@/server/jobs/health-monitor";
import { sweepUploads } from "@/server/jobs/images-job";
import { transaction, withScope } from "@/server/repos/_base";
import { listingPhotoStates } from "@/server/repos/uploads";
import { openField, parseKeyring, sealField } from "@/server/security/field-crypto";
import {
  fieldKeyring,
  listingPhoneContext,
  setFieldKeyringForTests,
} from "@/server/security/field-keys";
import { limiterRedis } from "@/server/security/rate-limit";
import { findIntegrityIssues } from "@/server/services/integrity-checks";
import { createListing } from "@/server/services/listings";
import { claimOffer } from "@/server/services/offer-claims";
import {
  BANNER_RETRY_MS,
  cleanReviewContent,
  refreshReviewContent,
} from "@/server/services/review-content";
import { ensureReviewAccount } from "@/server/testing/review";
import { makeAdmin, makeOffer, makeShop, makeUser } from "../fixtures/factories";
import { truncateAll } from "../support/db";
import { ensureBucket } from "../support/storage";

/** W7 part 3b (C-327, docs/plans/review-account.md A5, Q2), through the health tick and the worker's own pool. */
const MEMBERSHIP = "e7e1e400-0000-4000-8000-000000000005";
const tick = () =>
  healthTick({
    alerter: {
      raise: vi.fn(() => Promise.resolve("sent" as const)),
      flush: () => Promise.resolve(0),
    },
  });

let adminId = "";
async function setSwitch(enabled: boolean, ageMs = 0): Promise<void> {
  await db().delete(featureFlags).where(eq(featureFlags.key, "review_access"));
  await db()
    .insert(featureFlags)
    .values({
      key: "review_access",
      enabled,
      updatedAt: new Date(Date.now() - ageMs),
      updatedBy: adminId,
    });
}

const one = async (q: ReturnType<typeof sql>): Promise<Record<string, unknown>> =>
  [...(await db().execute(q))][0] ?? {};
const count = async (q: ReturnType<typeof sql>) => Number((await one(q))["n"]);

/** Everything the refresh writes, as text: equal before and after = nothing written. */
const content = async () =>
  one(sql`SELECT
    (SELECT json_agg(o ORDER BY o.id)::text FROM offers o WHERE shop_id = ${REVIEW_SHOP_ID}) AS offers,
    (SELECT json_agg(l ORDER BY l.id)::text FROM ledger_entries l WHERE membership_id = ${MEMBERSHIP}) AS ledger,
    (SELECT json_agg(r ORDER BY r.id)::text FROM rewards r WHERE membership_id = ${MEMBERSHIP}) AS rewards,
    (SELECT json_agg(m)::text FROM memberships m WHERE id = ${MEMBERSHIP}) AS membership,
    (SELECT json_agg(u ORDER BY u.id)::text FROM uploads u WHERE shop_id = ${REVIEW_SHOP_ID}) AS uploads,
    (SELECT json_agg(l ORDER BY l.id)::text FROM listings l WHERE seller_id = ${REVIEW_SELLER_ID}) AS listings`);

/**
 * A listing with one picture, held for its words when `terms` are given (the triggers open its queue item). `photo`
 * false: the picture is there, but the listing doesn't name it.
 */
async function makeListing(
  userId: string,
  terms: string | null = null,
  photo = true,
): Promise<string> {
  const [listing, upload] = [newId(), newId()];
  await db().execute(sql`INSERT INTO marketplace_sellers (user_id, seller_code)
    VALUES (${userId}, ${newId().replaceAll("-", "").slice(-12)}) ON CONFLICT DO NOTHING`);
  await db()
    .execute(sql`INSERT INTO uploads (id, owner_user_id, purpose, content_type, size, status, expires_at, etag,
      submitted_at, processed_at, attached_at, variants)
    VALUES (${upload}, ${userId}, 'listing', 'image/png', 10, 'ready', now(), 'e', now(), now(), now(), '[]')`);
  await db()
    .execute(sql`INSERT INTO listings (id, seller_id, status, title, description, price_pence, category,
      area_label, seller_type, expires_at, currency, held_terms)
    VALUES (${listing}, ${userId}, 'pending_review', 'Lamp', 'A lamp', 100, 'other', 'Testbury', 'private',
      now() + interval '30 days', 'GBP', string_to_array(${terms}::text, ','))`);
  if (photo)
    await db().execute(
      sql`INSERT INTO listing_photos (listing_id, upload_id, position) VALUES (${listing}, ${upload}, 0)`,
    );
  return listing;
}
/** What is left of one listing: its row, its picture (still kept) and its queue item's source and state. */
const evidence = (listing: string) =>
  one(sql`SELECT
    (SELECT status::text FROM listings WHERE id = ${listing}) AS listing,
    (SELECT count(*)::int FROM listing_photos p JOIN uploads u ON u.id = p.upload_id
      WHERE p.listing_id = ${listing} AND u.released_at IS NULL) AS pictures,
    (SELECT source || ' ' || status FROM moderation_items WHERE target_id = ${listing}) AS item`);

/** One of everything the clean-up covers, for one customer: `offerId` claimed and saved, `sellerId` blocked and revealed. */
async function leaveThings(
  userId: string,
  membershipId: string,
  shopId: string,
  { offerId, sellerId }: { offerId: string; sellerId: string },
) {
  const scope = mintCustomerScope({ userId });
  await transaction(scope, (tx) => claimOffer(scope, offerId, tx));
  await db().execute(
    sql`INSERT INTO saved_offers (user_id, offer_id) VALUES (${userId}, ${offerId})`,
  );
  await db().execute(
    sql`INSERT INTO user_blocks (blocker_id, blocked_id) VALUES (${userId}, ${sellerId})`,
  );
  await db()
    .execute(sql`INSERT INTO listing_reveals (id, listing_id, viewer_id, seller_id, reveal_day)
    VALUES (${newId()}, ${newId()}, ${userId}, ${sellerId}, current_date)`);
  const session = newId();
  await db().execute(sql`INSERT INTO sessions (id, user_id, token, expires_at)
    VALUES (${session}, ${userId}, ${newId()}, now() + interval '1 hour')`);
  await db()
    .execute(sql`INSERT INTO push_subscriptions (id, user_id, session_id, endpoint, p256dh, auth)
    VALUES (${newId()}, ${userId}, ${session}, ${`https://push.example/${newId()}`}, ${"k".repeat(87)}, ${"a".repeat(22)})`);
  await db()
    .execute(sql`INSERT INTO feedback (id, shop_id, membership_id, stars, note, idempotency_key)
    VALUES (${newId()}, ${shopId}, ${membershipId}, 4, 'Nice', ${newId()})`);
  await db()
    .execute(sql`INSERT INTO point_requests (id, membership_id, user_id, shop_id, idempotency_key)
    VALUES (${newId()}, ${membershipId}, ${userId}, ${shopId}, ${newId()})`);
  await makeListing(userId, null, false);
}
const left = (userId: string, membershipId: string) =>
  one(sql`SELECT
    (SELECT count(*)::int FROM push_subscriptions WHERE user_id = ${userId}) AS push,
    (SELECT count(*)::int FROM feedback WHERE membership_id = ${membershipId}) AS feedback,
    (SELECT count(*)::int FROM point_requests WHERE user_id = ${userId}) AS requests,
    (SELECT count(*)::int FROM offer_claims WHERE membership_id = ${membershipId}) AS claims,
    (SELECT count(*)::int FROM redemption_codes WHERE membership_id = ${membershipId}) AS codes,
    (SELECT count(*)::int FROM saved_offers WHERE user_id = ${userId}) AS saved,
    (SELECT count(*)::int FROM user_blocks WHERE blocker_id = ${userId}) AS blocks,
    (SELECT count(*)::int FROM listing_reveals WHERE viewer_id = ${userId}) AS reveals,
    (SELECT count(*)::int FROM listings WHERE seller_id = ${userId}) AS listings,
    (SELECT count(*)::int FROM moderation_items WHERE subject_user_id = ${userId}) AS items,
    (SELECT count(*)::int FROM uploads WHERE owner_user_id = ${userId} AND released_at IS NULL) AS pictures`);
const KINDS =
  "push feedback requests claims codes saved blocks reveals listings items pictures".split(" ");
const ALL = Object.fromEntries(KINDS.map((k) => [k, 1]));
const NONE = Object.fromEntries(KINDS.map((k) => [k, 0]));

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_URL_MIGRATIONS ?? "");
  await ensureReviewAccount();
  adminId = (await makeUser()).id;
});

describe("[P5-13] W7 part 3b: the review account's content", () => {
  it("refreshes offers, history and listings while on; again changes nothing", async () => {
    await setSwitch(true);
    await db().execute(
      sql`UPDATE listings SET expires_at = now() + interval '1 day' WHERE seller_id = ${REVIEW_SELLER_ID}`,
    );
    await tick();
    expect(
      await one(sql`SELECT
        (SELECT count(*)::int FROM offers WHERE shop_id = ${REVIEW_SHOP_ID} AND kind = 'shop' AND status = 'live') AS offers,
        (SELECT count(*)::int FROM offers WHERE shop_id = ${REVIEW_SHOP_ID} AND kind = 'daily_drop'
           AND now() BETWEEN starts_at AND ends_at) AS drop_today,
        (SELECT count(*)::int FROM rewards WHERE membership_id = ${MEMBERSHIP}) AS rewards,
        (SELECT count(*)::int FROM listings WHERE seller_id = ${REVIEW_SELLER_ID}
           AND expires_at > now() + interval '29 days') AS listings`),
    ).toEqual({ offers: 2, drop_today: 1, rewards: 1, listings: 3 });
    expect(
      await one(sql`SELECT m.progress_gold, m.purchase_count, m.ingots_completed,
        (SELECT sum(points)::int FROM ledger_entries WHERE membership_id = m.id) AS ledger
        FROM memberships m WHERE id = ${MEMBERSHIP}`),
    ).toEqual({ progress_gold: 600, purchase_count: 6, ingots_completed: 0, ledger: 600 });
    const before = await content();
    await tick();
    expect(await content()).toEqual(before);
  });

  it("fills an ingot from the visits alone, so the card still matches the ledger", async () => {
    await setSwitch(true);
    // Four visits before the six-week window: the refresh's six then complete the ingot.
    await db()
      .execute(sql`INSERT INTO ledger_entries (id, membership_id, shop_id, type, points, idempotency_key, created_at)
      SELECT gen_random_uuid(), ${MEMBERSHIP}, ${REVIEW_SHOP_ID}, 'earn', 100, 'review-old:' || g, now() - interval '90 days'
        FROM generate_series(1, 4) g`);
    await db().execute(
      sql`UPDATE memberships SET progress_gold = 400, purchase_count = 4 WHERE id = ${MEMBERSHIP}`,
    );
    await tick();
    expect(
      await one(sql`SELECT m.progress_gold, m.ingots_completed, m.milestones_reached::text AS reached,
        (SELECT sum(points)::int FROM ledger_entries WHERE membership_id = m.id) AS ledger,
        (SELECT string_agg(kind::text, ',' ORDER BY kind) FROM rewards WHERE membership_id = m.id) AS rewards
        FROM memberships m WHERE id = ${MEMBERSHIP}`),
    ).toEqual({
      progress_gold: 0,
      ingots_completed: 1,
      reached: "{}",
      ledger: 1000,
      rewards: "main,milestone",
    });
  });

  it("makes the sample listings again when the retention job has deleted them", async () => {
    await setSwitch(true);
    await db().execute(sql`DELETE FROM listings WHERE seller_id = ${REVIEW_SELLER_ID}`);
    await tick();
    expect(
      await count(sql`SELECT count(*) AS n FROM listings WHERE seller_id = ${REVIEW_SELLER_ID}`),
    ).toBe(3);
  });

  const NUMBER = "+447700900123";
  const stored = () =>
    db()
      .select({
        id: listings.id,
        enc: listings.contactPhoneEnc,
        keyId: listings.contactPhoneKeyId,
      })
      .from(listings)
      .orderBy(listings.id);
  /** What each listing's number opens to, with the keys the process holds now. */
  const numbers = async () =>
    Object.fromEntries(
      (await stored()).map((r) => [
        r.id,
        r.enc && r.keyId
          ? openField(
              fieldKeyring(),
              { ciphertext: r.enc, keyId: r.keyId },
              listingPhoneContext(r.id),
            )
          : null,
      ]),
    );
  const SAMPLES = Object.fromEntries(REVIEW_LISTING_IDS.map((id) => [id, NUMBER]));

  it("[P5-13] seals the fictional number on the three sample listings only, each for its own row", async () => {
    await setSwitch(true);
    const real = await makeListing((await makeUser()).id);
    const reviewers = await makeListing(REVIEW_USER_ID);
    await tick();
    expect(await numbers()).toEqual({ ...SAMPLES, [real]: null, [reviewers]: null });
    expect(new Set((await stored()).flatMap((r) => r.enc ?? [])).size).toBe(3);
  });

  it("[P5-13] a listing made again, one under a retired key and one that doesn't open get the number; a readable one stays", async () => {
    await setSwitch(true);
    await tick();
    const [again = "", retired = "", broken = ""] = REVIEW_LISTING_IDS;
    const old = parseKeyring({ key: Buffer.alloc(32, 7).toString("base64") });
    const under = (ring: typeof old, context: string) => {
      const { ciphertext, keyId } = sealField(ring, NUMBER, listingPhoneContext(context));
      return { contactPhoneEnc: ciphertext, contactPhoneKeyId: keyId };
    };
    await db().delete(listings).where(eq(listings.id, again));
    await db().update(listings).set(under(old, retired)).where(eq(listings.id, retired));
    // Another row's value: right key, wrong listing.
    await db().update(listings).set(under(fieldKeyring(), retired)).where(eq(listings.id, broken));
    await tick();
    expect(await numbers()).toEqual(SAMPLES);

    // Mid-rotation: the value still opens with the old key, so it is the rotation job's to rewrite, not the tick's.
    const before = await stored();
    setFieldKeyringForTests(
      parseKeyring({
        key: Buffer.alloc(32, 8).toString("base64"),
        old: process.env.DATA_ENCRYPTION_KEY,
      }),
    );
    try {
      await tick();
      expect(await stored()).toEqual(before);
    } finally {
      setFieldKeyringForTests(undefined);
    }
  });

  it("[P5-13] a sample listing a moderator removed gets no number back", async () => {
    await setSwitch(true);
    const [removed = ""] = REVIEW_LISTING_IDS;
    await db()
      .update(listings)
      .set({ status: "removed", endedAt: new Date() })
      .where(eq(listings.id, removed));
    await tick();
    expect(await numbers()).toEqual({ ...SAMPLES, [removed]: null });
  });

  it("writes nothing while off", async () => {
    await setSwitch(false);
    const before = await content();
    await tick();
    expect(await content()).toEqual(before);
    expect(
      await count(sql`SELECT count(*) AS n FROM offers WHERE shop_id = ${REVIEW_SHOP_ID}`),
    ).toBe(0);
  });

  it.each([
    ["off", () => setSwitch(false)],
    ["run out", () => setSwitch(true, REVIEW_ACCESS_MAX_MS + 1_000)],
  ])("deletes only what the review account left when the switch is %s", async (_name, close) => {
    await setSwitch(true);
    await tick();
    const [shop, other] = [await makeShop(), await makeUser()];
    const otherMembership = newId();
    await db().execute(
      sql`INSERT INTO memberships (id, user_id, shop_id) VALUES (${otherMembership}, ${other.id}, ${shop.id})`,
    );
    const offer = await one(
      sql`SELECT id FROM offers WHERE shop_id = ${REVIEW_SHOP_ID} AND kind = 'shop' LIMIT 1`,
    );
    await leaveThings(REVIEW_USER_ID, MEMBERSHIP, REVIEW_SHOP_ID, {
      offerId: String(offer["id"]),
      sellerId: REVIEW_SELLER_ID,
    });
    await leaveThings(other.id, otherMembership, shop.id, {
      offerId: await makeOffer(shop.id),
      sellerId: (await makeUser()).id,
    });
    const kept = await content();
    await tick();
    expect(await left(REVIEW_USER_ID, MEMBERSHIP)).toEqual(ALL);
    await close();
    await tick();
    expect(await left(REVIEW_USER_ID, MEMBERSHIP)).toEqual(NONE);
    expect(await left(other.id, otherMembership)).toEqual(ALL);
    expect(await content()).toEqual(kept);
  });

  async function makeModerator() {
    const { id } = await makeUser();
    await makeAdmin(id, "moderator");
    const moderator = mintAdminScope({ userId: id, role: "moderator" });
    const decide = async (listing: string, action: "approve" | "remove") => {
      const [r] = await withScope(moderator, (q) =>
        q.execute<{ outcome: string }>(sql`SELECT d.outcome FROM moderation_items i,
          moderation_decide(i.id, ${action}, 'Checked by a moderator', i.version, ${newId()}::uuid) d
          WHERE i.target_id = ${listing} AND i.status = 'open'`),
      );
      expect(r?.outcome).toBe("ok");
    };
    return { moderator, decide };
  }

  it("[P5-13] keeps a first listing with a photo until it is decided, then the next run takes it", async () => {
    const { decide } = await makeModerator();
    await setSwitch(true);
    const plain = await makeListing(REVIEW_USER_ID, null, false);
    const [approved, removed, ended] = [
      await makeListing(REVIEW_USER_ID),
      await makeListing(REVIEW_USER_ID),
      await makeListing(REVIEW_USER_ID),
    ];
    // Deleting it in the app only ends it: the photo is still there to judge.
    await db().execute(
      sql`UPDATE listings SET status = 'ended', ended_at = now(), version = version + 1 WHERE id = ${ended}`,
    );
    await setSwitch(false);
    await tick();
    await tick();
    const gone = { listing: null, pictures: 0, item: null };
    const kept = { listing: "pending_review", pictures: 1, item: "new_seller open" };
    expect(await evidence(plain)).toEqual(gone);
    expect(await evidence(approved)).toEqual(kept);
    expect(await evidence(removed)).toEqual(kept);
    expect(await evidence(ended)).toEqual({ ...kept, listing: "ended" });

    // Decided after the switch is off.
    await decide(approved, "approve");
    await decide(ended, "approve");
    await decide(removed, "remove");
    await tick();
    expect(await evidence(approved)).toEqual({ ...gone, item: "new_seller decided" });
    expect(await evidence(ended)).toEqual({ ...gone, item: "new_seller decided" });
    expect(await evidence(removed)).toEqual({
      listing: "removed",
      pictures: 1,
      item: "new_seller decided",
    });
  });

  it("[P5-13] a photo that reaches the Market without a first-listing hold opens an item; an old one doesn't again", async () => {
    const { decide } = await makeModerator();
    await setSwitch(true);
    /** As the app saves photos: the rows replaced, each new upload attached beside its row. */
    const setPhotos = async (userId: string, listing: string, photos: readonly string[]) => {
      const scope = mintCustomerScope({ userId });
      await transaction(scope, async (tx) => {
        await tx.execute(sql`DELETE FROM listing_photos WHERE listing_id = ${listing}`);
        for (const [position, id] of photos.entries()) {
          await tx.execute(
            sql`INSERT INTO listing_photos (listing_id, upload_id, position) VALUES (${listing}, ${id}, ${position})`,
          );
          await tx.execute(
            sql`UPDATE uploads SET attached_at = now() WHERE id = ${id} AND attached_at IS NULL`,
          );
        }
      });
    };
    const fresh = async (userId: string) => {
      const id = newId();
      await db()
        .execute(sql`INSERT INTO uploads (id, owner_user_id, purpose, content_type, size, status, expires_at, etag,
          submitted_at, processed_at, variants)
        VALUES (${id}, ${userId}, 'listing', 'image/png', 10, 'ready', now(), 'e', now(), now(), '[]')`);
      return id;
    };
    const items = (listing: string) =>
      one(sql`SELECT string_agg(source || ' ' || status, ',' ORDER BY opened_at) AS items
        FROM moderation_items WHERE target_id = ${listing}`);
    const live = async (userId: string) => {
      const listing = await makeListing(userId, null, false);
      await decide(listing, "approve");
      return listing;
    };

    const listing = await live(REVIEW_USER_ID);
    const first = await fresh(REVIEW_USER_ID);
    await setPhotos(REVIEW_USER_ID, listing, [first]);
    expect(await items(listing)).toEqual({ items: "new_seller decided,new_seller open" });
    await decide(listing, "approve");
    await setPhotos(REVIEW_USER_ID, listing, [first]);
    expect(await items(listing)).toEqual({ items: "new_seller decided,new_seller decided" });
    await setPhotos(REVIEW_USER_ID, listing, [first, await fresh(REVIEW_USER_ID)]);
    await setSwitch(false);
    await tick();
    expect(
      await count(sql`SELECT count(*) AS n FROM listing_photos p JOIN uploads u ON u.id = p.upload_id
        WHERE p.listing_id = ${listing} AND u.released_at IS NULL`),
    ).toBe(2);
    await decide(listing, "approve");
    await tick();
    expect(await count(sql`SELECT count(*) AS n FROM listings WHERE id = ${listing}`)).toBe(0);

    // Anyone else's approved listing takes a new photo as before.
    const other = (await makeUser()).id;
    const theirs = await live(other);
    await setPhotos(other, theirs, [await fresh(other)]);
    expect(await items(theirs)).toEqual({ items: "new_seller decided" });
  });

  it("keeps what a moderator still has to judge when the switch goes off, until it is decided", async () => {
    const { moderator, decide } = await makeModerator();
    await setSwitch(true);
    const word = await makeListing(REVIEW_USER_ID, "knife");
    const word2 = await makeListing(REVIEW_USER_ID, "knife");
    // Held as a new seller's first, then edited to hold a word: the item keeps its first source.
    const edited = await makeListing(REVIEW_USER_ID);
    await db().execute(
      sql`UPDATE listings SET held_terms = '{knife}', version = version + 1 WHERE id = ${edited}`,
    );
    const seen = await makeListing(REVIEW_USER_ID);
    await decide(seen, "approve");
    await db().execute(sql`DELETE FROM moderation_items WHERE target_id = ${seen}`);
    await withScope(moderator, (q) =>
      q.execute(
        sql`SELECT * FROM moderation_open_on_sight('listing', ${seen}::uuid, NULL, ${newId()}::uuid)`,
      ),
    );
    const ordinary = await makeListing(REVIEW_USER_ID, null, false);

    await setSwitch(false);
    await tick();
    const held = { listing: "pending_review", pictures: 1 };
    const gone = { listing: null, pictures: 0, item: null };
    expect(await evidence(word)).toEqual({ ...held, item: "keyword open" });
    expect(await evidence(edited)).toEqual({ ...held, item: "new_seller open" });
    expect(await evidence(seen)).toEqual({ listing: "active", pictures: 1, item: "on_sight open" });
    expect(await evidence(ordinary)).toEqual(gone);

    // Approved: harmless, so the next clean takes the listing. Removed: it stays the 30 days any removed listing does.
    await decide(word, "approve");
    await decide(word2, "remove");
    await tick();
    expect(await evidence(word)).toEqual({ ...gone, item: "keyword decided" });
    expect(await evidence(word2)).toEqual({
      listing: "removed",
      pictures: 1,
      item: "keyword decided",
    });
    expect(await evidence(edited)).toEqual({ ...held, item: "new_seller open" });
  });

  it("[P5-13] a kept listing runs out with the switch: no public copy, no place in the limit, still decided as usual", async () => {
    await ensureBucket();
    const { moderator, decide } = await makeModerator();
    const sys = systemScope("review test");
    await setSwitch(true);
    const [shown, approved, removed] = [
      await makeListing(REVIEW_USER_ID),
      await makeListing(REVIEW_USER_ID),
      await makeListing(REVIEW_USER_ID),
    ];
    // Live with its photo still to judge, as a fourth listing is (the owner role's update leaves the item open).
    await db().update(listings).set({ status: "active" }).where(eq(listings.id, shown));
    const photoOf = async (listing: string) =>
      String(
        (await one(sql`SELECT upload_id AS id FROM listing_photos WHERE listing_id = ${listing}`))[
          "id"
        ],
      );
    const photo = await photoOf(shown);
    const isPublic = async (upload: string) =>
      (await listingPhotoStates(sys, [upload])).map((s) => s.published);
    const copies = () => storage.list(listingPublicPrefixOf({ id: photo }));
    await storage.put(
      `${listingPublicPrefixOf({ id: photo })}a1-320.webp`,
      Buffer.from("x"),
      "image/webp",
    );
    const add = () =>
      createListing(
        mintCustomerScope({ userId: REVIEW_USER_ID }),
        listingInput.parse({
          title: "Desk",
          description: "A plain desk.",
          pricePence: 1_000,
          category: "other",
          area: "Testbury",
          sellerType: "private",
          phone: "07911 123456",
          photoIds: [],
          rulesAccepted: true,
        }),
      );
    await tick();
    await expect(add()).rejects.toMatchObject({ code: "LIMIT_REACHED" });
    expect(await isPublic(photo)).toEqual([true]);

    await setSwitch(false);
    await tick();
    expect(await isPublic(photo)).toEqual([false]);
    await sweepUploads(sys);
    expect(await copies()).toEqual([]);
    // Nothing to do for the next runs, and all still there for the moderator.
    const rows = () =>
      one(sql`SELECT json_agg(l ORDER BY l.id)::text AS rows, count(*)::int AS n FROM listings l
        WHERE seller_id = ${REVIEW_USER_ID}`);
    const before = await rows();
    expect(before["n"]).toBe(3);
    await tick();
    expect(await rows()).toEqual(before);
    const seen = await withScope(moderator, (q) =>
      q.execute(sql`SELECT p.upload_id AS id FROM listings l JOIN listing_photos p ON p.listing_id = l.id
        WHERE l.id = ${shown}`),
    );
    expect([...seen]).toEqual([{ id: photo }]);
    expect(await evidence(shown)).toEqual({
      listing: "active",
      pictures: 1,
      item: "new_seller open",
    });

    // The next review finds room for its own listing, and brings none of the old ones back.
    await setSwitch(true);
    await tick();
    await add();
    expect(await isPublic(photo)).toEqual([false]);

    await setSwitch(false);
    await tick();
    const held = await photoOf(approved);
    await decide(approved, "approve");
    expect(await evidence(approved)).toMatchObject({ listing: "active" });
    expect(await isPublic(held)).toEqual([false]);
    await decide(removed, "remove");
    const heldCopies = () => storage.list(listingPublicPrefixOf({ id: held }));
    await storage.put(
      `${listingPublicPrefixOf({ id: held })}a1-320.webp`,
      Buffer.from("x"),
      "image/webp",
    );
    await tick();
    const gone = { listing: null, pictures: 0, item: "new_seller decided" };
    expect(await evidence(approved)).toEqual(gone);
    expect(await evidence(removed)).toEqual({ ...gone, listing: "removed", pictures: 1 });
    expect(await rows()).toMatchObject({ n: 2 });
    // The deleted listing's photo leaves the public bucket with the next hourly run; its own files wait their day.
    await sweepUploads(sys, new Date(Date.now() + 60_000));
    expect(await heldCopies()).toEqual([]);
    expect(
      await one(
        sql`SELECT status, released_at IS NOT NULL AS released FROM uploads WHERE id = ${held}`,
      ),
    ).toEqual({ status: "ready", released: true });
  });

  it("[P5-13] a photo being saved while the switch goes off is kept for a moderator too", async () => {
    await setSwitch(true);
    const listing = await makeListing(REVIEW_USER_ID, null, false);
    const upload = newId();
    await db()
      .execute(sql`INSERT INTO uploads (id, owner_user_id, purpose, content_type, size, status, expires_at, etag,
        submitted_at, processed_at, variants)
      VALUES (${upload}, ${REVIEW_USER_ID}, 'listing', 'image/png', 10, 'ready', now(), 'e', now(), now(), '[]')`);
    await setSwitch(false);
    // As an edit saves it: the listing's row first, then its photo; the clean-up starts before the commit.
    let cleaning: Promise<number> | undefined;
    await transaction(mintCustomerScope({ userId: REVIEW_USER_ID }), async (tx) => {
      await tx.execute(sql`UPDATE listings SET version = version + 1 WHERE id = ${listing}`);
      await tx.execute(
        sql`INSERT INTO listing_photos (listing_id, upload_id, position) VALUES (${listing}, ${upload}, 0)`,
      );
      await tx.execute(sql`UPDATE uploads SET attached_at = now() WHERE id = ${upload}`);
      cleaning = cleanReviewContent(systemScope("review test"));
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    await cleaning;
    await tick();
    expect(await evidence(listing)).toEqual({
      listing: "pending_review",
      pictures: 1,
      item: "new_seller open",
    });
  });

  it("keeps all the account's listings while a moderator looks at the seller", async () => {
    const listing = await makeListing(REVIEW_USER_ID, null, false);
    await db()
      .execute(sql`INSERT INTO moderation_items (id, kind, target_id, subject_user_id, source, sla_due_at)
      VALUES (${newId()}, 'seller', ${REVIEW_USER_ID}, ${REVIEW_USER_ID}, 'on_sight', now() + interval '2 days')`);
    await tick();
    expect(await evidence(listing)).toMatchObject({ listing: "pending_review" });
    expect(await count(sql`SELECT count(*) AS n FROM moderation_items WHERE kind = 'seller'`)).toBe(
      1,
    );
  });

  it("the clean-up's role can't delete another customer's request, whoever is calling", async () => {
    const [shop, other] = [await makeShop(), await makeUser()];
    const membership = newId();
    await db().execute(
      sql`INSERT INTO memberships (id, user_id, shop_id) VALUES (${membership}, ${other.id}, ${shop.id})`,
    );
    await leaveThings(other.id, membership, shop.id, {
      offerId: await makeOffer(shop.id),
      sellerId: (await makeUser()).id,
    });
    const [seen, deleted] = await db().transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.user_id', ${other.id}, true)`);
      await tx.execute(sql`SET LOCAL ROLE moz_deletion_start`);
      return [
        [...(await tx.execute(sql`SELECT user_id FROM point_requests`))],
        [...(await tx.execute(sql`DELETE FROM point_requests RETURNING user_id`))],
      ];
    });
    expect(seen).toEqual([{ user_id: other.id }]);
    expect(deleted).toEqual([]);
    // Part 4a's four: the role may delete from the tables, its policies show it none of another customer's rows.
    for (const table of ["offer_claims", "saved_offers", "user_blocks", "listing_reveals"]) {
      const gone = await db().transaction(async (tx) => {
        await tx.execute(sql`SELECT set_config('app.user_id', ${other.id}, true)`);
        await tx.execute(sql`SET LOCAL ROLE moz_deletion_start`);
        return tx.execute(sql`DELETE FROM ${sql.identifier(table)} RETURNING 1 AS n`);
      });
      expect([...gone], table).toEqual([]);
    }
    expect(await left(other.id, membership)).toEqual(ALL);
  });

  it("the nightly check finds nothing wrong with the account's ledger, card or rewards", async () => {
    await setSwitch(true);
    await tick();
    const { found, checkedMemberships } = await findIntegrityIssues(systemScope("review test"));
    expect(checkedMemberships).toBe(1);
    expect([...found].filter(([, issues]) => issues.length > 0)).toEqual([]);
  });

  it("a banner that fails is tried again later, over the same files, and never holds up the liveness key", async () => {
    await setSwitch(true);
    await limiterRedis().del(monitorKey());
    const alive: unknown[] = [];
    const keys: string[] = [];
    let failing = true;
    const put = vi.spyOn(storage, "put").mockImplementation(async (key) => {
      alive.push(await limiterRedis().get(monitorKey()));
      keys.push(key);
      if (failing && keys.length % 2 === 0) throw new Error("storage down");
    });
    try {
      await tick();
      expect(alive.length).toBe(2);
      expect(alive).not.toContain(null);
      await tick();
      expect(keys).toHaveLength(2);
      const later = (tries: number) =>
        refreshReviewContent(
          systemScope("review test"),
          Date.now() + tries * BANNER_RETRY_MS + 5_000,
        );
      await later(1);
      expect(keys.slice(2)).toEqual(keys.slice(0, 2));
      failing = false;
      await later(2);
      const banner = await one(sql`SELECT id FROM uploads WHERE shop_id = ${REVIEW_SHOP_ID}`);
      const prefix = variantPrefixOf({
        id: String(banner["id"]),
        purpose: "offer_banner",
        shopId: REVIEW_SHOP_ID,
      });
      expect(keys.filter((k) => !k.startsWith(prefix))).toEqual([]);
      // Released and swept: the next banner is a new row with files of its own.
      await db().execute(
        sql`UPDATE offers SET status = 'ended', ended_at = now() WHERE shop_id = ${REVIEW_SHOP_ID}`,
      );
      await db().execute(
        sql`UPDATE uploads SET released_at = now() WHERE shop_id = ${REVIEW_SHOP_ID}`,
      );
      await later(2);
      expect(
        await count(sql`SELECT count(*) AS n FROM uploads WHERE shop_id = ${REVIEW_SHOP_ID}`),
      ).toBe(2);
    } finally {
      put.mockRestore();
    }
    // Four real banner renders, each in a process of its own: over the usual 15 s on a loaded machine.
  }, 60_000);
});
