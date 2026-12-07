import { and, eq, inArray, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { recapMonthOf } from "@/lib/recap";
import {
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  systemScope,
} from "@/server/authz/scope";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import {
  ledgerEntries,
  monthlyRecaps,
  notifications,
  outbox,
  rewards,
  shops,
} from "@/server/db/schema";
import { runCustomerEraseJob } from "@/server/jobs/erasure-job";
import { transaction, withScope } from "@/server/repos/_base";
import { readDsarData } from "@/server/repos/dsar";
import { insertRecaps } from "@/server/repos/recaps";
import { openCustomerDataRequest } from "@/server/services/data-requests";
import { runMonthlyRecap } from "@/server/services/monthly-recap-job";
import { setNotificationCategory } from "@/server/services/notification-preferences";
import { runRetention } from "@/server/services/retention-job";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeStaff,
  makeUser,
  setShopStatus,
} from "@/server/testing/factories";

/**
 * P3-12 step B: the monthly recap job against the real database and roles (PRODUCT §10; migration 0109; rules
 * src/lib/recap.ts). Each test runs the job for its own customers (`{ userIds }`) with an injected clock: the run on
 * 1 Nov 2026 09:00 UK covers October 2026, the month of the autumn clock change.
 */
const SYSTEM = systemScope("monthly recap tests");
const IP = "203.0.113.71";
const DAY = 86_400_000;
const daysAgo = (n: number): Date => new Date(Date.now() - n * DAY);

/** 1 Nov 2026 09:00 GMT: the run for October 2026 (1 Oct 00:00 BST = 30 Sep 23:00Z → 1 Nov 00:00 GMT). */
const RUN = new Date("2026-11-01T09:00:00Z");
const OCT = recapMonthOf("2026-10");
/** Instants inside October 2026 (UK). */
const IN_OCT = new Date("2026-10-12T12:00:00Z");

type LedgerType = (typeof ledgerEntries.$inferInsert)["type"];

async function customer(): Promise<string> {
  const u = await makeUser();
  await makeCustomerProfile(u.id);
  return u.id;
}

async function join(
  userId: string,
  shopId: string,
  over: { optIn?: boolean; muted?: boolean } = {},
) {
  const m = await makeMembership(userId, shopId, {
    marketingOptIn: over.optIn ?? true,
    muted: over.muted ?? false,
  });
  return m.id;
}

async function ledger(
  membershipId: string,
  shopId: string,
  rows: Array<{ type: LedgerType; points: number; at?: Date }>,
): Promise<void> {
  await db()
    .insert(ledgerEntries)
    .values(
      rows.map((r) => ({
        membershipId,
        shopId,
        type: r.type,
        points: r.points,
        idempotencyKey: `${newId()}:${r.type}`,
        createdAt: r.at ?? IN_OCT,
      })),
    );
}

/** `n` visits of `gold` each at the shop in October. */
const visits = (membershipId: string, shopId: string, n: number, gold = 10, at = IN_OCT) =>
  ledger(
    membershipId,
    shopId,
    Array.from({ length: n }, () => ({ type: "earn" as const, points: gold, at })),
  );

let ingot = 0;
async function unlock(
  membershipId: string,
  shopId: string,
  kind: "main" | "milestone",
  at = IN_OCT,
) {
  ingot += 1;
  await db()
    .insert(rewards)
    .values({
      membershipId,
      shopId,
      kind,
      label: "Free coffee",
      ingotNumber: ingot,
      milestonePercent: kind === "milestone" ? 50 : null,
      rewardsVersion: 1,
      unlockedAt: at,
      expiresAt: new Date("2099-01-01T00:00:00Z"),
    });
}

const run = (userIds: string[], now = RUN) => runMonthlyRecap(SYSTEM, now, { userIds });
const recapsOf = (userId: string) =>
  db().select().from(monthlyRecaps).where(eq(monthlyRecaps.userId, userId));
const pushesOf = (userId: string) =>
  db()
    .select()
    .from(notifications)
    .where(and(eq(notifications.userId, userId), eq(notifications.type, "monthly_recap")));
async function pushJobsFor(notificationIds: string[]): Promise<number> {
  if (notificationIds.length === 0) return 0;
  const rows = await db()
    .select({ id: outbox.id })
    .from(outbox)
    .where(
      and(
        eq(outbox.jobName, "push-system"),
        sql`${outbox.payload}->'data'->'notificationIds' ?| ${sql.param(notificationIds)}::text[]`,
      ),
    );
  return rows.length;
}

describe("[P3-12] monthly recap: numbers reconcile with the ledger", () => {
  it("visits, gold earned and ingots match the raw ledger and rewards, across shops, ignoring other months", async () => {
    const [a, b] = await Promise.all([
      makeShop({ name: "Brew & Bloom" }),
      makeShop({ name: "Corner Deli" }),
    ]);
    const users = await Promise.all([customer(), customer(), customer()]);
    for (const [i, userId] of users.entries()) {
      const ma = await join(userId, a.id);
      const mb = await join(userId, b.id);
      await visits(ma, a.id, 2 + i, 15);
      await visits(mb, b.id, 1, 40 + i);
      await ledger(ma, a.id, [
        { type: "bonus_streak", points: 25 },
        { type: "bonus_referral", points: 50 },
        { type: "reversal", points: -15 },
        // Not "earned": expiry, redeem and adjustment.
        { type: "expiry", points: -30 },
        { type: "redeem", points: 0 },
        { type: "adjustment", points: 99 },
        // Outside October: a day before and a day after.
        { type: "earn", points: 500, at: new Date(OCT.from.getTime() - DAY) },
        { type: "earn", points: 500, at: new Date(OCT.to.getTime() + DAY) },
      ]);
      await unlock(ma, a.id, "main");
      await unlock(ma, a.id, "milestone"); // not an ingot
      await unlock(mb, b.id, "main", new Date(OCT.to.getTime() + DAY)); // November
    }

    const out = await run(users);
    expect(out).toEqual({ customers: 3, created: 3, pushed: 3 });

    for (const userId of users) {
      // The reconciliation, computed straight from the ledger and rewards (not through the job's query).
      const [raw] = await db().execute<{ visits: number; gold: number; ingots: number }>(sql`
        SELECT
          (SELECT count(*)::int FROM ledger_entries l JOIN memberships m ON m.id = l.membership_id
            WHERE m.user_id = ${userId}::uuid AND l.type = 'earn'
              AND l.created_at >= ${OCT.from.toISOString()}::timestamptz AND l.created_at < ${OCT.to.toISOString()}::timestamptz) AS visits,
          (SELECT coalesce(sum(greatest(t.net, 0)), 0)::int FROM (
             SELECT sum(l.points) AS net FROM ledger_entries l JOIN memberships m ON m.id = l.membership_id
              WHERE m.user_id = ${userId}::uuid
                AND l.type IN ('earn', 'bonus_streak', 'bonus_referral', 'bonus_game', 'reversal')
                AND l.created_at >= ${OCT.from.toISOString()}::timestamptz AND l.created_at < ${OCT.to.toISOString()}::timestamptz
              GROUP BY l.shop_id) t) AS gold,
          (SELECT count(*)::int FROM rewards r JOIN memberships m ON m.id = r.membership_id
            WHERE m.user_id = ${userId}::uuid AND r.kind = 'main'
              AND r.unlocked_at >= ${OCT.from.toISOString()}::timestamptz AND r.unlocked_at < ${OCT.to.toISOString()}::timestamptz) AS ingots`);
      const [recap] = await recapsOf(userId);
      expect(recap).toMatchObject({
        month: "2026-10",
        visits: raw?.visits,
        gold: raw?.gold,
        ingots: raw?.ingots,
        favouriteShopId: a.id,
        favouriteShopName: "Brew & Bloom",
      });
    }
    // Spot check of one customer by hand: 2 + 1 visits; 30 + 25 + 50 − 15 = 90 at A, 40 at B; 1 ingot.
    expect(await recapsOf(users[0])).toEqual([
      expect.objectContaining({ visits: 3, gold: 130, ingots: 1 }),
    ]);
  });

  it("uses the UK month across the October clock change: 1 Oct 00:30 BST counts, 30 Sep 23:30 BST doesn't", async () => {
    const shop = await makeShop();
    const userId = await customer();
    const m = await join(userId, shop.id);
    await ledger(m, shop.id, [
      { type: "earn", points: 10, at: new Date("2026-09-30T23:30:00Z") }, // 1 Oct 00:30 BST: October
      { type: "earn", points: 20, at: new Date("2026-09-30T22:30:00Z") }, // 30 Sep 23:30 BST: September
      { type: "earn", points: 40, at: new Date("2026-10-31T23:59:59Z") }, // 31 Oct 23:59:59 GMT: October
      { type: "earn", points: 80, at: new Date("2026-11-01T00:00:00Z") }, // 1 Nov 00:00:00 GMT: November
    ]);
    await run([userId]);
    expect(await recapsOf(userId)).toEqual([
      expect.objectContaining({ month: "2026-10", visits: 2, gold: 50 }),
    ]);
  });

  it("a negative month at one shop (a reversal of September's award) counts as 0, not against another shop", async () => {
    const [a, b] = await Promise.all([makeShop(), makeShop()]);
    const userId = await customer();
    const ma = await join(userId, a.id);
    const mb = await join(userId, b.id);
    await visits(ma, a.id, 1, 10);
    await ledger(ma, a.id, [{ type: "reversal", points: -200 }]);
    await visits(mb, b.id, 1, 30);
    await run([userId]);
    expect(await recapsOf(userId)).toEqual([expect.objectContaining({ visits: 2, gold: 30 })]);
  });
});

describe("[P3-12] monthly recap: once, and only for customers with a visit", () => {
  it("is idempotent: a re-run adds no second recap and sends no second push", async () => {
    const shop = await makeShop();
    const userId = await customer();
    await visits(await join(userId, shop.id), shop.id, 2);

    expect(await run([userId])).toEqual({ customers: 1, created: 1, pushed: 1 });
    // A re-run (or the retry of a crashed one) finds nothing left to do.
    expect(await run([userId])).toEqual({ customers: 0, created: 0, pushed: 0 });
    // A run later in the month covers the same month: still nothing.
    expect(await run([userId], new Date("2026-11-20T09:00:00Z"))).toMatchObject({ created: 0 });

    expect(await recapsOf(userId)).toHaveLength(1);
    const pushes = await pushesOf(userId);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({
      shopId: shop.id,
      category: "marketing",
      payload: { shopId: shop.id, month: "2026-10" },
    });
    expect(await pushJobsFor(pushes.map((p) => p.id))).toBe(1);
  });

  it("no recap for a customer with 0 visits (only a bonus, an expiry or an unlock in the month)", async () => {
    const shop = await makeShop();
    const userId = await customer();
    const m = await join(userId, shop.id);
    await ledger(m, shop.id, [
      { type: "bonus_referral", points: 50 },
      { type: "expiry", points: -10 },
    ]);
    await unlock(m, shop.id, "main");
    const quiet = await customer();
    await join(quiet, shop.id);

    expect(await run([userId, quiet])).toEqual({ customers: 0, created: 0, pushed: 0 });
    expect(await recapsOf(userId)).toEqual([]);
    expect(await pushesOf(userId)).toEqual([]);
  });

  it("an erased customer gets no recap", async () => {
    const shop = await makeShop();
    const userId = await customer();
    await visits(await join(userId, shop.id), shop.id, 1);
    await db().execute(
      sql`UPDATE customer_profiles SET erased_at = now() WHERE user_id = ${userId}::uuid`,
    );
    expect(await run([userId])).toMatchObject({ created: 0 });
  });

  it("[P3-14] a blocked customer gets no recap and no push (P3-D close security L6)", async () => {
    const shop = await makeShop();
    const userId = await customer();
    await visits(await join(userId, shop.id), shop.id, 1);
    await db().execute(sql`UPDATE users SET blocked_at = now() WHERE id = ${userId}::uuid`);
    expect(await run([userId])).toMatchObject({ created: 0 });
    expect(await pushesOf(userId)).toEqual([]);
  });

  it("[P3-14] the insert re-checks erasure and blocks: a customer erased or blocked after the candidates read gets none (L9)", async () => {
    const shop = await makeShop();
    const [erased, blocked, kept] = [await customer(), await customer(), await customer()];
    await db().execute(
      sql`UPDATE customer_profiles SET erased_at = now() WHERE user_id = ${erased}::uuid`,
    );
    await db().execute(sql`UPDATE users SET blocked_at = now() WHERE id = ${blocked}::uuid`);
    const recap = (userId: string) => ({
      userId,
      month: OCT.month,
      visits: 1,
      gold: 10,
      ingots: 0,
      favouriteShopId: shop.id,
      favouriteShopName: "Shop",
    });
    const inserted = await transaction(SYSTEM, (tx) =>
      insertRecaps(SYSTEM, tx, [recap(erased), recap(blocked), recap(kept)]),
    );
    expect([...inserted]).toEqual([kept]);
    expect(await recapsOf(erased)).toEqual([]);
    expect(await recapsOf(blocked)).toEqual([]);
  });
});

describe("[P3-12] monthly recap: favourite shop", () => {
  it("a visit tie goes to the shop with more gold", async () => {
    const [a, b] = await Promise.all([
      makeShop({ name: "Aardvark Café" }),
      makeShop({ name: "Zest" }),
    ]);
    const userId = await customer();
    await visits(await join(userId, a.id), a.id, 2, 10);
    await visits(await join(userId, b.id), b.id, 2, 30);
    await run([userId]);
    expect(await recapsOf(userId)).toEqual([
      expect.objectContaining({ favouriteShopId: b.id, favouriteShopName: "Zest", visits: 4 }),
    ]);
  });

  it("a full tie (visits and gold) goes to the shop name first in order, whatever was joined first", async () => {
    const [z, a] = await Promise.all([
      makeShop({ name: "Zest" }),
      makeShop({ name: "Aardvark Café" }),
    ]);
    const userId = await customer();
    await visits(await join(userId, z.id), z.id, 1, 10);
    await visits(await join(userId, a.id), a.id, 1, 10);
    await run([userId]);
    expect(await recapsOf(userId)).toEqual([
      expect.objectContaining({ favouriteShopId: a.id, favouriteShopName: "Aardvark Café" }),
    ]);
  });

  it("names the shop as customers saw it (trading name), even when it closed before the run and is renamed after", async () => {
    const shop = await makeShop({ name: "Mill Lane Bakery Ltd", tradingName: "The Old Mill" });
    const userId = await customer();
    await visits(await join(userId, shop.id), shop.id, 3);
    await setShopStatus(shop.id, "closed");
    await run([userId]);
    await db().update(shops).set({ tradingName: "Someone Else" }).where(eq(shops.id, shop.id));
    expect(await recapsOf(userId)).toEqual([
      expect.objectContaining({ favouriteShopId: shop.id, favouriteShopName: "The Old Mill" }),
    ]);
  });
});

describe("[P3-12] monthly recap: the push follows marketing consent", () => {
  it("opted out at every visited shop: the recap is made, no push", async () => {
    const shop = await makeShop();
    const userId = await customer();
    await visits(await join(userId, shop.id, { optIn: false }), shop.id, 2);
    expect(await run([userId])).toEqual({ customers: 1, created: 1, pushed: 0 });
    expect(await recapsOf(userId)).toHaveLength(1);
    expect(await pushesOf(userId)).toEqual([]);
  });

  it("muted at the favourite but opted in at another visited shop: the push comes from that shop", async () => {
    const [fav, other, unvisited] = await Promise.all([makeShop(), makeShop(), makeShop()]);
    const userId = await customer();
    await visits(await join(userId, fav.id, { muted: true }), fav.id, 3);
    await visits(await join(userId, other.id), other.id, 1);
    await join(userId, unvisited.id); // opted in, but no visit in the month: never the sender
    expect(await run([userId])).toMatchObject({ created: 1, pushed: 1 });
    expect(await pushesOf(userId)).toEqual([
      expect.objectContaining({
        shopId: other.id,
        payload: { shopId: other.id, month: "2026-10" },
      }),
    ]);
    expect(await recapsOf(userId)).toEqual([expect.objectContaining({ favouriteShopId: fav.id })]);
  });

  it("the global 'rewards' category off: recap, no push", async () => {
    const shop = await makeShop();
    const userId = await customer();
    await visits(await join(userId, shop.id), shop.id, 1);
    await setNotificationCategory(mintCustomerScope({ userId }), {
      category: "rewards",
      enabled: false,
    });
    expect(await run([userId])).toEqual({ customers: 1, created: 1, pushed: 0 });
  });
});

describe("[P3-12] monthly recap: walls and data rights", () => {
  it("RLS: the customer reads only their own recap; another customer and the shop's team read none; nobody on the web writes", async () => {
    const shop = await makeShop();
    const [mine, theirs] = await Promise.all([customer(), customer()]);
    await visits(await join(mine, shop.id), shop.id, 1);
    await visits(await join(theirs, shop.id), shop.id, 1);
    await run([mine, theirs]);

    const read = (scope: Parameters<typeof withScope>[0]) =>
      withScope(scope, (q) => q.select({ userId: monthlyRecaps.userId }).from(monthlyRecaps));
    expect(await read(mintCustomerScope({ userId: mine }))).toEqual([{ userId: mine }]);
    const owner = await makeUser();
    await makeStaff(shop.id, owner.id, "owner");
    expect(await read(mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" }))).toEqual(
      [],
    );

    await expect(
      withScope(mintCustomerScope({ userId: mine }), (q) =>
        q.execute(sql`UPDATE monthly_recaps SET visits = 99 WHERE user_id = ${mine}::uuid`),
      ),
    ).rejects.toThrow();
    await expect(
      withScope(mintCustomerScope({ userId: mine }), (q) =>
        q.execute(sql`DELETE FROM monthly_recaps WHERE user_id = ${mine}::uuid`),
      ),
    ).rejects.toThrow();
    // Not even the worker changes a recap.
    await expect(
      dbAs("system").execute(
        sql`UPDATE monthly_recaps SET visits = 99 WHERE user_id = ${mine}::uuid`,
      ),
    ).rejects.toThrow();
  });

  it("the DSAR export lists the recaps; erasure deletes them", async () => {
    const shop = await makeShop({ name: "Brew & Bloom" });
    const userId = await customer();
    await visits(await join(userId, shop.id), shop.id, 2, 15);
    await run([userId]);

    const data = await readDsarData(SYSTEM, userId, () => "");
    expect(data.monthly_recaps).toEqual([
      expect.objectContaining({
        month: "2026-10",
        visits: 2,
        gold_earned: 30,
        ingots_filled: 0,
        favourite_shop: "Brew & Bloom",
      }),
    ]);

    const u = await makeUser();
    await makeAdmin(u.id, "owner");
    const admin = mintAdminScope({ userId: u.id, role: "owner" });
    const opened = await openCustomerDataRequest(admin, { userId, kind: "deletion", ip: IP });
    await runCustomerEraseJob({ requestId: opened.request.id }, admin);
    expect(await recapsOf(userId)).toEqual([]);
  });

  it("retention deletes a recap 13 months after it was made; the worker can't sooner", async () => {
    const userId = await customer();
    const row = async (month: string, createdAt: Date): Promise<string> => {
      const id = newId();
      await db().insert(monthlyRecaps).values({
        id,
        userId,
        month,
        visits: 1,
        gold: 10,
        ingots: 0,
        favouriteShopName: "Brew & Bloom",
        createdAt,
      });
      return id;
    };
    const gone = await row("2025-08", daysAgo(400));
    const stays = await row("2025-10", daysAgo(380));
    await expect(
      dbAs("system").execute(sql`DELETE FROM monthly_recaps WHERE id = ${stays}::uuid`),
    ).rejects.toThrow();
    const result = await runRetention(SYSTEM);
    expect(result.monthlyRecaps).toBeGreaterThanOrEqual(1);
    const left = (await recapsOf(userId)).map((r) => r.id);
    expect(left).toEqual([stays]);
    expect(left).not.toContain(gone);
    expect(
      await db()
        .select()
        .from(monthlyRecaps)
        .where(inArray(monthlyRecaps.id, [gone])),
    ).toEqual([]);
  });
});
