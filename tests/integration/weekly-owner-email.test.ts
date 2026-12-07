import { and, eq, inArray, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { weeklyEmailWeekOf } from "@/lib/weekly-owner-email";
import { ownerScopeForJob, systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  ledgerEntries,
  outbox,
  shops,
  shopStaff,
  users,
  weeklyOwnerEmails,
} from "@/server/db/schema";
import type { EmailMessage } from "@/server/integrations/email";
import { JobDeferral } from "@/server/jobs/defer";
import { readEmailCounts } from "@/server/ops/usage";
import { runRetention } from "@/server/services/retention-job";
import {
  runWeeklyOwnerEmail,
  sendWeeklyOwnerEmail,
  weeklyOwnerKpis,
} from "@/server/services/weekly-owner-email-job";
import {
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeStaff,
  makeUser,
  setShopStatus,
} from "@/server/testing/factories";

/**
 * P3-12 step D: the weekly owner email against the real database, roles and email registry (PRODUCT §10,
 * ARCHITECTURE §10; migration 0110; rules src/lib/weekly-owner-email.ts). Each test fans out only its own shops
 * (`{ shopIds }`) with an injected clock: the run on Mon 26 Oct 2026 09:00 GMT reports 19–25 Oct, the week of the
 * autumn clock change (169 hours: 18 Oct 23:00Z → 26 Oct 00:00Z). Sends use an injected provider and, where the
 * budget is under test, an injected counter.
 */
const SYSTEM = systemScope("weekly owner email tests");
const RUN = new Date("2026-10-26T09:00:00Z");
const WEEK = weeklyEmailWeekOf("2026-10-19");
const CAP = 400;

type Sent = EmailMessage[];
const provider = (sent: Sent) => (m: EmailMessage) => {
  sent.push(m);
  return Promise.resolve({ via: "smtp" as const });
};
const quiet = () => Promise.resolve({ sentToday: 0, weeklyToday: 0 });

async function owner(shopId: string, over: { active?: boolean } = {}) {
  const u = await makeUser({ password: null });
  await makeStaff(shopId, u.id, "owner", { active: over.active ?? true });
  return u;
}

async function shopWithOwner(over: Parameters<typeof makeShop>[0] = {}) {
  const shop = await makeShop(over);
  const o = await owner(shop.id);
  return { shop, owner: o };
}

const records = (shopIds: string[]) =>
  db().select().from(weeklyOwnerEmails).where(inArray(weeklyOwnerEmails.shopId, shopIds));

const queued = (shopIds: string[]) =>
  db()
    .select({ payload: outbox.payload, scopeKind: outbox.scopeKind })
    .from(outbox)
    .where(
      and(
        eq(outbox.queue, "email"),
        eq(outbox.jobName, "weekly-owner"),
        sql`${outbox.payload} -> 'data' ->> 'shopId' = ANY (${sql.param(shopIds)}::text[])`,
      ),
    );

const keyOf = (shopId: string, userId: string) => ({ shopId, userId, weekOf: WEEK.weekOf });

async function ledger(
  membershipId: string,
  shopId: string,
  rows: Array<{ type: (typeof ledgerEntries.$inferInsert)["type"]; points: number; at: Date }>,
) {
  await db()
    .insert(ledgerEntries)
    .values(
      rows.map((r) => ({
        membershipId,
        shopId,
        type: r.type,
        points: r.points,
        idempotencyKey: `${newId()}:${r.type}`,
        createdAt: r.at,
      })),
    );
}

async function member(shopId: string, joinedAt: Date) {
  const u = await makeUser();
  await makeCustomerProfile(u.id);
  return makeMembership(u.id, shopId, { joinedAt });
}

describe("[P3-12] weekly owner email: who gets one (fan-out)", () => {
  it("[P3-12] (C-131) the Settings toggle off → no email queued; on → one per live owner, two owners → two", async () => {
    const on = await shopWithOwner();
    const second = await owner(on.shop.id);
    const off = await shopWithOwner({ weeklyEmail: false });
    const ids = [on.shop.id, off.shop.id];

    const run = await runWeeklyOwnerEmail(SYSTEM, RUN, { shopIds: ids });
    expect(run).toEqual({ due: true, shops: 1, queued: 2 });
    const rows = await records(ids);
    expect(rows.map((r) => r.userId).sort()).toEqual([on.owner.id, second.id].sort());
    expect(rows.every((r) => r.shopId === on.shop.id && r.weekOf === "2026-10-19")).toBe(true);
    expect(rows[0]?.expiresAt.toISOString()).toBe("2026-11-02T09:00:00.000Z");
    expect(rows.every((r) => r.sentAt === null)).toBe(true);
    const jobs = await queued(ids);
    expect(jobs).toHaveLength(2);
    // System jobs with ids and the Monday only: never an address.
    expect(jobs.every((j) => j.scopeKind === "system")).toBe(true);
    expect(JSON.stringify(jobs)).not.toContain("@");
    expect(await queued([off.shop.id])).toHaveLength(0);
  });

  it("[P3-12] pending, suspended and closed shops get none; expiring, grace and restricted do", async () => {
    const byStatus = new Map<string, string>();
    for (const status of [
      "pending",
      "suspended",
      "closed",
      "expiring",
      "grace",
      "restricted",
    ] as const) {
      const { shop } = await shopWithOwner();
      await setShopStatus(shop.id, status);
      byStatus.set(status, shop.id);
    }
    const ids = [...byStatus.values()];
    const run = await runWeeklyOwnerEmail(SYSTEM, RUN, { shopIds: ids });
    expect(run.queued).toBe(3);
    const got = new Set((await records(ids)).map((r) => r.shopId));
    for (const s of ["expiring", "grace", "restricted"])
      expect(got.has(byStatus.get(s) ?? "")).toBe(true);
    for (const s of ["pending", "suspended", "closed"])
      expect(got.has(byStatus.get(s) ?? "")).toBe(false);
  });

  it("[P3-12] staff, an inactive owner and a blocked or erased owner get none", async () => {
    const shop = await makeShop();
    const live = await owner(shop.id);
    const staff = await makeUser({ password: null });
    await makeStaff(shop.id, staff.id, "staff");
    await owner(shop.id, { active: false });
    const blocked = await owner(shop.id);
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, blocked.id));
    const erased = await owner(shop.id);
    await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, erased.id));

    await runWeeklyOwnerEmail(SYSTEM, RUN, { shopIds: [shop.id] });
    expect((await records([shop.id])).map((r) => r.userId)).toEqual([live.id]);
  });

  it("[P3-12] not due before Monday 09:00 UK; a re-run (or a restart on Wednesday) queues nothing twice", async () => {
    const { shop } = await shopWithOwner();
    expect(
      await runWeeklyOwnerEmail(SYSTEM, new Date("2026-10-26T08:59:59Z"), { shopIds: [shop.id] }),
    ).toEqual({ due: false, shops: 0, queued: 0 });
    expect(await records([shop.id])).toHaveLength(0);

    expect((await runWeeklyOwnerEmail(SYSTEM, RUN, { shopIds: [shop.id] })).queued).toBe(1);
    expect((await runWeeklyOwnerEmail(SYSTEM, RUN, { shopIds: [shop.id] })).queued).toBe(0);
    const wednesday = new Date("2026-10-28T15:00:00Z");
    expect((await runWeeklyOwnerEmail(SYSTEM, wednesday, { shopIds: [shop.id] })).queued).toBe(0);
    expect(await records([shop.id])).toHaveLength(1);
    expect(await queued([shop.id])).toHaveLength(1);
  });

  it("[P3-12] an owner added on Wednesday is picked up by a restart that week (each mail still once)", async () => {
    const { shop } = await shopWithOwner();
    await runWeeklyOwnerEmail(SYSTEM, RUN, { shopIds: [shop.id] });
    const late = await owner(shop.id);
    const run = await runWeeklyOwnerEmail(SYSTEM, new Date("2026-10-28T15:00:00Z"), {
      shopIds: [shop.id],
    });
    expect(run.queued).toBe(1);
    expect((await records([shop.id])).map((r) => r.userId)).toContain(late.id);
  });
});

describe("[P3-12] weekly owner email: KPIs (P2-07 definitions) across the clock change", () => {
  it("[P3-12] counts the shop's own week only: Sun 23:30 in, Mon 00:00:00 and the Sunday before out", async () => {
    const { shop, owner: o } = await shopWithOwner({ name: "Copper Kettle" });
    // The same owner is staff at another shop with its own visits that week: never counted here.
    const other = await makeShop();
    await makeStaff(other.id, o.id, "staff");
    const elsewhere = await member(other.id, new Date("2026-09-01T10:00:00Z"));
    await ledger(elsewhere.id, other.id, [
      { type: "earn", points: 50, at: new Date("2026-10-21T10:00:00Z") },
    ]);

    const fresh = await member(shop.id, new Date("2026-10-19T07:00:00Z"));
    const regular = await member(shop.id, new Date("2026-09-01T10:00:00Z"));
    await ledger(fresh.id, shop.id, [
      { type: "earn", points: 10, at: new Date("2026-10-19T09:00:00Z") },
      // Sun 25 Oct 23:30 GMT: still the week (it ends Mon 26 Oct 00:00 GMT).
      { type: "earn", points: 10, at: new Date("2026-10-25T23:30:00Z") },
    ]);
    await ledger(regular.id, shop.id, [
      // Sun 18 Oct 23:59:59 BST: the week before.
      { type: "earn", points: 10, at: new Date("2026-10-18T22:59:59Z") },
      { type: "earn", points: 10, at: new Date("2026-10-21T12:00:00Z") },
      { type: "reversal", points: -5, at: new Date("2026-10-22T12:00:00Z") },
      { type: "redeem", points: 0, at: new Date("2026-10-23T12:00:00Z") },
      // Mon 26 Oct 00:00:00 GMT: the next week.
      { type: "earn", points: 10, at: new Date("2026-10-26T00:00:00Z") },
    ]);

    const kpis = await weeklyOwnerKpis(
      ownerScopeForJob(SYSTEM, { userId: o.id, shopId: shop.id }),
      WEEK,
    );
    expect(kpis).toEqual({
      visits: 3,
      gold: 25,
      redeemed: 1,
      joins: 1,
      repeatPercent: 100,
      claims: 0,
      suggestionsWaiting: 0,
    });

    await runWeeklyOwnerEmail(SYSTEM, RUN, { shopIds: [shop.id] });
    const sent: Sent = [];
    expect(
      await sendWeeklyOwnerEmail(SYSTEM, keyOf(shop.id, o.id), {
        now: RUN,
        counts: quiet,
        deliver: provider(sent),
        cap: CAP,
      }),
    ).toBe("sent");
    expect(sent).toHaveLength(1);
    const mail = sent[0];
    expect(mail?.subject).toBe("Copper Kettle: your week on Moz Rewards");
    expect(mail?.text).toContain("19 Oct – 25 Oct 2026");
    expect(mail?.text).toContain("Visits: 3");
    expect(mail?.text).toContain("Gold issued: 25");
    expect(mail?.text).toContain("/dashboard/settings");
    const [row] = await records([shop.id]);
    expect(row?.sentAt?.toISOString()).toBe(RUN.toISOString());
  });

  it("[P3-12] the KPI scope is RLS-bound: someone who isn't on the shop's team reads nothing", async () => {
    const { shop } = await shopWithOwner();
    const m = await member(shop.id, new Date("2026-09-01T10:00:00Z"));
    await ledger(m.id, shop.id, [
      { type: "earn", points: 10, at: new Date("2026-10-21T12:00:00Z") },
    ]);
    const stranger = await makeUser({ password: null });
    let visits = -1;
    try {
      visits = (
        await weeklyOwnerKpis(
          ownerScopeForJob(SYSTEM, { userId: stranger.id, shopId: shop.id }),
          WEEK,
        )
      ).visits;
    } catch {
      visits = 0; // refused outright is as good as no rows
    }
    expect(visits).toBe(0);
  });
});

describe("[P3-12] weekly owner email: sending (budget, opt-out, expiry, idempotence)", () => {
  it("[P3-12] deferred to 09:00 UK the next day at 70% of the cap or at the 150/day pace (injected counter)", async () => {
    const { shop, owner: o } = await shopWithOwner();
    await runWeeklyOwnerEmail(SYSTEM, RUN, { shopIds: [shop.id] });
    const sent: Sent = [];
    const key = keyOf(shop.id, o.id);
    for (const counts of [
      { sentToday: Math.floor(CAP * 0.7), weeklyToday: 0 },
      { sentToday: 0, weeklyToday: 150 },
    ]) {
      const err = await sendWeeklyOwnerEmail(SYSTEM, key, {
        now: new Date("2026-10-26T09:30:00Z"),
        counts: () => Promise.resolve(counts),
        deliver: provider(sent),
        cap: CAP,
      }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(JobDeferral);
      const until = (err as JobDeferral).until.getTime();
      // Tue 27 Oct 09:00 GMT, plus at most 5 minutes' spread: never the same day.
      expect(until).toBeGreaterThanOrEqual(Date.parse("2026-10-27T09:00:00Z"));
      expect(until).toBeLessThan(Date.parse("2026-10-27T09:05:00Z"));
    }
    // Just under both thresholds: sent.
    expect(
      await sendWeeklyOwnerEmail(SYSTEM, key, {
        now: new Date("2026-10-27T09:00:00Z"),
        counts: () => Promise.resolve({ sentToday: Math.floor(CAP * 0.7) - 1, weeklyToday: 149 }),
        deliver: provider(sent),
        cap: CAP,
      }),
    ).toBe("sent");
    expect(sent).toHaveLength(1);
    // A second delivery of the same job (a retry) sends nothing more.
    expect(
      await sendWeeklyOwnerEmail(SYSTEM, key, {
        now: new Date("2026-10-27T09:01:00Z"),
        counts: quiet,
        deliver: provider(sent),
        cap: CAP,
      }),
    ).toBe("skipped");
    expect(sent).toHaveLength(1);
  });

  it("[P3-12] a shop with two owners: two mails, both counted against the weekly pace", async () => {
    const { shop, owner: a } = await shopWithOwner();
    const b = await owner(shop.id);
    await runWeeklyOwnerEmail(SYSTEM, RUN, { shopIds: [shop.id] });
    // Tue 27 Oct: a deferred day of this week, its own counter key.
    const now = new Date("2026-10-27T10:00:00Z");
    const before = (await readEmailCounts(now)).weeklyToday;
    const sent: Sent = [];
    for (const u of [a, b]) {
      expect(
        await sendWeeklyOwnerEmail(SYSTEM, keyOf(shop.id, u.id), {
          now,
          deliver: provider(sent),
          cap: CAP,
        }),
      ).toBe("sent");
    }
    expect(sent).toHaveLength(2);
    await expect.poll(async () => (await readEmailCounts(now)).weeklyToday).toBe(before + 2);
  });

  it("[P3-D close M1] two overlapping runs of one mail (a stalled-job redelivery): one mail, the other skips", async () => {
    const { shop, owner: o } = await shopWithOwner();
    await runWeeklyOwnerEmail(SYSTEM, RUN, { shopIds: [shop.id] });
    const sent: Sent = [];
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const inSend = new Promise<void>((r) => (entered = r));
    const slow = async (m: EmailMessage) => {
      entered();
      await held;
      return provider(sent)(m);
    };
    const first = sendWeeklyOwnerEmail(SYSTEM, keyOf(shop.id, o.id), {
      now: RUN,
      counts: quiet,
      deliver: slow,
      cap: CAP,
    });
    await inSend;
    // The redelivery a minute later, while the first is still at the provider.
    const second = await sendWeeklyOwnerEmail(SYSTEM, keyOf(shop.id, o.id), {
      now: new Date(RUN.getTime() + 60_000),
      counts: quiet,
      deliver: provider(sent),
      cap: CAP,
    });
    expect(second).toBe("skipped");
    release();
    expect(await first).toBe("sent");
    expect(sent).toHaveLength(1);
    const [row] = await records([shop.id]);
    expect(row?.sentAt?.toISOString()).toBe(RUN.toISOString());
  });

  it("[P3-D close M1] a send that fails releases its claim, so the retry sends (once)", async () => {
    const { shop, owner: o } = await shopWithOwner();
    await runWeeklyOwnerEmail(SYSTEM, RUN, { shopIds: [shop.id] });
    const failing = () => Promise.reject(new Error("provider down"));
    await expect(
      sendWeeklyOwnerEmail(SYSTEM, keyOf(shop.id, o.id), {
        now: RUN,
        counts: quiet,
        deliver: failing,
        cap: CAP,
      }),
    ).rejects.toThrow();
    const sent: Sent = [];
    const retry = new Date(RUN.getTime() + 60_000);
    expect(
      await sendWeeklyOwnerEmail(SYSTEM, keyOf(shop.id, o.id), {
        now: retry,
        counts: quiet,
        deliver: provider(sent),
        cap: CAP,
      }),
    ).toBe("sent");
    expect(sent).toHaveLength(1);
  });

  it("[P3-D close M1] a claim left by a crashed run is taken again after 15 minutes, not before", async () => {
    const { shop, owner: o } = await shopWithOwner();
    await runWeeklyOwnerEmail(SYSTEM, RUN, { shopIds: [shop.id] });
    // A run that claimed and died (no send, no release).
    await db()
      .update(weeklyOwnerEmails)
      .set({ claimedAt: RUN })
      .where(eq(weeklyOwnerEmails.shopId, shop.id));
    const sent: Sent = [];
    const at = (min: number) => ({
      now: new Date(RUN.getTime() + min * 60_000),
      counts: quiet,
      deliver: provider(sent),
      cap: CAP,
    });
    expect(await sendWeeklyOwnerEmail(SYSTEM, keyOf(shop.id, o.id), at(14))).toBe("skipped");
    expect(sent).toHaveLength(0);
    expect(await sendWeeklyOwnerEmail(SYSTEM, keyOf(shop.id, o.id), at(15))).toBe("sent");
    expect(sent).toHaveLength(1);
  });

  it("[P3-12] the opt-out is honoured at send time too: toggle off after the fan-out → nothing sent", async () => {
    const { shop, owner: o } = await shopWithOwner();
    await runWeeklyOwnerEmail(SYSTEM, RUN, { shopIds: [shop.id] });
    await db().update(shops).set({ weeklyEmail: false }).where(eq(shops.id, shop.id));
    const sent: Sent = [];
    expect(
      await sendWeeklyOwnerEmail(SYSTEM, keyOf(shop.id, o.id), {
        now: RUN,
        counts: quiet,
        deliver: provider(sent),
        cap: CAP,
      }),
    ).toBe("skipped");
    expect(sent).toHaveLength(0);
  });

  it("[P3-12] an owner removed or a shop suspended since the fan-out gets nothing", async () => {
    const left = await shopWithOwner();
    const suspended = await shopWithOwner();
    await runWeeklyOwnerEmail(SYSTEM, RUN, { shopIds: [left.shop.id, suspended.shop.id] });
    // A shop keeps an active owner (shop_staff_last_owner): the other owner stays, this one steps down.
    await owner(left.shop.id);
    await db()
      .update(shopStaff)
      .set({ active: false })
      .where(and(eq(shopStaff.shopId, left.shop.id), eq(shopStaff.userId, left.owner.id)));
    await setShopStatus(suspended.shop.id, "suspended");
    const sent: Sent = [];
    for (const s of [left, suspended]) {
      expect(
        await sendWeeklyOwnerEmail(SYSTEM, keyOf(s.shop.id, s.owner.id), {
          now: RUN,
          counts: quiet,
          deliver: provider(sent),
          cap: CAP,
        }),
      ).toBe("skipped");
    }
    expect(sent).toHaveLength(0);
  });

  it("[P3-14] an owner demoted to staff while the send runs gets no KPIs: re-checked after the read (security L1)", async () => {
    const { shop, owner: o } = await shopWithOwner();
    await owner(shop.id); // a shop keeps an active owner (shop_staff_last_owner)
    await runWeeklyOwnerEmail(SYSTEM, RUN, { shopIds: [shop.id] });
    const sent: Sent = [];
    // The budget counter runs after the send's owner check and before the KPIs are read: demote there.
    const demoteThenQuiet = async () => {
      await db()
        .update(shopStaff)
        .set({ role: "staff" })
        .where(and(eq(shopStaff.shopId, shop.id), eq(shopStaff.userId, o.id)));
      return quiet();
    };
    expect(
      await sendWeeklyOwnerEmail(SYSTEM, keyOf(shop.id, o.id), {
        now: RUN,
        counts: demoteThenQuiet,
        deliver: provider(sent),
        cap: CAP,
      }),
    ).toBe("skipped");
    expect(sent).toHaveLength(0);
    const [rec] = await db()
      .select()
      .from(weeklyOwnerEmails)
      .where(and(eq(weeklyOwnerEmails.shopId, shop.id), eq(weeklyOwnerEmails.userId, o.id)));
    expect(rec?.sentAt).toBeNull();
    expect(rec?.claimedAt).toBeNull();
  });

  it("[P3-12] still unsent when the next Monday's batch is due → dropped for that week, never a week late", async () => {
    const { shop, owner: o } = await shopWithOwner();
    await runWeeklyOwnerEmail(SYSTEM, RUN, { shopIds: [shop.id] });
    const sent: Sent = [];
    const key = keyOf(shop.id, o.id);
    const deps = { counts: quiet, deliver: provider(sent), cap: CAP };
    expect(
      await sendWeeklyOwnerEmail(SYSTEM, key, { ...deps, now: new Date("2026-11-02T09:00:00Z") }),
    ).toBe("dropped");
    expect(sent).toHaveLength(0);
    // One second earlier it would still have gone.
    expect(
      await sendWeeklyOwnerEmail(SYSTEM, key, { ...deps, now: new Date("2026-11-02T08:59:59Z") }),
    ).toBe("sent");
  });

  it("[P3-12] a record whose shop is gone is skipped, not an error", async () => {
    const sent: Sent = [];
    expect(
      await sendWeeklyOwnerEmail(SYSTEM, keyOf(newId(), newId()), {
        now: RUN,
        counts: quiet,
        deliver: provider(sent),
        cap: CAP,
      }),
    ).toBe("skipped");
    expect(sent).toHaveLength(0);
  });
});

describe("[P3-12] weekly owner email records: worker-only, kept 90 days (COMPLIANCE §2.6)", () => {
  it("[P3-12] the daily purge deletes records older than 90 days and keeps newer ones", async () => {
    const { shop, owner: o } = await shopWithOwner();
    const oldOwner = await owner(shop.id);
    await db()
      .insert(weeklyOwnerEmails)
      .values([
        {
          shopId: shop.id,
          userId: o.id,
          weekOf: "2026-10-19",
          expiresAt: new Date("2026-11-02T09:00:00Z"),
          createdAt: new Date(Date.now() - 89 * 86_400_000),
        },
        {
          shopId: shop.id,
          userId: oldOwner.id,
          weekOf: "2026-10-19",
          expiresAt: new Date("2026-11-02T09:00:00Z"),
          createdAt: new Date(Date.now() - 91 * 86_400_000),
        },
      ]);
    const result = await runRetention(SYSTEM);
    expect(result.weeklyOwnerSends).toBeGreaterThanOrEqual(1);
    expect((await records([shop.id])).map((r) => r.userId)).toEqual([o.id]);
  });

  it("[P3-12] a week_of that isn't a Monday is refused by the database", async () => {
    const { shop, owner: o } = await shopWithOwner();
    await expect(
      db()
        .insert(weeklyOwnerEmails)
        .values({
          shopId: shop.id,
          userId: o.id,
          weekOf: "2026-10-20",
          expiresAt: new Date("2026-11-02T09:00:00Z"),
        }),
    ).rejects.toThrow();
  });
});
