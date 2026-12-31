import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { newId } from "@/lib/id";
import { REVIEW_ACCESS_MAX_MS } from "@/server/auth/review-access";
import { REVIEW_SELLER_ID, REVIEW_SHOP_ID, REVIEW_USER_ID } from "@/server/auth/review-account";
import { testOwnerDb as db } from "@/server/db/client";
import { featureFlags } from "@/server/db/schema";
import { healthTick } from "@/server/jobs/health-monitor";
import { ensureReviewAccount } from "@/server/testing/review";
import { makeShop, makeUser } from "../fixtures/factories";
import { truncateAll } from "../support/db";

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

/** One of everything the clean-up covers, for one customer. */
async function leaveThings(userId: string, membershipId: string, shopId: string) {
  const [session, listing, upload] = [newId(), newId(), newId()];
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
  await db().execute(sql`INSERT INTO marketplace_sellers (user_id, seller_code)
    VALUES (${userId}, ${newId().replaceAll("-", "").slice(-12)}) ON CONFLICT DO NOTHING`);
  await db()
    .execute(sql`INSERT INTO uploads (id, owner_user_id, purpose, content_type, size, status, expires_at, etag,
      submitted_at, processed_at, attached_at, variants)
    VALUES (${upload}, ${userId}, 'listing', 'image/png', 10, 'ready', now(), 'e', now(), now(), now(), '[]')`);
  await db()
    .execute(sql`INSERT INTO listings (id, seller_id, status, title, description, price_pence, category,
      area_label, seller_type, expires_at, currency)
    VALUES (${listing}, ${userId}, 'pending_review', 'Lamp', 'A lamp', 100, 'other', 'Testbury', 'private',
      now() + interval '30 days', 'GBP')`);
  await db().execute(
    sql`INSERT INTO listing_photos (listing_id, upload_id, position) VALUES (${listing}, ${upload}, 0)`,
  );
}
const left = (userId: string, membershipId: string) =>
  one(sql`SELECT
    (SELECT count(*)::int FROM push_subscriptions WHERE user_id = ${userId}) AS push,
    (SELECT count(*)::int FROM feedback WHERE membership_id = ${membershipId}) AS feedback,
    (SELECT count(*)::int FROM point_requests WHERE user_id = ${userId}) AS requests,
    (SELECT count(*)::int FROM listings WHERE seller_id = ${userId}) AS listings,
    (SELECT count(*)::int FROM moderation_items WHERE subject_user_id = ${userId}) AS items,
    (SELECT count(*)::int FROM uploads WHERE owner_user_id = ${userId} AND released_at IS NULL) AS pictures`);
const ALL = { push: 1, feedback: 1, requests: 1, listings: 1, items: 1, pictures: 1 };
const NONE = { push: 0, feedback: 0, requests: 0, listings: 0, items: 0, pictures: 0 };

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
    await leaveThings(REVIEW_USER_ID, MEMBERSHIP, REVIEW_SHOP_ID);
    await leaveThings(other.id, otherMembership, shop.id);
    const kept = await content();
    await tick();
    expect(await left(REVIEW_USER_ID, MEMBERSHIP)).toMatchObject({ feedback: 1, listings: 1 });
    await close();
    await tick();
    expect(await left(REVIEW_USER_ID, MEMBERSHIP)).toEqual(NONE);
    expect(await left(other.id, otherMembership)).toEqual(ALL);
    expect(await content()).toEqual(kept);
  });
});
