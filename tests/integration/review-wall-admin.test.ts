import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { weeklyEmailWeek } from "@/lib/weekly-owner-email";
import {
  REVIEW_SELLER_ID,
  REVIEW_SHOP_ID,
  REVIEW_USER_ID,
  REVIEW_USER_IDS,
} from "@/server/auth/review-account";
import { type AdminScope, mintAdminScope, mintShopScope, systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { transaction } from "@/server/repos/_base";
import { searchAdminCustomers } from "@/server/repos/admin-customers";
import { readOverviewAggregates } from "@/server/repos/admin-overview";
import { readAdminCustomerDetail } from "@/server/services/admin-customers";
import { sendBroadcast } from "@/server/services/broadcast-send";
import { readQueueCounts, readQueuePage } from "@/server/services/moderation-queue";
import { runMonthlyRecap } from "@/server/services/monthly-recap-job";
import { runWeeklyOwnerEmail, weeklyOwnerKpis } from "@/server/services/weekly-owner-email-job";
import { ensureReviewAccount } from "@/server/testing/review";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeStaff,
  makeUser,
} from "../fixtures/factories";
import { truncateAll } from "../support/db";

/** W7 part 4b-4 (C-327, docs/plans/review-account.md A7): the admin lists, and every total, without the review rows. */
const SYSTEM = systemScope("review wall admin tests");
const WEEKLY_RUN = new Date("2026-10-26T09:30:00Z"); // a Monday: the week of 19 to 25 October
const RECAP_RUN = new Date("2026-11-01T09:00:00Z");
let admin: AdminScope;
let member = "";
let real: Awaited<ReturnType<typeof makeShop>>;
let shopOwner = "";

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_URL_MIGRATIONS ?? "");
  await ensureReviewAccount();
  const a = await makeUser();
  await makeAdmin(a.id, "owner");
  admin = mintAdminScope({ userId: a.id, role: "owner" });
  real = await makeShop();
  shopOwner = (await makeUser()).id;
  await makeStaff(real.id, shopOwner, "owner");
  member = (await makeUser()).id;
  await makeCustomerProfile(member);
  await makeMembership(member, real.id);
});

/** A visit now, in the recap's month and in the weekly mail's week, on every card of these people. */
const visits = (people: readonly string[]) =>
  db().execute(sql`INSERT INTO ledger_entries
      (id, membership_id, shop_id, type, points, idempotency_key, created_at)
    SELECT gen_random_uuid(), m.id, m.shop_id, 'earn', 100, gen_random_uuid()::text, t.at
      FROM memberships m, (VALUES (now()), ('2026-10-20T12:00:00Z'::timestamptz)) AS t(at)
     WHERE m.user_id = ANY(${sql.param([...people])}::uuid[])`);

type Item = {
  subject: string | null;
  source: string;
  terms?: string;
  late?: boolean;
  target?: string;
};
async function openItem(i: Item): Promise<string> {
  const id = newId();
  await db().execute(sql`INSERT INTO moderation_items
      (id, kind, target_id, subject_user_id, source, matched_terms, opened_at, sla_due_at)
    VALUES (${id}, 'listing', ${i.target ?? newId()}, ${i.subject}, ${i.source}::moderation_source, ${i.terms ?? "{}"}::text[],
            now() - interval '3 days', now() + ${i.late ? "-1 hour" : "1 day"}::interval)`);
  return id;
}

/** The review customer's live listing with a photo (live: the queue's own trigger opens nothing for it). */
async function listingWithPhoto(): Promise<string> {
  const [listing, upload] = [newId(), newId()];
  await db().execute(sql`INSERT INTO marketplace_sellers (user_id, seller_code)
    VALUES (${REVIEW_USER_ID}, 'bbbbbbbbbbbb') ON CONFLICT DO NOTHING`);
  await db()
    .execute(sql`INSERT INTO uploads (id, owner_user_id, purpose, content_type, size, status, expires_at, etag,
      submitted_at, processed_at, attached_at, variants)
    VALUES (${upload}, ${REVIEW_USER_ID}, 'listing', 'image/png', 10, 'ready', now(), 'e', now(), now(), now(), '[]')`);
  await db()
    .execute(sql`INSERT INTO listings (id, seller_id, status, title, description, price_pence, category,
      area_label, seller_type, expires_at, currency)
    VALUES (${listing}, ${REVIEW_USER_ID}, 'active', 'Lamp', 'A lamp', 100, 'other', 'Testbury', 'private',
      now() + interval '30 days', 'GBP')`);
  await db().execute(
    sql`INSERT INTO listing_photos (listing_id, upload_id, position) VALUES (${listing}, ${upload}, 0)`,
  );
  return listing;
}

const overview = () => transaction(admin, (tx) => readOverviewAggregates(admin, tx));

describe("[P5-13] W7: the admin lists leave the review rows out", () => {
  it("[P5-13] W7: the customer lookup finds neither review user; the account page still opens by its link", async () => {
    await db().execute(
      sql`UPDATE users SET inactive_flagged_at = now() WHERE id = ANY(${sql.param([...REVIEW_USER_IDS, member])}::uuid[])`,
    );
    const find = (match: Parameters<typeof searchAdminCustomers>[2]["match"], inactive = false) =>
      transaction(admin, async (tx) =>
        (
          await searchAdminCustomers(admin, tx, {
            match,
            filters: { inactive },
            after: null,
            limit: 50,
          })
        ).map((c) => c.userId),
      );
    expect(await find({ kind: "none" }, true)).toEqual([member]);
    const rows = await db().execute<{ email: string; name: string }>(
      sql`SELECT email, name FROM users WHERE id = ANY(${sql.param([...REVIEW_USER_IDS])}::uuid[])`,
    );
    expect([...rows]).toHaveLength(2);
    for (const { email, name } of rows) {
      expect(await find({ kind: "email", email })).toEqual([]);
      expect(await find({ kind: "name", nameTerm: name })).toEqual([]);
    }
    // Blocking there is the emergency stop (A6).
    expect(await readAdminCustomerDetail(admin, REVIEW_USER_ID)).toMatchObject({
      userId: REVIEW_USER_ID,
    });
  });

  it("[P5-13] W7: the moderation queue and the Overview hide the same items, and only the harmless ones", async () => {
    const hidden = [
      await openItem({ subject: REVIEW_USER_ID, source: "new_seller", late: true }),
      await openItem({ subject: REVIEW_SELLER_ID, source: "report", late: true }),
    ];
    const shown = [
      await openItem({ subject: REVIEW_USER_ID, source: "keyword", terms: "{knife}", late: true }),
      await openItem({ subject: REVIEW_USER_ID, source: "new_seller", terms: "{knife}" }),
      await openItem({ subject: REVIEW_SELLER_ID, source: "on_sight" }),
      await openItem({ subject: null, source: "report", late: true }),
      await openItem({ subject: member, source: "report" }),
      await openItem({ subject: member, source: "new_seller" }),
      // No held word, but a photo only a person can judge.
      await openItem({
        subject: REVIEW_USER_ID,
        source: "new_seller",
        target: await listingWithPhoto(),
        late: true,
      }),
    ];
    const page = { kind: null, after: null };
    const open = await readQueuePage(admin, { ...page, status: "open", breached: false });
    expect(open.items.map((i) => i.id).sort()).toEqual([...shown].sort());
    const late = await readQueuePage(admin, { ...page, status: "open", breached: true });
    expect(late.items.map((i) => i.id).sort()).toEqual([shown[0], shown[3], shown[6]].sort());
    expect(await readQueueCounts(admin)).toEqual({ open: 7, breached: 3, appeals: 0 });
    expect(await overview()).toMatchObject({ moderationOpen: 7, moderationBreached: 3 });
    expect(hidden).toHaveLength(2);

    // A decision stays on record after the clean-up has taken the listing and its photo.
    await db().execute(
      sql`UPDATE moderation_items SET status = 'decided', decided_at = now() WHERE id = ${shown[6] ?? ""}`,
    );
    await db().execute(sql`DELETE FROM listings WHERE seller_id = ${REVIEW_USER_ID}`);
    const decided = await readQueuePage(admin, { ...page, status: "decided", breached: false });
    expect(decided.items.map((i) => i.id)).toEqual([shown[6]]);
  });
});

describe("[P5-13] W7: no total moves and no cross-shop send picks a review user", () => {
  async function dueBroadcast(): Promise<string> {
    const id = newId();
    await db().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx.execute(sql`INSERT INTO broadcasts (id, title, body, send_at, show_until, created_by)
        VALUES (${id}, 'Notice', 'Body', now() - interval '1 minute', now() + interval '2 days', ${admin.userId})`);
    });
    return id;
  }

  /** What each of the four says, through its own job or read. */
  async function figures() {
    const broadcastId = await dueBroadcast();
    const sent = await sendBroadcast(SYSTEM, broadcastId);
    const [reach] = await db().execute<{ shops: number; people: number }>(
      sql`SELECT shops_reached AS shops, recipients AS people FROM broadcasts WHERE id = ${broadcastId}`,
    );
    const recap = await runMonthlyRecap(SYSTEM, RECAP_RUN);
    const weekly = await runWeeklyOwnerEmail(SYSTEM, WEEKLY_RUN);
    const owner = mintShopScope({ userId: shopOwner, shopId: real.id, role: "owner" });
    const kpis = await weeklyOwnerKpis(owner, weeklyEmailWeek(WEEKLY_RUN));
    const out = { overview: await overview(), sent, reach, recap, weekly, kpis };
    await db().execute(sql`DELETE FROM monthly_recaps`);
    await db().execute(sql`DELETE FROM weekly_owner_emails`);
    return out;
  }

  /** As if somebody had got past every seal: cards, visits, a team, a listing and an item for a moderator. */
  async function reviewActivity(): Promise<void> {
    await visits([REVIEW_USER_ID]);
    await makeStaff(REVIEW_SHOP_ID, REVIEW_SELLER_ID, "owner");
    await openItem({ subject: REVIEW_USER_ID, source: "new_seller", late: true });
    await openItem({ subject: REVIEW_SELLER_ID, source: "report" });
  }

  it("[P5-13] W7: overview, recap, broadcast reach and weekly owner figures are the same with and without them", async () => {
    await visits([member]);
    const without = await figures();
    expect(without).toMatchObject({
      overview: { kpis: { shopsActive: 1, members: 1, visits7d: 1, gold7d: 100 } },
      sent: { status: "sent" },
      reach: { shops: 1, people: 1 },
      recap: { customers: 1, created: 1 },
      weekly: { due: true, shops: 1, queued: 1 },
      kpis: { visits: 1, gold: 100 },
    });
    await reviewActivity();
    expect(await figures()).toEqual(without);
  });

  it("[P5-13] W7: broadcasts, recaps and weekly mails are never addressed to a review user", async () => {
    await visits([member]);
    await reviewActivity();
    await sendBroadcast(SYSTEM, await dueBroadcast());
    await runMonthlyRecap(SYSTEM, RECAP_RUN);
    await runWeeklyOwnerEmail(SYSTEM, WEEKLY_RUN);
    const rows = await db().execute<{ kind: string; user_id: string }>(sql`
      SELECT 'notice' AS kind, user_id FROM notifications WHERE type = 'broadcast'
      UNION ALL SELECT 'recap', user_id FROM monthly_recaps
      UNION ALL SELECT 'weekly', user_id FROM weekly_owner_emails ORDER BY 1`);
    expect([...rows].map((r) => [r.kind, r.user_id])).toEqual([
      ["notice", shopOwner],
      ["recap", member],
      ["weekly", shopOwner],
    ]);
  });
});
