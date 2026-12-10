import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { ShopId } from "@/lib/brand";
import { newId } from "@/lib/id";
import { addDays } from "@/lib/time";
import { mintAdminScope, mintShopScope, systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs, notifications, outbox, planReminders, plans, shops } from "@/server/db/schema";
import { HANDLERS } from "@/server/jobs/handlers";
import { transaction } from "@/server/repos/_base";
import { setPlanStatus } from "@/server/repos/plan-states";
import { recordRenewal } from "@/server/services/billing";
import { runPlanStates } from "@/server/services/plan-states-job";
import { makeShop, makeStaff, makeUser } from "../fixtures/factories";
import {
  activate,
  activation,
  admin,
  IP,
  makeApplication,
  setSettings,
  today as londonToday,
} from "../support/billing";

/**
 * P2-10 step B (plan docs/phases/P2-10-plan.md §2; DECISIONS 3 Dec "P2-10 plan"): the daily 07:00 plan job with an
 * injected clock. Transitions at exact UK day boundaries (incl. the October clock change), catch-up after a missed
 * day, a second run changing nothing, reminders 14/7/1 once each per expiry, and a renewal back to active.
 */

const SYSTEM = systemScope("test: the daily plan job");
type Status = (typeof shops.$inferSelect)["status"];

/** A shop on a monthly plan expiring `expiresOn`, whose expiry was set on `setOn` (`plans.expiry_set_on`). */
async function planShop(v: {
  expiresOn: string;
  setOn?: string;
  status?: Status;
  owner?: boolean;
  type?: "monthly" | "lifetime";
}) {
  const shop = await makeShop({ status: v.status ?? "active" });
  const setOn = v.setOn ?? addDays(v.expiresOn, -30);
  const lifetime = v.type === "lifetime";
  await db()
    .insert(plans)
    .values({
      shopId: shop.id,
      type: lifetime ? "lifetime" : "monthly",
      startsOn: setOn,
      expiresOn: lifetime ? null : v.expiresOn,
      expirySetOn: setOn,
    });
  let ownerId: string | null = null;
  if (v.owner !== false) {
    const u = await makeUser({ password: null });
    await makeStaff(shop.id, u.id, "owner");
    ownerId = u.id;
  }
  return { shopId: shop.id, ownerId };
}

const statusOf = async (shopId: string): Promise<Status | undefined> =>
  (
    await db()
      .select({ s: shops.status })
      .from(shops)
      .where(eq(shops.id, shopId as ShopId))
  )[0]?.s;

const remindersOf = async (shopId: string): Promise<number[]> =>
  (
    await db()
      .select({ d: planReminders.daysBefore })
      .from(planReminders)
      .where(eq(planReminders.shopId, shopId))
  )
    .map((r) => r.d)
    .sort((a, b) => b - a);

const noticesOf = async (userId: string) =>
  db()
    .select({ payload: notifications.payload })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), eq(notifications.type, "plan_reminder")));

/** Runs the job for this shop only (other tests' shops share the database). */
const runFor = (shopId: string, at: string) => runPlanStates(SYSTEM, new Date(at), { shopId });

describe("[P2-10] daily plan job: transitions", () => {
  it("[P2-10] turns at exact UK midnights across the October clock change (expiry Sun 25 Oct 2026)", async () => {
    const { shopId } = await planShop({
      expiresOn: "2026-10-25",
      setOn: "2026-09-01",
      owner: false,
    });
    // 23:59:59 BST on 10 Oct: 15 days left, still active.
    await runFor(shopId, "2026-10-10T22:59:59Z");
    expect(await statusOf(shopId)).toBe("active");
    // 00:00 BST on 11 Oct (14 days left): expiring.
    await runFor(shopId, "2026-10-10T23:00:00Z");
    expect(await statusOf(shopId)).toBe("expiring");
    // The expiry day ends at 00:00 GMT on 26 Oct (the clocks went back that morning).
    await runFor(shopId, "2026-10-25T23:59:59Z");
    expect(await statusOf(shopId)).toBe("expiring");
    await runFor(shopId, "2026-10-26T00:00:00Z");
    expect(await statusOf(shopId)).toBe("grace");
    // Grace is 7 UK days (26 Oct – 1 Nov); restricted from 00:00 GMT on 2 Nov.
    await runFor(shopId, "2026-11-01T23:59:59Z");
    expect(await statusOf(shopId)).toBe("grace");
    await runFor(shopId, "2026-11-02T00:00:00Z");
    expect(await statusOf(shopId)).toBe("restricted");
  });

  it("[P2-10] the March clock change: expiring starts at 00:00 BST on expiry − 14", async () => {
    // Expiry 12 Apr 2026: expiring from 29 Mar 2026 (the day the clocks go forward), 00:00 GMT that night.
    const { shopId } = await planShop({
      expiresOn: "2026-04-12",
      setOn: "2026-02-01",
      owner: false,
    });
    await runFor(shopId, "2026-03-28T23:59:59Z");
    expect(await statusOf(shopId)).toBe("active");
    await runFor(shopId, "2026-03-29T00:00:00Z");
    expect(await statusOf(shopId)).toBe("expiring");
  });

  it("[P2-10] a missed week catches up in one run, audited once; a second run changes nothing", async () => {
    const { shopId } = await planShop({
      expiresOn: "2026-06-10",
      setOn: "2026-05-10",
      owner: false,
    });
    // Never ran while it expired: on 20 Jun (10 days past) it goes straight from active to restricted.
    const first = await runFor(shopId, "2026-06-20T06:00:00Z");
    expect(first).toMatchObject({ checked: 1, transitioned: 1 });
    expect(await statusOf(shopId)).toBe("restricted");
    const second = await runFor(shopId, "2026-06-20T06:30:00Z");
    // Restricted 10 days past expiry is settled: the sweep leaves it out (P2-16).
    expect(second).toMatchObject({ checked: 0, transitioned: 0, reminded1: 0 });
    const rows = await db()
      .select({ meta: auditLogs.meta })
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "plan.transition"), eq(auditLogs.entityId, shopId)));
    expect(rows.map((r) => r.meta)).toEqual([
      { from: "active", to: "restricted", today: "2026-06-20", expiresOn: "2026-06-10" },
    ]);
  });

  it("[P2-16] a shop already restricted past its grace days is left out of the sweep; one stored as grace still moves", async () => {
    const settled = await planShop({ expiresOn: "2026-05-01", status: "restricted", owner: false });
    const late = await planShop({ expiresOn: "2026-05-01", status: "grace", owner: false });
    expect(await runFor(settled.shopId, "2026-06-20T06:00:00Z")).toMatchObject({ checked: 0 });
    expect(await statusOf(settled.shopId)).toBe("restricted");
    expect(await runFor(late.shopId, "2026-06-20T06:00:00Z")).toMatchObject({
      checked: 1,
      transitioned: 1,
    });
    expect(await statusOf(late.shopId)).toBe("restricted");
    // A restricted shop whose expiry moved forward (a renewal) is still swept back to active.
    const renewed = await planShop({ expiresOn: "2026-08-01", status: "restricted", owner: false });
    expect(await runFor(renewed.shopId, "2026-06-20T06:00:00Z")).toMatchObject({
      checked: 1,
      transitioned: 1,
    });
    expect(await statusOf(renewed.shopId)).toBe("active");
  });

  it("[P2-10] lifetime, suspended, closed and pending shops are never moved by dates", async () => {
    const lifetime = await planShop({ expiresOn: "2020-01-01", type: "lifetime" });
    const held = await Promise.all(
      (["suspended", "closed", "pending"] as const).map((status) =>
        planShop({ expiresOn: "2026-01-10", setOn: "2025-12-10", status }),
      ),
    );
    for (const s of [lifetime, ...held]) {
      const run = await runFor(s.shopId, "2026-03-01T07:00:00Z");
      expect(run.checked).toBe(0);
    }
    expect(await statusOf(lifetime.shopId)).toBe("active");
    expect(await Promise.all(held.map((h) => statusOf(h.shopId)))).toEqual([
      "suspended",
      "closed",
      "pending",
    ]);
    expect(await remindersOf(held[0]?.shopId ?? "")).toEqual([]);
  });

  it("[P2-10] an admin suspend between the job's read and write wins (compare-and-set)", async () => {
    const { shopId } = await planShop({ expiresOn: "2026-06-10" });
    await db().update(shops).set({ status: "suspended" }).where(eq(shops.id, shopId));
    const moved = await transaction(SYSTEM, (tx) =>
      setPlanStatus(SYSTEM, tx, { shopId, from: "active", to: "grace" }),
    );
    expect(moved).toBe(false);
    expect(await statusOf(shopId)).toBe("suspended");
  });

  it("[P2-10] the whole sweep (no shop filter) moves due shops and skips far-off plans", async () => {
    // Today's date: any other file's shop in this database only gets the state its own dates already give.
    const t = londonToday();
    const due = await planShop({ expiresOn: addDays(t, 5), setOn: addDays(t, -25), owner: false });
    const far = await planShop({ expiresOn: addDays(t, 60), setOn: t, owner: false });
    const run = await runPlanStates(SYSTEM, new Date(), { batch: 2 });
    expect(run.capped).toBe(false);
    expect(await statusOf(due.shopId)).toBe("expiring");
    expect(await statusOf(far.shopId)).toBe("active");
  });
});

describe("[P2-10] daily plan job: renewal reminders 14/7/1", () => {
  // Notices are dated (monthly partitions exist a few months either side of today), so these use today's dates.
  const t = londonToday();
  const d = (n: number) => addDays(t, n);
  const at = (n: number) => `${d(n)}T12:00:00Z`; // midday: the same UK day in GMT and BST

  it("[P2-10] each reminder goes once on its day; a missed day catches up with the nearest; run twice sends nothing twice", async () => {
    const { shopId, ownerId } = await planShop({ expiresOn: d(20), setOn: d(-10) });
    expect((await runFor(shopId, at(5))).reminded14).toBe(0); // 15 days left
    expect((await runFor(shopId, at(6))).reminded14).toBe(1);
    expect((await runFor(shopId, at(6))).reminded14).toBe(0); // second run, same day
    expect((await runFor(shopId, at(9))).reminded14).toBe(0);
    expect((await runFor(shopId, at(13))).reminded7).toBe(1);
    // The job missed expiry − 1: the expiry day itself still sends the 1-day reminder, once.
    expect((await runFor(shopId, at(20))).reminded1).toBe(1);
    expect((await runFor(shopId, at(20))).reminded1).toBe(0);
    // Past the expiry: no more reminders.
    expect(await runFor(shopId, at(21))).toMatchObject({
      reminded14: 0,
      reminded7: 0,
      reminded1: 0,
    });
    expect(await remindersOf(shopId)).toEqual([14, 7, 1]);
    const notices = await noticesOf(ownerId ?? "");
    expect(notices.map((n) => n.payload)).toEqual(
      expect.arrayContaining(
        [14, 7, 1].map((daysBefore) => ({ shopId, expiresOn: d(20), daysBefore })),
      ),
    );
    expect(notices).toHaveLength(3);
    // Each notice queued its "plan-reminder" email job.
    const mails = await db()
      .select({ id: outbox.id })
      .from(outbox)
      .where(
        and(eq(outbox.queue, "email"), sql`${outbox.payload} -> 'data' ->> 'userId' = ${ownerId}`),
      );
    expect(mails).toHaveLength(3);
  });

  it("[P2-10] an expiry set 10 days ahead gets only the reminders still ahead (7 and 1, never 14)", async () => {
    const { shopId } = await planShop({ expiresOn: d(10), setOn: t });
    expect(await runFor(shopId, at(0))).toMatchObject({ reminded14: 0, reminded7: 0 });
    expect(await runFor(shopId, at(3))).toMatchObject({ reminded7: 1 });
    expect(await runFor(shopId, at(9))).toMatchObject({ reminded1: 1 });
    expect(await remindersOf(shopId)).toEqual([7, 1]);
  });

  it("[P2-10] a shop with no active owner yet records nothing; the owner who joins later still gets the reminder", async () => {
    const { shopId } = await planShop({ expiresOn: d(20), setOn: d(-10), owner: false });
    expect((await runFor(shopId, at(6))).reminded14).toBe(0);
    expect(await remindersOf(shopId)).toEqual([]);
    const u = await makeUser({ password: null });
    await makeStaff(shopId, u.id, "owner");
    expect((await runFor(shopId, at(7))).reminded14).toBe(1);
    expect(await noticesOf(u.id)).toHaveLength(1);
  });

  it("[P2-10] a renewal sets a new expiry, so its reminders start afresh", async () => {
    const { shopId } = await planShop({ expiresOn: d(14), setOn: d(-16) });
    await runFor(shopId, at(0));
    expect(await remindersOf(shopId)).toEqual([14]);
    // Renewed on day 3 for a month from the old expiry (what renewMonthlyPlan writes).
    await db()
      .update(plans)
      .set({ expiresOn: d(44), expirySetOn: d(3) })
      .where(eq(plans.shopId, shopId));
    expect((await runFor(shopId, at(30))).reminded14).toBe(1);
    const rows = await db()
      .select({ e: planReminders.expiresOn, d: planReminders.daysBefore })
      .from(planReminders)
      .where(eq(planReminders.shopId, shopId));
    expect(rows).toEqual(
      expect.arrayContaining([
        { e: d(14), d: 14 },
        { e: d(44), d: 14 },
      ]),
    );
  });
});

describe("[P2-10] a renewal in grace or restricted goes back to active at once", () => {
  beforeEach(async () => {
    await setSettings();
  });

  it("[P2-10] recordRenewal queues the one-shop run; the worker stores active straight away", async () => {
    const owner = await admin("owner");
    const finance = await admin("finance");
    const app = await makeApplication();
    const done = await activate(
      owner,
      activation(app.id, {
        startsOn: addDays(londonToday(), -30),
        expiresOn: addDays(londonToday(), -10),
      }),
    );
    const shopId = done.shopId;
    await runFor(shopId, new Date().toISOString());
    expect(await statusOf(shopId)).toBe("restricted");

    await recordRenewal(finance, {
      shopId,
      requestId: randomUUID(),
      months: 1,
      payment: { amountPence: 1900, method: "card", reference: "RENEW", paidOn: londonToday() },
      ip: IP,
    });
    const queued = await db()
      .select({ scopeKind: outbox.scopeKind })
      .from(outbox)
      .where(
        and(
          eq(outbox.queue, "scheduled"),
          eq(outbox.jobName, "plan-state-shop"),
          sql`${outbox.payload} -> 'data' ->> 'shopId' = ${shopId}`,
        ),
      );
    expect(queued).toEqual([{ scopeKind: "admin" }]);

    const job = {} as Parameters<(typeof HANDLERS.scheduled)["plan-state-shop"]>[1];
    await HANDLERS.scheduled["plan-state-shop"]({ shopId }, job, { scope: finance });
    expect(await statusOf(shopId)).toBe("active");
  });

  it("[P2-10] the one-shop run refuses a scope a renewal can't have", async () => {
    const job = {} as Parameters<(typeof HANDLERS.scheduled)["plan-state-shop"]>[1];
    await expect(
      HANDLERS.scheduled["plan-state-shop"]({ shopId: newId() }, job, {
        scope: mintAdminScope({ userId: newId(), role: "support" }),
      }),
    ).rejects.toThrow(/not an admin owner's or finance's renewal/);
  });

  it("[P3-14] a shop's own scope (even the owner's) can't run the one-shop plan run (P2-B close security L3)", async () => {
    const job = {} as Parameters<(typeof HANDLERS.scheduled)["plan-state-shop"]>[1];
    const shopId = newId();
    // (A system scope can't reach it at all: the job is `runAs: "tenant"`, typed TenantScope.)
    const scope = mintShopScope({ userId: newId(), shopId, role: "owner" });
    await expect(HANDLERS.scheduled["plan-state-shop"]({ shopId }, job, { scope })).rejects.toThrow(
      /not an admin owner's or finance's renewal/,
    );
  });
});
